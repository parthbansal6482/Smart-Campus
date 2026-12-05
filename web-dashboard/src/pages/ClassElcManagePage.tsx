import { FormEvent, useEffect, useState } from 'react';
import { Button } from '../components/ui/Button';
import { api } from '../services/api';
import { REALTIME_EVENTS } from '../services/socket';

type Room = { id: string; roomNumber: string; building: { name: string } };
type Mode = 'AUTOMATIC' | 'MANUAL';
type Relay = { channel: number; name: string; on: boolean | null; onSince: number | null };
type Snapshot = {
  mode: Mode;
  delayMinutes: number;
  mqttConfigured: boolean;
  brokerOnline: boolean;
  sensorOnline: boolean;
  controllerOnline: boolean;
  readings: Record<string, number | boolean | null | undefined>;
  sensorSeenAt: number | null;
  controllerSeenAt: number | null;
  clearSince: number | null;
  commandStatus: 'pending' | 'confirmed' | 'unconfirmed' | null;
  relays: Relay[];
};

const root = '/class-electrical/rooms';
const inputClass = 'h-9 px-3 rounded-lg border border-line-strong bg-surface text-sm text-ink';
const cardClass = 'rounded-xl border border-line bg-surface p-4';
const message = (error: unknown) =>
  (error as { response?: { data?: { message?: string } } }).response?.data?.message ?? 'Could not reach the Smart Campus API.';
const elapsed = (since: number, now: number) => Math.max(0, Math.floor((now - since) / 60_000));
const lastSeen = (time: number | null) => time ? new Date(time).toLocaleTimeString() : 'Never seen';

export function ClassElcManagePage() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const abort = new AbortController();
    let currentRequest = 0;
    const load = async () => {
      const request = ++currentRequest;
      try {
        const response = await api.get<{ data: Room[] }>(root, { signal: abort.signal });
        if (abort.signal.aborted || request !== currentRequest) return;
        setRooms(response.data.data);
        setSelected(previous => response.data.data.some(room => room.id === previous) ? previous : response.data.data[0]?.id ?? '');
        setError('');
      } catch (err) {
        if (!abort.signal.aborted && request === currentRequest) setError(message(err));
      } finally {
        if (!abort.signal.aborted && request === currentRequest) setLoading(false);
      }
    };
    void load();
    window.addEventListener(REALTIME_EVENTS.classroomsChanged, load);
    return () => { abort.abort(); window.removeEventListener(REALTIME_EVENTS.classroomsChanged, load); };
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="font-serif text-4xl text-ink">ClassElcManage</h1>
      {error && <p role="alert" className="text-critical">{error}</p>}
      {loading && <p>Loading classrooms…</p>}
      {!loading && !error && !rooms.length && <p>Add a classroom from Classrooms to connect its ESP32 devices.</p>}
      {!!rooms.length && <label className="flex flex-wrap items-center gap-3 text-sm font-medium">
        Classroom
        <select className={inputClass} value={selected} onChange={event => setSelected(event.target.value)}>
          {rooms.map(room => <option key={room.id} value={room.id}>{room.building.name} · {room.roomNumber}</option>)}
        </select>
      </label>}
      {selected && <RoomControls key={selected} roomId={selected} />}
    </div>
  );
}

function RoomControls({ roomId }: { roomId: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [draftDelay, setDraftDelay] = useState<string>();
  const [now, setNow] = useState(Date.now);
  const path = `${root}/${roomId}`;

  useEffect(() => {
    let request: AbortController | undefined;
    const load = async (event?: Event) => {
      const ids = (event as CustomEvent<{ ids: string[] }> | undefined)?.detail?.ids;
      if (ids?.length && !ids.includes(roomId)) return;
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const response = await api.get<{ data: Snapshot }>(path, { signal: current.signal });
        if (current.signal.aborted) return;
        setSnapshot(response.data.data);
        setLoadError('');
        setNow(Date.now());
      } catch (error) {
        if (!current.signal.aborted) setLoadError(message(error));
      }
    };
    void load();
    const poll = window.setInterval(load, 5_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    window.addEventListener(REALTIME_EVENTS.electricalChanged, load);
    return () => {
      request?.abort();
      window.clearInterval(poll);
      window.clearInterval(clock);
      window.removeEventListener(REALTIME_EVENTS.electricalChanged, load);
    };
  }, [path, roomId, refresh]);

  const change = async (write: () => Promise<unknown>, success?: () => void) => {
    setBusy(true);
    setActionError('');
    try {
      await write();
      success?.();
    } catch (error) {
      setActionError(message(error));
    } finally {
      setRefresh(value => value + 1);
      setBusy(false);
    }
  };
  if (!snapshot) return <p role={loadError ? 'alert' : 'status'}>{loadError || 'Loading electrical controls…'}</p>;

  const { readings, mode, delayMinutes, clearSince, relays, commandStatus } = snapshot;
  const pending = commandStatus === 'pending';
  const locked = busy || pending || Boolean(loadError);
  const motion = loadError ? undefined : readings.motion;
  const metrics = [
    ['Temperature', !loadError && typeof readings.temperatureC === 'number' ? `${readings.temperatureC.toFixed(1)} °C` : 'Unavailable'],
    ['Humidity', !loadError && typeof readings.humidityPercent === 'number' ? `${readings.humidityPercent.toFixed(1)}%` : 'Unavailable'],
    ['Motion', motion === true ? 'Detected' : motion === false ? 'No motion detected' : 'Unknown'],
  ];
  const submitDelay = (event: FormEvent) => {
    event.preventDefault();
    void change(() => api.patch(`${path}/settings`, { delayMinutes: Number(draftDelay ?? delayMinutes) }), () => setDraftDelay(undefined));
  };

  return (
    <div className="space-y-5">
      {(loadError || actionError) && <p role="alert" className="rounded-lg border border-critical-line bg-critical-soft p-3 text-sm text-critical">{loadError || actionError}</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        {metrics.map(([label, value]) => <div key={label} className={cardClass}>
          <p className="text-sm text-ink-3">{label}</p>
          <p className="mt-1 text-xl font-medium text-ink">{value}</p>
        </div>)}
      </div>
      <div className="space-y-2 text-sm text-ink-2">
        {!snapshot.mqttConfigured && <p>MQTT is unconfigured on the backend.</p>}
        {snapshot.mqttConfigured && !snapshot.brokerOnline && <p>MQTT broker disconnected.</p>}
        <p>Sensor {snapshot.sensorOnline && !loadError ? 'online' : 'offline'} · {lastSeen(snapshot.sensorSeenAt)}</p>
        <p>Relay controller {snapshot.controllerOnline && !loadError ? 'online' : 'offline'} · {lastSeen(snapshot.controllerSeenAt)}</p>
        <details>
          <summary className="cursor-pointer">ESP32 setup</summary>
          <p className="mt-1 break-all">Classroom ID <code>{roomId}</code></p>
        </details>
      </div>
      <section className={`${cardClass} space-y-4`}>
        <h2 className="text-lg font-semibold">Operation mode</h2>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Operation mode">
          {([['AUTOMATIC', 'Automatic'], ['MANUAL', 'Manual override']] as const).map(([option, label]) => (
            <Button key={option} aria-pressed={mode === option} variant={mode === option ? 'primary' : 'secondary'}
              disabled={locked || mode === option}
              onClick={() => void change(() => api.patch(`${path}/settings`, { mode: option }))}>{label}</Button>
          ))}
        </div>
        <form onSubmit={submitDelay} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm">
            Shutoff delay (minutes)
            <input className={`${inputClass} w-28`} type="number" min={1} max={240} required
              value={draftDelay ?? delayMinutes} onChange={event => setDraftDelay(event.target.value)} />
          </label>
          <Button type="submit" variant="secondary" disabled={locked || draftDelay === undefined}>Save delay</Button>
        </form>
        <p className="text-sm text-ink-3">
          {mode === 'MANUAL' ? 'Automatic shutoff is paused.' :
            motion !== false || clearSince === null ? 'Waiting for a clear motion reading.' :
              `No motion for ${elapsed(clearSince, now)} of ${delayMinutes} minutes.`}
        </p>
      </section>
      <section className={`${cardClass} space-y-3`}>
        <h2 className="text-lg font-semibold">Relay outputs</h2>
        {pending && <p role="status" className="text-sm">Waiting for controller confirmation…</p>}
        {commandStatus === 'unconfirmed' && <p role="status" className="text-sm text-critical">The controller did not confirm the last command.</p>}
        {!relays.length && <p className="text-sm text-ink-3">Connect the relay ESP32 to discover its channels.</p>}
        {relays.map(relay => <RelayRow key={relay.channel} relay={relay} now={now}
          available={!loadError && snapshot.controllerOnline} manual={mode === 'MANUAL'} locked={locked}
          toggle={() => void change(() => api.post(`${path}/relays/${relay.channel}`, { on: !relay.on }))}
          rename={(name, done) => void change(() => api.patch(`${path}/settings`, { relayNames: { [relay.channel]: name } }), done)} />)}
      </section>
    </div>
  );
}

function RelayRow({ relay, now, available, manual, locked, toggle, rename }: {
  relay: Relay; now: number; available: boolean; manual: boolean; locked: boolean;
  toggle: () => void; rename: (name: string, done: () => void) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
      <div>
        <p className="font-medium">{relay.name}</p>
        <p className="text-sm text-ink-3">{!available || relay.on === null ? 'State unknown' :
          !relay.on ? 'Off' : relay.onSince === null ? 'On' : `On for ${elapsed(relay.onSince, now)} min`}</p>
      </div>
      {manual && <div className="flex flex-wrap items-center gap-2">
        {draft === undefined ? <Button size="sm" variant="ghost" onClick={() => setDraft(relay.name)}>Edit name</Button> :
          <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
            event.preventDefault();
            rename(draft.trim(), () => setDraft(undefined));
          }}>
            <input className={inputClass} aria-label={`Name for relay ${relay.channel}`} value={draft}
              required maxLength={48} onChange={event => setDraft(event.target.value)} />
            <Button size="sm" type="submit" variant="secondary" disabled={locked || !draft.trim()}>Save</Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setDraft(undefined)}>Cancel</Button>
          </form>}
        <Button size="sm" variant="secondary" disabled={locked || !available || relay.on === null}
          aria-label={`Turn ${relay.on ? 'off' : 'on'} ${relay.name}`} onClick={toggle}>
          {relay.on ? 'Turn off' : 'Turn on'}
        </Button>
      </div>}
    </div>
  );
}
