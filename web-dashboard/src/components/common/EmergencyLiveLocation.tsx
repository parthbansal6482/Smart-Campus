import React, { useEffect, useMemo, useState } from 'react';
import { Circle, CircleMarker, MapContainer, Polyline, ScaleControl, TileLayer, useMap } from 'react-leaflet';
import { ExternalLink, Navigation } from 'lucide-react';
import { Emergency, EmergencyLocationPing } from '../../types';
import { medicalService } from '../../services/medical.service';
import { getSocket } from '../../services/socket';
import { timeAgo } from '../../lib/utils';

const POLL_MS = 30_000;
const TRAIL_LIMIT = 200;

const MapViewport: React.FC<{ position: [number, number] }> = ({ position }) => {
  const map = useMap();
  useEffect(() => {
    map.flyTo(position, Math.max(map.getZoom(), 17), { duration: 0.7 });
  }, [map, position]);
  return null;
};

/** Geographic live view for the reporter's active incident, fed by socket pings and a slow poll. */
export const EmergencyLiveLocation: React.FC<{ emergency: Emergency }> = ({ emergency }) => {
  const [trail, setTrail] = useState<EmergencyLocationPing[]>([]);
  const [latest, setLatest] = useState<EmergencyLocationPing | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const nextTrail = await medicalService.getEmergencyLocationTrail(emergency.id);
        if (!cancelled) {
          setTrail(nextTrail);
          setLatest(nextTrail[nextTrail.length - 1] ?? null);
        }
      } catch {
        // Keep the last known fix visible when a refresh is temporarily unavailable.
      }
    };
    load();
    const interval = setInterval(load, POLL_MS);

    const socket = getSocket();
    const join = () => socket?.emit('emergency:join_incident', emergency.id);
    const onPing = (ping: EmergencyLocationPing) => {
      if (ping.emergencyId !== emergency.id) return;
      setTrail(prev => [...prev.filter(item => item.id !== ping.id), ping].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt)).slice(-TRAIL_LIMIT));
      setLatest(prev => (!prev || ping.recordedAt >= prev.recordedAt ? ping : prev));
    };
    join();
    socket?.on('connect', join);
    socket?.on('emergency:reporter_location_updated', onPing);

    return () => {
      cancelled = true;
      clearInterval(interval);
      socket?.off('connect', join);
      socket?.off('emergency:reporter_location_updated', onPing);
    };
  }, [emergency.id]);

  const position = useMemo<[number, number]>(() => [latest?.latitude ?? emergency.latitude, latest?.longitude ?? emergency.longitude], [emergency.latitude, emergency.longitude, latest]);
  const points = trail.slice(-TRAIL_LIMIT).map(point => [point.latitude, point.longitude] as [number, number]);

  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-line bg-canvas/60">
      <div className="flex items-center gap-2 px-3 py-2 text-[13px]">
        <Navigation className="w-3.5 h-3.5 text-ink-3" />
        <span className="text-ink-2">
          {latest ? `Live location · ${timeAgo(latest.recordedAt)}` : 'Initial location'}
          {latest?.accuracyM != null && ` · ±${Math.round(latest.accuracyM)} m`}
        </span>
        <a
          href={`https://www.google.com/maps?q=${position[0]},${position[1]}`}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex items-center gap-1 underline decoration-line-strong underline-offset-2 hover:decoration-ink"
        >
          Open map <ExternalLink className="w-3 h-3" />
        </a>
      </div>
      <div className="relative border-t border-line">
        <MapContainer center={position} zoom={17} scrollWheelZoom className="h-60 w-full" aria-label="Live emergency location map">
          <TileLayer attribution="&copy; OpenStreetMap contributors" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
          <ScaleControl position="bottomleft" />
          <MapViewport position={position} />
          {emergency.building && <CircleMarker center={[emergency.building.latitude, emergency.building.longitude]} radius={7} pathOptions={{ color: '#6b7280', fillColor: '#f8f7f3', fillOpacity: 0.9 }} />}
          {points.length > 1 && <Polyline positions={points} pathOptions={{ color: '#a33d36', weight: 4, opacity: 0.75 }} />}
          {latest?.accuracyM != null && <Circle center={position} radius={latest.accuracyM} pathOptions={{ color: '#a33d36', fillColor: '#a33d36', fillOpacity: 0.08, weight: 1 }} />}
          <CircleMarker center={position} radius={8} pathOptions={{ color: '#fff', weight: 3, fillColor: '#a33d36', fillOpacity: 1 }} />
        </MapContainer>
      </div>
      <div className="flex items-center justify-between px-3 py-2 text-[11px] text-ink-3">
        <span>{points.length > 1 ? `Recent trail · ${points.length} fixes` : 'Waiting for reporter trail'}</span>
        {emergency.building && <span>Grey marker · {emergency.building.code}</span>}
      </div>
    </div>
  );
};
