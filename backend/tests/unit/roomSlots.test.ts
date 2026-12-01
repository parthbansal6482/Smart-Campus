import { describe, expect, it } from 'vitest';
import { isWeekday, roomSlotDefinitions, zonedSlotDate } from '../../src/modules/classrooms/roomSlots';

describe('room slot calendar', () => {
  it('exposes nine one-hour slots from 9 AM through 6 PM', () => {
    expect(roomSlotDefinitions).toHaveLength(9);
    expect(roomSlotDefinitions[0]).toMatchObject({ startMinute: 540, endMinute: 600, label: '9:00 AM–10:00 AM' });
    expect(roomSlotDefinitions.at(-1)).toMatchObject({ startMinute: 1020, endMinute: 1080, label: '5:00 PM–6:00 PM' });
  });

  it('allows weekdays and rejects weekends', () => {
    expect(isWeekday('2026-12-02')).toBe(true);
    expect(isWeekday('2026-12-05')).toBe(false);
  });

  it('converts a campus-local slot to an instant consistently', () => {
    const start = zonedSlotDate('2026-12-02', 540);
    const end = zonedSlotDate('2026-12-02', 600);
    expect(end.getTime() - start.getTime()).toBe(60 * 60 * 1000);
  });
});
