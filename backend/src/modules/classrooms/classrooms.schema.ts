import { z } from 'zod';
import { BookingStatus } from '@prisma/client';
import { SLOT_CLOSE_MINUTE, SLOT_OPEN_MINUTE, SLOT_DURATION_MINUTES } from './roomSlots';

const MAX_BOOKING_HOURS = 6;

export const createBuildingSchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Building name is required'),
    code: z.string().min(2, 'Building code is required'),
    latitude: z.number(),
    longitude: z.number(),
    floorCount: z.number().int().min(1).default(1),
  }),
});

export const createRoomSchema = z.object({
  body: z.object({
    buildingId: z.string().uuid('Valid building ID required'),
    roomNumber: z.string().min(1, 'Room number is required'),
    floor: z.number().int().min(0).default(1),
    capacity: z.number().int().min(1).default(30),
    hasAC: z.boolean().default(true),
    hasProjector: z.boolean().default(true),
  }),
});

export const updateFacilitySchema = z.object({
  body: z.object({
    hasAC: z.boolean().optional(),
    hasProjector: z.boolean().optional(),
    isOccupied: z.boolean().optional(),
  }),
});

export const updateRoomSchema = z.object({
  body: z.object({
    roomNumber: z.string().min(1).optional(),
    floor: z.number().int().min(0).optional(),
    capacity: z.number().int().min(1).optional(),
  }),
});

export const availableRoomsQuerySchema = z.object({
  query: z
    .object({
      startTime: z.string().datetime('Valid start time required'),
      endTime: z.string().datetime('Valid end time required'),
      minCapacity: z.coerce.number().int().positive().optional(),
      buildingId: z.string().uuid().optional(),
    })
    .refine(q => new Date(q.startTime) < new Date(q.endTime), {
      message: 'startTime must be before endTime',
      path: ['endTime'],
    }),
});

export const createBookingSchema = z.object({
  body: z
    .object({
      roomId: z.string().uuid('Valid room ID required'),
      startTime: z.string().datetime('Valid start time required'),
      endTime: z.string().datetime('Valid end time required'),
      purpose: z.string().optional(),
    })
    .refine(b => new Date(b.startTime) < new Date(b.endTime), {
      message: 'Start time must be before end time',
      path: ['endTime'],
    })
    .refine(b => new Date(b.startTime).getTime() > Date.now(), {
      message: 'Start time must be in the future',
      path: ['startTime'],
    })
    .refine(b => new Date(b.endTime).getTime() - new Date(b.startTime).getTime() <= MAX_BOOKING_HOURS * 3600_000, {
      message: `A single booking cannot exceed ${MAX_BOOKING_HOURS} hours`,
      path: ['endTime'],
    }),
});

export const roomCalendarQuerySchema = z.object({
  query: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format'),
    buildingId: z.string().uuid().optional(),
    roomId: z.string().uuid().optional(),
  }),
});

export const createSlotBookingSchema = z.object({
  body: z.object({
    roomId: z.string().uuid('Valid room ID required'),
    bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format'),
    slotStartMinute: z.number().int().min(SLOT_OPEN_MINUTE).max(SLOT_CLOSE_MINUTE - SLOT_DURATION_MINUTES).refine(value => (value - SLOT_OPEN_MINUTE) % SLOT_DURATION_MINUTES === 0, 'Select a one-hour campus slot'),
    purpose: z.string().trim().max(500).optional(),
  }),
});

export const updateBookingStatusSchema = z.object({
  body: z.object({
    status: z.nativeEnum(BookingStatus),
  }),
});

export const createScheduleSchema = z.object({
  body: z
    .object({
      roomId: z.string().uuid('Valid room ID required'),
      dayOfWeek: z.number().int().min(0).max(6),
      startMinute: z.number().int().min(0).max(1439),
      endMinute: z.number().int().min(1).max(1440),
      courseName: z.string().optional(),
    })
    .refine(s => s.startMinute < s.endMinute, {
      message: 'startMinute must be before endMinute',
      path: ['endMinute'],
    }),
});

export const updateScheduleSchema = z.object({
  body: z
    .object({
      dayOfWeek: z.number().int().min(0).max(6).optional(),
      startMinute: z.number().int().min(0).max(1439).optional(),
      endMinute: z.number().int().min(1).max(1440).optional(),
      courseName: z.string().nullable().optional(),
    })
    .refine(s => s.startMinute === undefined || s.endMinute === undefined || s.startMinute < s.endMinute, {
      message: 'startMinute must be before endMinute',
      path: ['endMinute'],
    }),
});
