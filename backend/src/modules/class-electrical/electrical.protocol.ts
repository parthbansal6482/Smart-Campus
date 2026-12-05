import { z } from 'zod';

export const FRESH_MS = 45_000;
export const COMMAND_TTL_MS = 10_000;
export const topicPrefix = 'smart-campus/v1/rooms';
export const roomIdSchema = z.string().uuid();
const timestamp = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const telemetrySchema = z.object({
  sentAt: timestamp,
  sensorSession: z.string().min(1).max(64),
  motionCycle: z.number().int().min(0).max(0xffffffff).default(0),
  // A reading is null while that sensor is warming up or has failed.
  readings: z.record(z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/), z.union([z.number().finite(), z.boolean(), z.null()])),
}).superRefine(({ readings }, ctx) => {
  if (Object.keys(readings).length > 24) ctx.addIssue({ code: 'custom', message: 'Too many readings' });
  const known = z.object({
    temperatureC: z.number().min(-40).max(80).nullable().optional(),
    humidityPercent: z.number().min(0).max(100).nullable().optional(),
    motion: z.boolean().nullable().optional(),
  }).safeParse(readings);
  if (!known.success) ctx.addIssue({ code: 'custom', message: 'Invalid temperature, humidity or motion' });
});

export const controllerSchema = z.object({
  sentAt: timestamp,
  controllerSession: z.string().min(1).max(64),
  outputs: z.array(z.boolean()).min(1).max(8),
  commandId: z.string().uuid().nullable(),
});

export const settingsSchema = z.object({
  mode: z.enum(['AUTOMATIC', 'MANUAL']).optional(),
  delayMinutes: z.number().int().min(1).max(240).optional(),
  relayNames: z.record(z.string().regex(/^[1-8]$/), z.string().trim().min(1).max(48)).optional(),
}).strict().refine(settings => Object.keys(settings).length > 0);

export type Telemetry = z.infer<typeof telemetrySchema>;
export type ControllerState = z.infer<typeof controllerSchema>;
export type ElectricalSettings = z.infer<typeof settingsSchema>;
export type RelayCommand = {
  id: string;
  controllerSession: string;
  expiresAt: number;
  offAll: boolean;
  channel?: number;
  on?: boolean;
};

export const isFresh = (receivedAt: number | undefined, now: number) =>
  receivedAt !== undefined && now - receivedAt < FRESH_MS;

export function nextClearSince(
  previous: { motion: unknown; receivedAt: number; session: string } | undefined,
  clearSince: number | null,
  incoming: { motion: unknown; receivedAt: number; session: string }
) {
  if (incoming.motion !== false) return null;
  if (previous?.motion !== false || previous.session !== incoming.session ||
    !isFresh(previous.receivedAt, incoming.receivedAt)) return incoming.receivedAt;
  return clearSince ?? incoming.receivedAt;
}

export function shouldSwitchOff(
  clearSince: number | null, now: number, delayMinutes: number, sensorOnline: boolean,
  controllerOnline: boolean, outputs: boolean[]
) {
  return sensorOnline && controllerOnline && clearSince !== null &&
    now - clearSince >= delayMinutes * 60_000 && outputs.some(Boolean);
}
