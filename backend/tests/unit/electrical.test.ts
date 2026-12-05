import { describe, expect, it } from 'vitest';
import { FRESH_MS, nextClearSince, shouldSwitchOff, telemetrySchema } from '../../src/modules/class-electrical/electrical.protocol';

describe('classroom electrical automation', () => {
  const clear = { motion: false, receivedAt: 60_000, session: 'first' };

  it('counts a series of fresh clear readings and resets on motion or unknown readings', () => {
    const started = nextClearSince(undefined, null, clear);
    expect(started).toBe(clear.receivedAt);
    const heartbeat = { ...clear, receivedAt: clear.receivedAt + 10_000 };
    expect(nextClearSince(clear, started, heartbeat)).toBe(started);
    expect(nextClearSince(clear, started, { ...heartbeat, motion: true })).toBeNull();
    expect(nextClearSince(clear, started, { ...heartbeat, motion: null })).toBeNull();
  });

  it('requires a fresh interval after a telemetry gap or sensor reconnect', () => {
    const late = { ...clear, receivedAt: clear.receivedAt + FRESH_MS };
    const reboot = { ...clear, receivedAt: clear.receivedAt + 1000, session: 'second' };
    expect(nextClearSince(clear, clear.receivedAt, late)).toBe(late.receivedAt);
    expect(nextClearSince(clear, clear.receivedAt, reboot)).toBe(reboot.receivedAt);
  });

  it('only allows shutoff after the full delay with both devices online and an output on', () => {
    const deadline = clear.receivedAt + 20 * 60_000;
    expect(shouldSwitchOff(clear.receivedAt, deadline - 1, 20, true, true, [true])).toBe(false);
    expect(shouldSwitchOff(clear.receivedAt, deadline, 20, true, true, [false, true])).toBe(true);
    expect(shouldSwitchOff(clear.receivedAt, deadline, 20, false, true, [true])).toBe(false);
    expect(shouldSwitchOff(clear.receivedAt, deadline, 20, true, false, [true])).toBe(false);
    expect(shouldSwitchOff(clear.receivedAt, deadline, 20, true, true, [false])).toBe(false);
  });

  it('accepts future sensor readings and rejects invalid built-in readings', () => {
    const report = { sentAt: 1, sensorSession: 'boot', readings: { motion: null, co2Ppm: 425, temperatureC: 25.5 } };
    expect(telemetrySchema.safeParse(report).success).toBe(true);
    expect(telemetrySchema.safeParse({ ...report, readings: { motion: 1 } }).success).toBe(false);
    expect(telemetrySchema.safeParse({ ...report, readings: { humidityPercent: 105 } }).success).toBe(false);
  });
});
