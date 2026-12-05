import { randomUUID } from 'crypto';
import { connect, MqttClient } from 'mqtt';
import { prisma } from '../../config/db';
import { ADMINS, publishChange } from '../../sockets/liveSync';
import { AppError, ConflictError, NotFoundError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { recordAudit } from '../../utils/audit';
import {
  COMMAND_TTL_MS, controllerSchema, ControllerState, ElectricalSettings, isFresh,
  nextClearSince, RelayCommand, roomIdSchema, shouldSwitchOff, telemetrySchema, Telemetry, topicPrefix,
} from './electrical.protocol';

type Received<T> = T & { receivedAt: number; generation: number };
type RoomState = {
  telemetry?: Received<Telemetry>;
  controller?: Received<ControllerState>;
  clearSince: number | null;
  onSince: Array<number | null>;
  pending?: RelayCommand;
  commandStatus?: 'pending' | 'confirmed' | 'unconfirmed';
  lastAutomaticAttempt?: number;
};

const states = new Map<string, RoomState>();
const queues = new Map<string, Promise<unknown>>();
let client: MqttClient | undefined;
let timer: NodeJS.Timeout | undefined;
let subscribed = false;
let connectionGeneration = 0;
let ticking = false;

const changed = (id?: string) => publishChange('electrical', { roles: ADMINS }, 'updated', id ? [id] : []);
const brokerOnline = () => Boolean(client?.connected && subscribed);
const reportError = (error: unknown) => logger.error('Classroom electrical operation failed', error);
const current = (report: Received<unknown> | undefined, now: number) =>
  report?.generation === connectionGeneration && isFresh(report.receivedAt, now);

function inRoom<T>(roomId: string, action: () => Promise<T>): Promise<T> {
  const result = (queues.get(roomId) ?? Promise.resolve()).catch(() => undefined).then(action);
  queues.set(roomId, result);
  const clean = () => { if (queues.get(roomId) === result) queues.delete(roomId); };
  void result.then(clean, clean);
  return result;
}

async function roomState(roomId: string): Promise<RoomState | undefined> {
  const existing = states.get(roomId);
  if (existing) return existing;
  if (!await prisma.room.findUnique({ where: { id: roomId }, select: { id: true } })) return undefined;
  const state: RoomState = { clearSince: null, onSince: [] };
  states.set(roomId, state);
  return state;
}

function acceptController(state: RoomState, report: ControllerState, receivedAt: number) {
  const previous = state.controller;
  const continuous = previous?.controllerSession === report.controllerSession && current(previous, receivedAt);
  state.onSince = report.outputs.map((on, index) => on
    ? (continuous && previous.outputs[index] ? state.onSince[index] ?? receivedAt : receivedAt)
    : null);
  state.controller = { ...report, receivedAt, generation: connectionGeneration };
  const pending = state.pending;
  if (!pending) return;
  if (pending.controllerSession !== report.controllerSession) {
    state.pending = undefined;
    state.commandStatus = 'unconfirmed';
    return;
  }
  if (pending.id !== report.commandId) return;
  const applied = pending.offAll ? report.outputs.every(on => !on) : report.outputs[pending.channel! - 1] === pending.on;
  state.pending = undefined;
  state.commandStatus = applied ? 'confirmed' : 'unconfirmed';
}

function receive(topic: string, payload: Buffer, retained: boolean) {
  const parts = topic.split('/');
  const [prefix, roomId, kind] = [parts.slice(0, 3).join('/'), parts[3], parts[4]];
  if (retained || payload.length > 4096 || prefix !== topicPrefix || parts.length !== 5 ||
    !roomIdSchema.safeParse(roomId).success || (kind !== 'telemetry' && kind !== 'state')) return;
  let json: unknown;
  try { json = JSON.parse(payload.toString()); } catch { return; }
  const receivedAt = Date.now();
  const generation = connectionGeneration;
  const schema = kind === 'telemetry' ? telemetrySchema : controllerSchema;
  const parsed = schema.safeParse(json);
  if (!parsed.success || Math.abs(receivedAt - parsed.data.sentAt) > 15_000) return;
  void inRoom(roomId, async () => {
    const state = await roomState(roomId);
    if (!state || generation !== connectionGeneration || !isFresh(receivedAt, Date.now())) return;
    if ('readings' in parsed.data) {
      const report = parsed.data;
      const previous = state.telemetry;
      if (previous && report.sentAt <= previous.sentAt && report.sensorSession === previous.sensorSession) return;
      state.clearSince = nextClearSince(
        previous?.generation === generation
          ? { motion: previous.readings.motion, receivedAt: previous.receivedAt, session: `${previous.sensorSession}:${previous.motionCycle}` }
          : undefined,
        state.clearSince, { motion: report.readings.motion, receivedAt, session: `${report.sensorSession}:${report.motionCycle}` }
      );
      state.telemetry = { ...report, receivedAt, generation };
    } else {
      const previous = state.controller;
      if (previous && parsed.data.sentAt <= previous.sentAt && parsed.data.controllerSession === previous.controllerSession) return;
      acceptController(state, parsed.data, receivedAt);
    }
    changed(roomId);
  }).catch(reportError);
}

function publishCommand(roomId: string, state: RoomState, request: Pick<RelayCommand, 'offAll' | 'channel' | 'on'>) {
  const now = Date.now();
  if (!client || !brokerOnline() || !state.controller || !current(state.controller, now)) {
    throw new AppError('Relay controller is offline', 503);
  }
  if (state.pending) throw new ConflictError('A relay command is awaiting confirmation');
  const command: RelayCommand = {
    ...request, id: randomUUID(), controllerSession: state.controller.controllerSession,
    expiresAt: now + COMMAND_TTL_MS,
  };
  state.pending = command;
  state.commandStatus = 'pending';
  client.publish(`${topicPrefix}/${roomId}/command`, JSON.stringify(command), { qos: 1, retain: false }, error => {
    if (!error) return;
    void inRoom(roomId, async () => {
      if (state.pending?.id !== command.id) return;
      state.pending = undefined;
      state.commandStatus = 'unconfirmed';
      changed(roomId);
    }).catch(reportError);
  });
  changed(roomId);
  return command.id;
}

async function checkRoom(roomId: string, state: RoomState) {
  const now = Date.now();
  if (state.pending && now >= state.pending.expiresAt) {
    state.pending = undefined;
    state.commandStatus = 'unconfirmed';
    changed(roomId);
  }
  if (!current(state.telemetry, now)) state.clearSince = null;
  if (!brokerOnline() || state.pending || state.clearSince === null || !state.controller?.outputs.some(Boolean) ||
    !current(state.controller, now) || (state.lastAutomaticAttempt !== undefined &&
      now - state.lastAutomaticAttempt < COMMAND_TTL_MS * 2)) return;
  const room = await prisma.room.findUnique({ where: { id: roomId }, select: { electrical: true } });
  if (!room) { states.delete(roomId); return; }
  const checkedAt = Date.now();
  if (!brokerOnline() || room.electrical?.mode === 'MANUAL' || !shouldSwitchOff(
    state.clearSince, checkedAt, room.electrical?.delayMinutes ?? 20, current(state.telemetry, checkedAt),
    current(state.controller, checkedAt), state.controller.outputs
  )) return;
  state.lastAutomaticAttempt = checkedAt;
  const commandId = publishCommand(roomId, state, { offAll: true });
  void recordAudit({
    action: 'electrical.auto-off', targetType: 'room', targetId: roomId, metadata: { commandId },
  });
}

function disconnected() {
  subscribed = false;
  connectionGeneration++;
  // A broker gap breaks the chain of observations. Preserve the last seen readings for display.
  for (const state of states.values()) {
    state.clearSince = null;
  }
  changed();
}

export function startElectricalMqtt() {
  const url = process.env.ELECTRICAL_MQTT_URL;
  if (!url || client) return;
  const secure = url.startsWith('mqtts://');
  const localTest = process.env.ELECTRICAL_MQTT_ALLOW_INSECURE === 'true' && url.startsWith('mqtt://');
  if (!secure && !localTest) { logger.error('Classroom MQTT requires MQTT over TLS'); return; }
  try {
    client = connect(url, {
      username: process.env.ELECTRICAL_MQTT_USERNAME,
      password: process.env.ELECTRICAL_MQTT_PASSWORD,
      ca: process.env.ELECTRICAL_MQTT_CA_PEM?.replace(/\\n/g, '\n'),
      clean: true, connectTimeout: 10_000, reconnectPeriod: 5_000,
      queueQoSZero: false, resubscribe: false,
    });
  } catch {
    logger.error('Classroom MQTT configuration could not be loaded');
    return;
  }
  client.on('connect', () => {
    client?.subscribe([`${topicPrefix}/+/telemetry`, `${topicPrefix}/+/state`], { qos: 1 }, (error, grants) => {
      if (error || grants?.length !== 2 || grants.some(grant => grant.qos > 2)) {
        logger.error('Classroom MQTT subscriptions were refused');
        return;
      }
      subscribed = true;
      changed();
    });
  });
  client.on('close', disconnected);
  client.on('error', error => logger.warn('Classroom MQTT connection error', error.message));
  client.on('message', (topic, payload, packet) => receive(topic, payload, Boolean(packet.retain)));
  timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    void Promise.allSettled(Array.from(states, ([id, state]) => inRoom(id, () => checkRoom(id, state)).catch(reportError)))
      .finally(() => { ticking = false; });
  }, 1_000);
  timer.unref();
}

export function stopElectricalMqtt() {
  clearInterval(timer);
  client?.end(true);
  client = undefined;
  disconnected();
}

export function listElectricalRooms() {
  return prisma.room.findMany({
    select: { id: true, roomNumber: true, building: { select: { name: true } } },
    orderBy: [{ building: { name: 'asc' } }, { roomNumber: 'asc' }],
  });
}

export async function readElectricalRoom(roomId: string) {
  const room = await prisma.room.findUnique({ where: { id: roomId }, select: { electrical: true } });
  if (!room) throw new NotFoundError('Classroom not found');
  const state = states.get(roomId);
  const now = Date.now();
  const online = brokerOnline();
  const sensorOnline = online && current(state?.telemetry, now);
  const controllerOnline = online && current(state?.controller, now);
  const names = (room.electrical?.relayNames ?? {}) as Record<string, string>;
  return {
    mode: room.electrical?.mode ?? 'AUTOMATIC', delayMinutes: room.electrical?.delayMinutes ?? 20,
    mqttConfigured: Boolean(client), brokerOnline: online, sensorOnline, controllerOnline,
    readings: sensorOnline ? state?.telemetry?.readings ?? {} : {},
    sensorSeenAt: state?.telemetry?.receivedAt ?? null, controllerSeenAt: state?.controller?.receivedAt ?? null,
    clearSince: sensorOnline ? state?.clearSince ?? null : null,
    commandStatus: state?.commandStatus ?? null,
    relays: (state?.controller?.outputs ?? []).map((on, index) => ({
      channel: index + 1, name: names[index + 1] ?? `Relay ${index + 1}`,
      on: controllerOnline ? on : null, onSince: controllerOnline ? state?.onSince[index] ?? null : null,
    })),
  };
}

export function saveElectricalSettings(roomId: string, settings: ElectricalSettings) {
  return inRoom(roomId, async () => {
    const room = await prisma.room.findUnique({ where: { id: roomId }, select: { electrical: true } });
    if (!room) throw new NotFoundError('Classroom not found');
    const state = states.get(roomId);
    const modeChanged = settings.mode !== undefined && settings.mode !== (room.electrical?.mode ?? 'AUTOMATIC');
    if (modeChanged && state?.pending) throw new ConflictError('Wait for the pending relay command before changing modes');
    const update = {
      mode: settings.mode, delayMinutes: settings.delayMinutes,
      relayNames: settings.relayNames === undefined ? undefined :
        { ...(room.electrical?.relayNames as Record<string, string> | undefined), ...settings.relayNames },
    };
    await prisma.roomElectricalSettings.upsert({ where: { roomId }, create: { roomId, ...update }, update });
    if (modeChanged && state) {
      state.clearSince = settings.mode === 'AUTOMATIC' && brokerOnline() &&
        current(state.telemetry, Date.now()) && state.telemetry?.readings.motion === false ? Date.now() : null;
    }
    changed(roomId);
    return readElectricalRoom(roomId);
  });
}

export function switchRelay(roomId: string, channel: number, on: boolean) {
  return inRoom(roomId, async () => {
    const room = await prisma.room.findUnique({ where: { id: roomId }, select: { electrical: true } });
    if (!room) throw new NotFoundError('Classroom not found');
    if (room.electrical?.mode !== 'MANUAL') throw new ConflictError('Switch to manual override first');
    const state = states.get(roomId);
    if (!state?.controller || !brokerOnline() || !current(state.controller, Date.now())) {
      throw new AppError('Relay controller is offline', 503);
    }
    if (channel > state.controller.outputs.length) throw new NotFoundError('Relay channel not found');
    return publishCommand(roomId, state, { offAll: false, channel, on });
  });
}
