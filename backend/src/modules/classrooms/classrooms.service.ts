import { prisma } from '../../config/db';
import { config } from '../../config';
import { BookingStatus, Role } from '@prisma/client';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { recordAudit } from '../../utils/audit';
import { getSocketIO } from '../../sockets/socket.server';
import { settingsService } from '../settings/settings.service';
import { BOOKING_VIEWERS, publishChange } from '../../sockets/liveSync';
import { dateOnlyUtc, dayOfWeekForDate, isWeekday, roomSlotDefinitions, zonedSlotDate } from './roomSlots';

interface DaySegment {
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
}

/** Splits a (possibly multi-day) time range into per-calendar-day minute-of-day segments,
 *  so a recurring weekly schedule (keyed by day-of-week + minute-of-day) can be checked
 *  for overlap against an arbitrary start/end timestamp range. */
const splitByDay = (start: Date, end: Date): DaySegment[] => {
  const segments: DaySegment[] = [];
  let cursor = new Date(start);

  while (cursor < end) {
    const dayStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 0, 0, 0, 0);
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);
    const segmentEnd = end < dayEnd ? end : dayEnd;

    segments.push({
      dayOfWeek: cursor.getDay(),
      startMinute: Math.floor((cursor.getTime() - dayStart.getTime()) / 60_000),
      endMinute: Math.ceil((segmentEnd.getTime() - dayStart.getTime()) / 60_000),
    });

    cursor = segmentEnd;
  }

  return segments;
};

const scheduleConflicts = (
  schedules: { dayOfWeek: number; startMinute: number; endMinute: number }[],
  segments: DaySegment[]
): boolean =>
  segments.some(segment =>
    schedules.some(
      schedule =>
        schedule.dayOfWeek === segment.dayOfWeek &&
        schedule.startMinute < segment.endMinute &&
        schedule.endMinute > segment.startMinute
    )
  );

export class ClassroomsService {
  // Buildings
  async getBuildings() {
    return prisma.building.findMany({
      include: { rooms: true },
      orderBy: { name: 'asc' },
    });
  }

  async createBuilding(data: { name: string; code: string; latitude: number; longitude: number; floorCount?: number }) {
    const building = await prisma.building.create({ data });
    publishChange('buildings', { all: true }, 'created', [building.id]);
    return building;
  }

  // Rooms
  async getRooms(filters?: { buildingId?: string; isOccupied?: boolean; minCapacity?: number }) {
    return prisma.room.findMany({
      where: {
        buildingId: filters?.buildingId,
        isOccupied: filters?.isOccupied,
        capacity: filters?.minCapacity ? { gte: filters.minCapacity } : undefined,
      },
      include: {
        building: true,
        bookings: {
          where: { endTime: { gte: new Date() }, status: BookingStatus.CONFIRMED },
          orderBy: { startTime: 'asc' },
          take: 3,
        },
      },
      orderBy: { roomNumber: 'asc' },
    });
  }

  /** The actual "find me a free room" search the classroom module exists for: rooms with no
   *  confirmed booking and no recurring class scheduled during the requested window. */
  async getAvailableRooms(params: { startTime: Date; endTime: Date; minCapacity?: number; buildingId?: string }) {
    const segments = splitByDay(params.startTime, params.endTime);
    const daysOfWeek = Array.from(new Set(segments.map(s => s.dayOfWeek)));

    const candidates = await prisma.room.findMany({
      where: {
        buildingId: params.buildingId,
        capacity: params.minCapacity ? { gte: params.minCapacity } : undefined,
        bookings: {
          none: {
            status: BookingStatus.CONFIRMED,
            startTime: { lt: params.endTime },
            endTime: { gt: params.startTime },
          },
        },
      },
      include: {
        building: true,
        schedules: { where: { dayOfWeek: { in: daysOfWeek } } },
      },
      orderBy: { roomNumber: 'asc' },
    });

    return candidates
      .filter(room => !scheduleConflicts(room.schedules, segments))
      .map(({ schedules, ...room }) => room);
  }

  async getRoomById(id: string) {
    const room = await prisma.room.findUnique({
      where: { id },
      include: {
        building: true,
        bookings: {
          include: { user: { select: { id: true, name: true, email: true } } },
          orderBy: { startTime: 'desc' },
        },
        schedules: true,
      },
    });

    if (!room) {
      throw new NotFoundError('Classroom not found');
    }

    return room;
  }

  async createRoom(data: { buildingId: string; roomNumber: string; floor: number; capacity: number; hasAC?: boolean; hasProjector?: boolean }) {
    const room = await prisma.room.create({ data });
    publishChange('rooms', { all: true }, 'created', [room.id]);
    return room;
  }

  async updateFacilities(id: string, data: { hasAC?: boolean; hasProjector?: boolean; isOccupied?: boolean }, actorId: string) {
    const room = await prisma.room.findUnique({ where: { id } });
    if (!room) {
      throw new NotFoundError('Classroom not found');
    }

    const updated = await prisma.room.update({ where: { id }, data });
    publishChange('rooms', { all: true }, 'updated', [id]);

    try {
      getSocketIO().to(`room-${id}`).emit('classroom:occupancy_updated', updated);
      getSocketIO().emit('classroom:list_updated', updated);
    } catch {
      /* socket layer not initialized (e.g. tests) */
    }

    await recordAudit({ actorId, action: 'room.update_facilities', targetType: 'Room', targetId: id, metadata: data });
    return updated;
  }

  async updateRoom(id: string, data: { roomNumber?: string; floor?: number; capacity?: number }, actorId: string) {
    const room = await prisma.room.findUnique({ where: { id } });
    if (!room) throw new NotFoundError('Classroom not found');
    const updated = await prisma.room.update({ where: { id }, data, include: { building: true } });
    publishChange('rooms', { all: true }, 'updated', [id]);
    await recordAudit({ actorId, action: 'room.update', targetType: 'Room', targetId: id, metadata: data });
    return updated;
  }

  // Recurring class schedules
  async getSchedules(roomId?: string) {
    return prisma.classSchedule.findMany({
      where: { roomId },
      orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
    });
  }

  async createSchedule(data: { roomId: string; dayOfWeek: number; startMinute: number; endMinute: number; courseName?: string }) {
    const room = await prisma.room.findUnique({ where: { id: data.roomId } });
    if (!room) {
      throw new NotFoundError('Classroom not found');
    }
    const conflict = await prisma.classSchedule.findFirst({
      where: {
        roomId: data.roomId,
        dayOfWeek: data.dayOfWeek,
        startMinute: { lt: data.endMinute },
        endMinute: { gt: data.startMinute },
      },
      select: { id: true },
    });
    if (conflict) throw new ConflictError('This room already has a class during that recurring time');
    const created = await prisma.classSchedule.create({ data });
    publishChange('schedules', { all: true }, 'created', [created.id]);
    // A new recurring class changes which rooms are free.
    publishChange('rooms', { all: true }, 'updated', [data.roomId]);
    return created;
  }

  async updateSchedule(
    id: string,
    data: Partial<{ dayOfWeek: number; startMinute: number; endMinute: number; courseName: string | null }>
  ) {
    const schedule = await prisma.classSchedule.findUnique({ where: { id } });
    if (!schedule) {
      throw new NotFoundError('Schedule entry not found');
    }
    const next = {
      roomId: schedule.roomId,
      dayOfWeek: data.dayOfWeek ?? schedule.dayOfWeek,
      startMinute: data.startMinute ?? schedule.startMinute,
      endMinute: data.endMinute ?? schedule.endMinute,
    };
    if (next.startMinute >= next.endMinute) throw new BadRequestError('startMinute must be before endMinute');
    const conflict = await prisma.classSchedule.findFirst({
      where: {
        id: { not: id },
        roomId: next.roomId,
        dayOfWeek: next.dayOfWeek,
        startMinute: { lt: next.endMinute },
        endMinute: { gt: next.startMinute },
      },
      select: { id: true },
    });
    if (conflict) throw new ConflictError('This room already has a class during that recurring time');
    const updated = await prisma.classSchedule.update({ where: { id }, data });
    publishChange('schedules', { all: true }, 'updated', [id]);
    publishChange('rooms', { all: true }, 'updated', [updated.roomId]);
    return updated;
  }

  async deleteSchedule(id: string) {
    const schedule = await prisma.classSchedule.findUnique({ where: { id } });
    if (!schedule) {
      throw new NotFoundError('Schedule entry not found');
    }
    await prisma.classSchedule.delete({ where: { id } });
    publishChange('schedules', { all: true }, 'deleted', [id]);
    publishChange('rooms', { all: true }, 'updated', [schedule.roomId]);
  }

  // Bookings
  async getBookings(params: { userId?: string; skip: number; take: number }) {
    const where = params.userId ? { userId: params.userId } : undefined;
    const [bookings, total] = await prisma.$transaction([
      prisma.booking.findMany({
        where,
        include: {
          room: { include: { building: true } },
          user: { select: { id: true, name: true, email: true, role: true } },
        },
        orderBy: { startTime: 'desc' },
        skip: params.skip,
        take: params.take,
      }),
      prisma.booking.count({ where }),
    ]);
    return { bookings, total };
  }

  async getCalendar(params: { date: string; buildingId?: string; roomId?: string }) {
    if (!isWeekday(params.date)) throw new BadRequestError('Room calendars are available Monday through Friday only');
    const dayOfWeek = dayOfWeekForDate(params.date);
    const dayStart = zonedSlotDate(params.date, 0);
    const dayEnd = zonedSlotDate(params.date, 24 * 60);
    const rooms = await prisma.room.findMany({
      where: { id: params.roomId, buildingId: params.buildingId },
      include: {
        building: true,
        bookings: {
          where: {
            startTime: { lt: dayEnd },
            endTime: { gt: dayStart },
            status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
          },
          orderBy: { startTime: 'asc' },
        },
        schedules: { where: { dayOfWeek } },
      },
      orderBy: [{ building: { name: 'asc' } }, { roomNumber: 'asc' }],
    });
    const now = new Date();
    return {
      date: params.date,
      timezone: config.campus.timezone,
      slots: roomSlotDefinitions,
      rooms: rooms.map(({ bookings, schedules, ...room }) => ({
        ...room,
        slots: roomSlotDefinitions.map(slot => {
          const start = zonedSlotDate(params.date, slot.startMinute);
          const end = zonedSlotDate(params.date, slot.endMinute);
          const booking = bookings.find(item => item.startTime < end && item.endTime > start);
          const scheduled = schedules.some(item => item.startMinute < slot.endMinute && item.endMinute > slot.startMinute);
          const status = start <= now ? 'PAST' : booking ? 'BOOKED' : scheduled ? 'CLASS_SCHEDULED' : 'FREE';
          return {
            ...slot,
            status,
            booking: booking ? { id: booking.id, status: booking.status } : null,
          };
        }),
      })),
    };
  }

  async createSlotBooking(userId: string, data: { roomId: string; bookingDate: string; slotStartMinute: number; purpose?: string }) {
    if (!isWeekday(data.bookingDate)) throw new BadRequestError('Room bookings are available Monday through Friday only');
    const slot = roomSlotDefinitions.find(item => item.startMinute === data.slotStartMinute);
    if (!slot) throw new BadRequestError('Select a valid one-hour campus slot between 9 AM and 6 PM');
    const start = zonedSlotDate(data.bookingDate, slot.startMinute);
    const end = zonedSlotDate(data.bookingDate, slot.endMinute);
    if (start <= new Date()) throw new BadRequestError('This room slot is in the past');

    const room = await prisma.room.findUnique({ where: { id: data.roomId } });
    if (!room) throw new NotFoundError('Classroom not found');
    const { maxBookingDaysAhead } = await settingsService.getAll();
    if (start.getTime() > Date.now() + maxBookingDaysAhead * 24 * 60 * 60 * 1000) {
      throw new BadRequestError(`Rooms can be booked up to ${maxBookingDaysAhead} days ahead`);
    }

    const schedules = await prisma.classSchedule.findMany({ where: { roomId: data.roomId, dayOfWeek: dayOfWeekForDate(data.bookingDate) } });
    if (schedules.some(item => item.startMinute < slot.endMinute && item.endMinute > slot.startMinute)) {
      throw new ConflictError('This room has a scheduled class during the selected slot');
    }

    try {
      const booking = await prisma.booking.create({
        data: {
          userId,
          roomId: data.roomId,
          bookingDate: dateOnlyUtc(data.bookingDate),
          slotStartMinute: data.slotStartMinute,
          startTime: start,
          endTime: end,
          purpose: data.purpose,
          status: BookingStatus.CONFIRMED,
        },
        include: { room: { include: { building: true } } },
      });
      await recordAudit({ actorId: userId, action: 'booking.create', targetType: 'Booking', targetId: booking.id, metadata: { bookingDate: data.bookingDate, slotStartMinute: data.slotStartMinute } });
      publishChange('bookings', { users: [userId], roles: BOOKING_VIEWERS }, 'created', [booking.id]);
      publishChange('rooms', { all: true }, 'updated', [booking.roomId]);
      return booking;
    } catch (error) {
      if (error instanceof Error && (/bookings_active_room_date_slot_key/i.test(error.message) || /exclusion constraint/i.test(error.message))) {
        throw new ConflictError('This room slot has just been booked by someone else');
      }
      throw error;
    }
  }

  async createBooking(userId: string, data: { roomId: string; startTime: string; endTime: string; purpose?: string }) {
    const start = new Date(data.startTime);
    const end = new Date(data.endTime);

    const room = await prisma.room.findUnique({ where: { id: data.roomId } });
    if (!room) {
      throw new NotFoundError('Classroom not found');
    }

    const { maxBookingDaysAhead } = await settingsService.getAll();
    if (start.getTime() > Date.now() + maxBookingDaysAhead * 24 * 60 * 60 * 1000) {
      throw new BadRequestError(`Rooms can be booked up to ${maxBookingDaysAhead} days ahead`);
    }

    // Recurring-schedule conflicts are checked at the application level;
    // one-off booking conflicts are additionally enforced by a Postgres
    // EXCLUDE constraint (see the init_hardened_schema migration), which is
    // the only thing that can fully close the race between two concurrent
    // requests for the same room.
    const segments = splitByDay(start, end);
    const schedules = await prisma.classSchedule.findMany({
      where: { roomId: data.roomId, dayOfWeek: { in: segments.map(s => s.dayOfWeek) } },
    });
    if (scheduleConflicts(schedules, segments)) {
      throw new ConflictError('This room has a scheduled class during the requested time');
    }

    try {
      const booking = await prisma.booking.create({
        data: {
          userId,
          roomId: data.roomId,
          startTime: start,
          endTime: end,
          purpose: data.purpose,
          status: BookingStatus.CONFIRMED,
        },
        include: { room: { include: { building: true } } },
      });

      await recordAudit({ actorId: userId, action: 'booking.create', targetType: 'Booking', targetId: booking.id });
      publishChange('bookings', { users: [userId], roles: BOOKING_VIEWERS }, 'created', [booking.id]);
      // Availability of the room changed for everyone looking at the room list.
      publishChange('rooms', { all: true }, 'updated', [booking.roomId]);
      return booking;
    } catch (error) {
      if (error instanceof Error && /exclusion constraint/i.test(error.message)) {
        throw new ConflictError('Classroom is already booked for this time range');
      }
      throw error;
    }
  }

  async updateBookingStatus(id: string, status: BookingStatus, actor: { userId: string; role: Role }) {
    const booking = await prisma.booking.findUnique({ where: { id } });
    if (!booking) {
      throw new NotFoundError('Booking not found');
    }

    if (booking.status === BookingStatus.CANCELLED || booking.status === BookingStatus.COMPLETED) {
      throw new ConflictError(`This booking is already ${booking.status.toLowerCase()} and can no longer be changed`);
    }

    const isOwner = booking.userId === actor.userId;
    const isPrivileged = actor.role === Role.ADMIN || actor.role === Role.FACULTY;

    // The owner may only cancel their own booking; confirming/completing a
    // booking (or changing someone else's) is staff-only.
    if (!isPrivileged && !(isOwner && status === BookingStatus.CANCELLED)) {
      throw new ForbiddenError('You can only cancel your own bookings');
    }

    const updated = await prisma.booking.update({
      where: { id },
      data: { status },
      include: { room: true },
    });

    await recordAudit({
      actorId: actor.userId,
      action: 'booking.status_change',
      targetType: 'Booking',
      targetId: id,
      metadata: { from: booking.status, to: status },
    });
    publishChange('bookings', { users: [booking.userId], roles: BOOKING_VIEWERS }, 'updated', [id]);
    publishChange('rooms', { all: true }, 'updated', [booking.roomId]);

    return updated;
  }
}

export const classroomsService = new ClassroomsService();
