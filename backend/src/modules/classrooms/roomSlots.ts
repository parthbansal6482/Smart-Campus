import { config } from '../../config';

export const SLOT_OPEN_MINUTE = 9 * 60;
export const SLOT_CLOSE_MINUTE = 18 * 60;
export const SLOT_DURATION_MINUTES = 60;

export const formatMinute = (minute: number) => {
  const hour = Math.floor(minute / 60);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${String(minute % 60).padStart(2, '0')} ${suffix}`;
};

export const roomSlotDefinitions = Array.from(
  { length: (SLOT_CLOSE_MINUTE - SLOT_OPEN_MINUTE) / SLOT_DURATION_MINUTES },
  (_, index) => {
    const startMinute = SLOT_OPEN_MINUTE + index * SLOT_DURATION_MINUTES;
    return {
      startMinute,
      endMinute: startMinute + SLOT_DURATION_MINUTES,
      label: `${formatMinute(startMinute)}–${formatMinute(startMinute + SLOT_DURATION_MINUTES)}`,
    };
  }
);

export const parseDateKey = (value: string): { year: number; month: number; day: number } => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error('Date must use YYYY-MM-DD format');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) throw new Error('Invalid calendar date');
  return { year, month, day };
};

export const dayOfWeekForDate = (dateKey: string) => {
  const { year, month, day } = parseDateKey(dateKey);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};

export const isWeekday = (dateKey: string) => {
  const day = dayOfWeekForDate(dateKey);
  return day >= 1 && day <= 5;
};

const timeZoneOffsetMs = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: config.campus.timezone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date).reduce<Record<string, number>>((result, part) => {
    if (part.type !== 'literal') result[part.type] = Number(part.value);
    return result;
  }, {});
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour === 24 ? 0 : parts.hour, parts.minute, parts.second);
  return asUtc - date.getTime();
};

export const zonedSlotDate = (dateKey: string, startMinute: number) => {
  const { year, month, day } = parseDateKey(dateKey);
  const hour = Math.floor(startMinute / 60);
  const minute = startMinute % 60;
  const naiveUtc = Date.UTC(year, month - 1, day, hour, minute);
  const first = new Date(naiveUtc - timeZoneOffsetMs(new Date(naiveUtc)));
  return new Date(naiveUtc - timeZoneOffsetMs(first));
};

export const dateOnlyUtc = (dateKey: string) => {
  const { year, month, day } = parseDateKey(dateKey);
  return new Date(Date.UTC(year, month - 1, day));
};
