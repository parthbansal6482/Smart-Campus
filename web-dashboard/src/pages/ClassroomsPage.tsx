import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, Clock3, DoorOpen, Plus, Search } from 'lucide-react';
import { classroomService } from '../services/classroom.service';
import { REALTIME_EVENTS } from '../services/socket';
import { Building, ClassSchedule, Room, Booking, BookingStatus, RoomCalendar, RoomCalendarSlot } from '../types';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input, Select, Switch } from '../components/ui/Field';
import { Tabs, Segmented } from '../components/ui/Tabs';
import { Table, THead, TBody, TR, TH, TD } from '../components/ui/Table';
import { EmptyState, PageHeader, SkeletonRows } from '../components/ui/Feedback';
import { ConfirmDialog, Modal } from '../components/ui/Modal';
import { toast } from '../components/ui/Toast';
import { formatTimeRange, getErrorMessage, humanize } from '../lib/utils';
import { useAuthStore } from '../store/authStore';
import type { Tone } from '../lib/status';

type Section = 'calendar' | 'rooms' | 'bookings' | 'schedule';
type OccupancyFilter = 'all' | 'free' | 'in-use';
type BookingFilter = 'upcoming' | 'past' | 'all';

const bookingTone: Record<BookingStatus, Tone> = {
  PENDING: 'info',
  CONFIRMED: 'ok',
  CANCELLED: 'neutral',
  COMPLETED: 'neutral',
};

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const formatMinute = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const nextWeekday = () => { const date = new Date(); while (date.getDay() === 0 || date.getDay() === 6) date.setDate(date.getDate() + 1); return isoDate(date); };

interface ScheduleForm {
  id?: string;
  roomId: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  courseName: string;
}

interface BuildingForm { id?: string; name: string; code: string; latitude: string; longitude: string; floorCount: string }
interface RoomForm { id?: string; buildingId: string; roomNumber: string; floor: string; capacity: string; hasAC: boolean; hasProjector: boolean }

export const ClassroomsPage: React.FC = () => {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [buildingRecords, setBuildingRecords] = useState<Building[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [schedules, setSchedules] = useState<ClassSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState<Section>('calendar');
  const [building, setBuilding] = useState('all');
  const [occupancy, setOccupancy] = useState<OccupancyFilter>('all');
  const [search, setSearch] = useState('');
  const [bookingFilter, setBookingFilter] = useState<BookingFilter>('upcoming');
  const [pendingRoomId, setPendingRoomId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [scheduleForm, setScheduleForm] = useState<ScheduleForm | null>(null);
  const [scheduleDeleteTarget, setScheduleDeleteTarget] = useState<ClassSchedule | null>(null);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [buildingForm, setBuildingForm] = useState<BuildingForm | null>(null);
  const [roomForm, setRoomForm] = useState<RoomForm | null>(null);
  const [inventorySaving, setInventorySaving] = useState(false);
  const [calendarDate, setCalendarDate] = useState(nextWeekday);
  const [calendar, setCalendar] = useState<RoomCalendar | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarSelection, setCalendarSelection] = useState<{ roomId: string; roomLabel: string; slot: RoomCalendarSlot } | null>(null);
  const [calendarPurpose, setCalendarPurpose] = useState('');
  const [calendarBooking, setCalendarBooking] = useState(false);
  const userRole = useAuthStore(state => state.user?.role);
  const canManageRooms = userRole === 'ADMIN';
  const canManageFacilities = canManageRooms || userRole === 'FACULTY';

  const loadData = useCallback(async () => {
    const [roomsRes, bookingsRes] = await Promise.allSettled([
      classroomService.getRooms(),
      classroomService.getBookings(true),
    ]);
    const buildingRes = await classroomService.getBuildings().catch(() => null);
    if (roomsRes.status === 'fulfilled') setRooms(roomsRes.value);
    if (bookingsRes.status === 'fulfilled') setBookings(bookingsRes.value);
    if (buildingRes) setBuildingRecords(buildingRes);
    const schedulesRes = await classroomService.getSchedules().catch(() => null);
    if (schedulesRes) setSchedules(schedulesRes);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
    window.addEventListener(REALTIME_EVENTS.classroomsChanged, loadData);
    return () => window.removeEventListener(REALTIME_EVENTS.classroomsChanged, loadData);
  }, [loadData]);

  useEffect(() => {
    if (section !== 'calendar') return;
    setCalendarLoading(true);
    const buildingId = building === 'all' ? undefined : rooms.find(room => room.building?.code === building)?.buildingId;
    classroomService.getCalendar(calendarDate, buildingId ? { buildingId } : undefined)
      .then(setCalendar)
      .catch(err => toast.error(getErrorMessage(err, 'Couldn’t load the room calendar.')))
      .finally(() => setCalendarLoading(false));
  }, [section, calendarDate, building, rooms]);

  const buildings = useMemo(() => {
    const map = new Map<string, string>();
    rooms.forEach(r => r.building && map.set(r.building.code, r.building.name));
    return Array.from(map.entries());
  }, [rooms]);

  const filteredRooms = rooms.filter(r => {
    if (building !== 'all' && r.building?.code !== building) return false;
    if (occupancy === 'free' && r.isOccupied) return false;
    if (occupancy === 'in-use' && !r.isOccupied) return false;
    if (search) {
      const q = search.toLowerCase();
      return r.roomNumber.toLowerCase().includes(q) || r.building?.name.toLowerCase().includes(q);
    }
    return true;
  });

  const now = Date.now();
  const filteredBookings = bookings.filter(b => {
    const ended = new Date(b.endTime).getTime() < now;
    if (bookingFilter === 'upcoming') return !ended && b.status !== 'CANCELLED';
    if (bookingFilter === 'past') return ended || b.status === 'CANCELLED';
    return true;
  });
  const upcomingCount = bookings.filter(b => new Date(b.endTime).getTime() >= now && b.status !== 'CANCELLED').length;

  const updateRoom = async (room: Room, patch: Partial<Pick<Room, 'hasAC' | 'hasProjector' | 'isOccupied'>>) => {
    setPendingRoomId(room.id);
    try {
      const updated = await classroomService.updateFacilities(room.id, patch);
      setRooms(prev => prev.map(r => (r.id === room.id ? { ...r, ...updated } : r)));
      if ('isOccupied' in patch) toast.success(`${room.roomNumber} marked ${patch.isOccupied ? 'in use' : 'free'}`);
    } catch (err) {
      toast.error(getErrorMessage(err, `Couldn’t update ${room.roomNumber}.`));
    } finally {
      setPendingRoomId(null);
    }
  };

  const setBookingStatus = async (booking: Booking, status: BookingStatus) => {
    try {
      const updated = await classroomService.updateBookingStatus(booking.id, status);
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, status: updated.status } : b)));
      toast.success(status === 'CANCELLED' ? 'Booking cancelled' : `Booking ${humanize(status).toLowerCase()}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Couldn’t update the booking.'));
    } finally {
      setCancelTarget(null);
    }
  };

  const saveSchedule = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!scheduleForm) return;
    setScheduleSaving(true);
    const payload = {
      roomId: scheduleForm.roomId,
      dayOfWeek: Number(scheduleForm.dayOfWeek),
      startMinute: Number(scheduleForm.startTime.split(':')[0]) * 60 + Number(scheduleForm.startTime.split(':')[1]),
      endMinute: Number(scheduleForm.endTime.split(':')[0]) * 60 + Number(scheduleForm.endTime.split(':')[1]),
      courseName: scheduleForm.courseName.trim() || undefined,
    };
    try {
      if (scheduleForm.id) {
        const updated = await classroomService.updateSchedule(scheduleForm.id, payload);
        setSchedules(prev => prev.map(schedule => (schedule.id === updated.id ? { ...schedule, ...updated } : schedule)));
        toast.success('Recurring class updated');
      } else {
        const created = await classroomService.createSchedule(payload);
        const room = rooms.find(candidate => candidate.id === payload.roomId);
        setSchedules(prev => [...prev, { ...created, room }].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute));
        toast.success('Recurring class added');
      }
      setScheduleForm(null);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Couldn’t save the recurring class.'));
    } finally {
      setScheduleSaving(false);
    }
  };

  const deleteSchedule = async () => {
    if (!scheduleDeleteTarget) return;
    try {
      await classroomService.deleteSchedule(scheduleDeleteTarget.id);
      setSchedules(prev => prev.filter(schedule => schedule.id !== scheduleDeleteTarget.id));
      toast.success('Recurring class removed');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Couldn’t remove the recurring class.'));
    } finally {
      setScheduleDeleteTarget(null);
    }
  };

  const saveBuilding = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!buildingForm) return;
    setInventorySaving(true);
    try {
      const payload = { name: buildingForm.name.trim(), code: buildingForm.code.trim().toUpperCase(), latitude: Number(buildingForm.latitude), longitude: Number(buildingForm.longitude), floorCount: Number(buildingForm.floorCount) };
      const saved = buildingForm.id ? null : await classroomService.createBuilding(payload);
      if (saved) setBuildingRecords(prev => [...prev, saved].sort((a, b) => a.name.localeCompare(b.name)));
      if (saved) toast.success(`${saved.name} added`);
      setBuildingForm(null);
    } catch (err) { toast.error(getErrorMessage(err, 'Couldn’t save the building.')); } finally { setInventorySaving(false); }
  };

  const saveRoom = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!roomForm) return;
    setInventorySaving(true);
    try {
      const payload = { roomNumber: roomForm.roomNumber.trim(), floor: Number(roomForm.floor), capacity: Number(roomForm.capacity) };
      const saved = roomForm.id ? await classroomService.updateRoom(roomForm.id, payload) : await classroomService.createRoom({ ...payload, buildingId: roomForm.buildingId, hasAC: roomForm.hasAC, hasProjector: roomForm.hasProjector });
      const building = buildingRecords.find(item => item.id === (roomForm.id ? saved.buildingId : roomForm.buildingId));
      setRooms(prev => roomForm.id ? prev.map(room => room.id === saved.id ? { ...room, ...saved, building: saved.building || building } : room) : [...prev, { ...saved, building: saved.building || building }]);
      toast.success(roomForm.id ? 'Room details updated' : 'Room added');
      setRoomForm(null);
    } catch (err) { toast.error(getErrorMessage(err, 'Couldn’t save the room.')); } finally { setInventorySaving(false); }
  };

  const bookCalendarSlot = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!calendarSelection) return;
    setCalendarBooking(true);
    try {
      await classroomService.createSlotBooking({ roomId: calendarSelection.roomId, bookingDate: calendarDate, slotStartMinute: calendarSelection.slot.startMinute, purpose: calendarPurpose.trim() || undefined });
      toast.success(`${calendarSelection.roomLabel} booked for ${calendarSelection.slot.label}`);
      setCalendarSelection(null);
      setCalendarPurpose('');
      const buildingId = building === 'all' ? undefined : rooms.find(room => room.building?.code === building)?.buildingId;
      const refreshed = await classroomService.getCalendar(calendarDate, buildingId ? { buildingId } : undefined);
      setCalendar(refreshed);
    } catch (err) {
      toast.error(getErrorMessage(err, 'That slot was just taken. Choose another slot.'));
    } finally {
      setCalendarBooking(false);
    }
  };

  const freeCount = rooms.filter(r => !r.isOccupied).length;

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Classrooms"
        description={
          loading
            ? 'Room availability, equipment and bookings across campus.'
            : `${rooms.length} rooms across ${buildings.length} ${buildings.length === 1 ? 'building' : 'buildings'} · ${freeCount} free right now`
        }
        actions={canManageRooms && section === 'schedule' ? <Button size="sm" onClick={() => setScheduleForm({ roomId: rooms[0]?.id || '', dayOfWeek: '1', startTime: '09:00', endTime: '10:00', courseName: '' })} disabled={rooms.length === 0}><Plus className="w-4 h-4" /> Add recurring class</Button> : canManageRooms && section === 'rooms' ? <div className="flex gap-2"><Button size="sm" variant="secondary" onClick={() => setBuildingForm({ name: '', code: '', latitude: '', longitude: '', floorCount: '1' })}><Plus className="w-4 h-4" /> Building</Button><Button size="sm" onClick={() => setRoomForm({ buildingId: buildingRecords[0]?.id || '', roomNumber: '', floor: '1', capacity: '30', hasAC: true, hasProjector: true })} disabled={buildingRecords.length === 0}><Plus className="w-4 h-4" /> Room</Button></div> : undefined}
      />

      <Tabs
        className="mb-6"
        value={section}
        onChange={setSection}
        items={[
          { value: 'calendar', label: 'Calendar' },
          { value: 'rooms', label: 'Rooms', count: rooms.length },
          { value: 'bookings', label: 'Bookings', count: upcomingCount },
          ...(canManageRooms ? [{ value: 'schedule' as Section, label: 'Recurring classes', count: schedules.length }] : []),
        ]}
      />

      {section === 'calendar' ? (
        <Card>
          <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm font-medium text-ink">Room availability</p>
              <p className="mt-1 text-xs text-ink-3">Nine one-hour slots · Monday to Friday · {calendar?.timezone || 'campus timezone'}</p>
            </div>
            <div className="flex items-end gap-2">
              <Input label="Date" type="date" value={calendarDate} onChange={event => setCalendarDate(event.target.value)} className="h-9" />
              <Segmented value={building} onChange={setBuilding} items={[{ value: 'all', label: 'All buildings' }, ...buildings.map(([code]) => ({ value: code, label: code }))]} />
            </div>
          </div>
          {calendarLoading ? <div className="p-5"><SkeletonRows rows={7} /></div> : !calendar || calendar.rooms.length === 0 ? <EmptyState icon={CalendarDays} title="No rooms available" description="Add buildings and rooms to populate the campus calendar." /> : (
            <div className="overflow-x-auto p-4">
              <div className="min-w-[920px]">
                <div className="grid grid-cols-[220px_repeat(9,minmax(78px,1fr))] gap-1 text-[11px] text-ink-3">
                  <div className="px-2 py-2">Room</div>
                  {calendar.slots.map(slot => <div key={slot.startMinute} className="px-2 py-2 text-center">{slot.label}</div>)}
                  {calendar.rooms.map(room => <React.Fragment key={room.id}>
                    <div className="border-t border-line px-2 py-3"><p className="font-medium text-ink">{room.roomNumber}</p><p className="text-[11px] text-ink-3">{room.building?.name} · {room.capacity} seats</p></div>
                    {room.slots.map(slot => {
                      const tone = slot.status === 'FREE' ? 'border-ok/30 bg-ok/10 text-ok' : slot.status === 'BOOKED' ? 'border-critical/20 bg-critical/10 text-critical' : slot.status === 'PAST' ? 'border-line bg-sunken text-ink-4' : 'border-warn/30 bg-warn/10 text-warn';
                      return <button key={`${room.id}-${slot.startMinute}`} type="button" disabled={slot.status !== 'FREE'} onClick={() => setCalendarSelection({ roomId: room.id, roomLabel: `${room.building?.name} · ${room.roomNumber}`, slot })} className={`min-h-16 border px-2 py-2 text-center text-[11px] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:hover:translate-y-0 ${tone}`} title={slot.status === 'FREE' ? 'Book this slot' : slot.status.replace('_', ' ').toLowerCase()}>{slot.status === 'FREE' ? 'Free' : slot.status === 'CLASS_SCHEDULED' ? 'Class' : slot.status === 'BOOKED' ? 'Booked' : 'Past'}</button>;
                    })}
                  </React.Fragment>)}
                </div>
              </div>
            </div>
          )}
        </Card>
      ) : section === 'rooms' ? (
        <Card>
          <div className="flex flex-col xl:flex-row xl:items-center gap-3 justify-between p-4 border-b border-line">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                value={building}
                onChange={setBuilding}
                items={[{ value: 'all', label: 'All buildings' }, ...buildings.map(([code]) => ({ value: code, label: code }))]}
              />
              <Segmented
                value={occupancy}
                onChange={setOccupancy}
                items={[
                  { value: 'all', label: 'Any status' },
                  { value: 'free', label: 'Free' },
                  { value: 'in-use', label: 'In use' },
                ]}
              />
            </div>
            <div className="w-full xl:w-64">
              <Input
                aria-label="Search rooms"
                placeholder="Search rooms"
                value={search}
                onChange={e => setSearch(e.target.value)}
                leading={<Search className="w-4 h-4" />}
                className="h-9"
              />
            </div>
          </div>

          {loading ? (
            <div className="pt-5">
              <SkeletonRows rows={4} />
            </div>
          ) : filteredRooms.length === 0 ? (
            <EmptyState
              icon={DoorOpen}
              title={rooms.length === 0 ? 'No rooms yet' : 'No rooms match these filters'}
              description={rooms.length === 0 ? 'Rooms added by an administrator will appear here.' : 'Try a different building or status.'}
            />
          ) : (
            <Table>
              <THead className="border-t-0">
                <tr>
                  <TH>Room</TH>
                  <TH>Building</TH>
                  <TH className="text-right">Seats</TH>
                  <TH>Air conditioning</TH>
                  <TH>Projector</TH>
                  <TH>Status</TH>
                  <TH className="text-right">
                    <span className="sr-only">Actions</span>
                  </TH>
                </tr>
              </THead>
              <TBody>
                {filteredRooms.map(room => (
                  <TR key={room.id}>
                    <TD>
                      <p className="text-ink font-medium">{room.roomNumber}</p>
                      <p className="text-xs text-ink-3">Floor {room.floor}</p>
                    </TD>
                    <TD>{room.building?.name}</TD>
                    <TD className="text-right tabular">{room.capacity}</TD>
                    <TD>
                      {canManageFacilities && <Switch
                        label={`Air conditioning in ${room.roomNumber}`}
                        checked={room.hasAC}
                        disabled={pendingRoomId === room.id}
                        onChange={value => updateRoom(room, { hasAC: value })}
                      />}
                    </TD>
                    <TD>
                      {canManageFacilities && <Switch
                        label={`Projector in ${room.roomNumber}`}
                        checked={room.hasProjector}
                        disabled={pendingRoomId === room.id}
                        onChange={value => updateRoom(room, { hasProjector: value })}
                      />}
                    </TD>
                    <TD>
                      <Badge tone={room.isOccupied ? 'warn' : 'ok'}>{room.isOccupied ? 'In use' : 'Free'}</Badge>
                    </TD>
                    <TD className="text-right">
                      {canManageFacilities && <Button
                        variant="ghost"
                        size="sm"
                        disabled={pendingRoomId === room.id}
                        onClick={() => updateRoom(room, { isOccupied: !room.isOccupied })}
                      >
                        {room.isOccupied ? 'Mark free' : 'Mark in use'}
                      </Button>}
                      {canManageRooms && <Button variant="ghost" size="sm" onClick={() => setRoomForm({ id: room.id, buildingId: room.buildingId, roomNumber: room.roomNumber, floor: String(room.floor), capacity: String(room.capacity), hasAC: room.hasAC, hasProjector: room.hasProjector })}>Edit</Button>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      ) : section === 'bookings' ? (
        <Card>
          <div className="p-4 border-b border-line">
            <Segmented
              value={bookingFilter}
              onChange={setBookingFilter}
              items={[
                { value: 'upcoming', label: 'Upcoming' },
                { value: 'past', label: 'Past & cancelled' },
                { value: 'all', label: 'All' },
              ]}
            />
          </div>
          {loading ? (
            <div className="pt-5">
              <SkeletonRows rows={3} />
            </div>
          ) : filteredBookings.length === 0 ? (
            <EmptyState
              icon={CalendarDays}
              title={bookingFilter === 'upcoming' ? 'No upcoming bookings' : 'Nothing here yet'}
              description="Bookings made by students and faculty in the app appear here."
            />
          ) : (
            <Table>
              <THead className="border-t-0">
                <tr>
                  <TH>Room</TH>
                  <TH>When</TH>
                  <TH>Booked by</TH>
                  <TH>Purpose</TH>
                  <TH>Status</TH>
                  <TH className="text-right">
                    <span className="sr-only">Actions</span>
                  </TH>
                </tr>
              </THead>
              <TBody>
                {filteredBookings.map(booking => {
                  const ended = new Date(booking.endTime).getTime() < now;
                  return (
                    <TR key={booking.id}>
                      <TD>
                        <p className="text-ink font-medium">{booking.room?.roomNumber}</p>
                        <p className="text-xs text-ink-3">{booking.room?.building?.name}</p>
                      </TD>
                      <TD className="whitespace-nowrap">{formatTimeRange(booking.startTime, booking.endTime)}</TD>
                      <TD>
                        <p className="text-ink">{booking.user?.name}</p>
                        <p className="text-xs text-ink-3">{booking.user?.role && humanize(booking.user.role)}</p>
                      </TD>
                      <TD className="max-w-[220px] truncate">{booking.purpose || '—'}</TD>
                      <TD>
                        <Badge tone={bookingTone[booking.status]}>{humanize(booking.status)}</Badge>
                      </TD>
                      <TD className="text-right whitespace-nowrap">
                        {booking.status === 'PENDING' && (
                          <Button size="sm" variant="secondary" onClick={() => setBookingStatus(booking, 'CONFIRMED')}>
                            Approve
                          </Button>
                        )}
                        {!ended && (booking.status === 'PENDING' || booking.status === 'CONFIRMED') && (
                          <Button size="sm" variant="ghost" onClick={() => setCancelTarget(booking)}>
                            Cancel
                          </Button>
                        )}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </Card>
      ) : (
        <Card>
          {loading ? (
            <div className="pt-5"><SkeletonRows rows={4} /></div>
          ) : schedules.length === 0 ? (
            <EmptyState icon={Clock3} title="No recurring classes" description="Add the standing timetable so availability searches never offer a room during a scheduled lecture." action={<Button size="sm" onClick={() => setScheduleForm({ roomId: rooms[0]?.id || '', dayOfWeek: '1', startTime: '09:00', endTime: '10:00', courseName: '' })}><Plus className="w-4 h-4" /> Add recurring class</Button>} />
          ) : (
            <Table>
              <THead className="border-t-0"><tr><TH>Room</TH><TH>Day</TH><TH>Time</TH><TH>Course</TH><TH className="text-right"><span className="sr-only">Actions</span></TH></tr></THead>
              <TBody>
                {schedules.map(schedule => (
                  <TR key={schedule.id}>
                    <TD><p className="text-ink font-medium">{schedule.room?.roomNumber || rooms.find(room => room.id === schedule.roomId)?.roomNumber}</p><p className="text-xs text-ink-3">{schedule.room?.building?.name || rooms.find(room => room.id === schedule.roomId)?.building?.name}</p></TD>
                    <TD>{days[schedule.dayOfWeek]}</TD>
                    <TD className="whitespace-nowrap tabular">{formatMinute(schedule.startMinute)}–{formatMinute(schedule.endMinute)}</TD>
                    <TD>{schedule.courseName || 'Untitled class'}</TD>
                    <TD className="text-right whitespace-nowrap"><Button size="sm" variant="ghost" onClick={() => setScheduleForm({ id: schedule.id, roomId: schedule.roomId, dayOfWeek: String(schedule.dayOfWeek), startTime: formatMinute(schedule.startMinute), endTime: formatMinute(schedule.endMinute), courseName: schedule.courseName || '' })}>Edit</Button><Button size="sm" variant="ghost" onClick={() => setScheduleDeleteTarget(schedule)}>Remove</Button></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      )}

      <ConfirmDialog
        isOpen={!!cancelTarget}
        title="Cancel booking?"
        description={
          cancelTarget
            ? `${cancelTarget.room?.roomNumber} for ${cancelTarget.user?.name} (${formatTimeRange(cancelTarget.startTime, cancelTarget.endTime)}) will be released.`
            : ''
        }
        confirmLabel="Cancel booking"
        destructive
        onConfirm={() => cancelTarget && setBookingStatus(cancelTarget, 'CANCELLED')}
        onCancel={() => setCancelTarget(null)}
      />

      <ConfirmDialog isOpen={!!scheduleDeleteTarget} title="Remove recurring class?" description={scheduleDeleteTarget ? `${scheduleDeleteTarget.courseName || 'This class'} will no longer block room availability on ${days[scheduleDeleteTarget.dayOfWeek]}.` : ''} confirmLabel="Remove class" destructive onConfirm={deleteSchedule} onCancel={() => setScheduleDeleteTarget(null)} />

      <Modal isOpen={!!scheduleForm} onClose={() => setScheduleForm(null)} title={scheduleForm?.id ? 'Edit recurring class' : 'Add recurring class'} description="Keep the standing timetable accurate so room searches remain reliable." footer={<><Button variant="ghost" onClick={() => setScheduleForm(null)}>Cancel</Button><Button type="submit" form="schedule-form" isLoading={scheduleSaving}>Save class</Button></>}>
        {scheduleForm && <form id="schedule-form" onSubmit={saveSchedule} className="space-y-4">
          <Select label="Room" value={scheduleForm.roomId} onChange={event => setScheduleForm({ ...scheduleForm, roomId: event.target.value })} required>{rooms.map(room => <option key={room.id} value={room.id}>{room.roomNumber} · {room.building?.name}</option>)}</Select>
          <Select label="Day" value={scheduleForm.dayOfWeek} onChange={event => setScheduleForm({ ...scheduleForm, dayOfWeek: event.target.value })}>{days.map((day, index) => <option key={day} value={index}>{day}</option>)}</Select>
          <div className="grid grid-cols-2 gap-3"><Input label="Starts" type="time" value={scheduleForm.startTime} onChange={event => setScheduleForm({ ...scheduleForm, startTime: event.target.value })} required /><Input label="Ends" type="time" value={scheduleForm.endTime} onChange={event => setScheduleForm({ ...scheduleForm, endTime: event.target.value })} required /></div>
          <Input label="Course or class name" placeholder="e.g. Data structures" value={scheduleForm.courseName} onChange={event => setScheduleForm({ ...scheduleForm, courseName: event.target.value })} />
        </form>}
      </Modal>

      <Modal isOpen={!!buildingForm} onClose={() => setBuildingForm(null)} title="Add building" description="Register a campus building before adding its rooms." footer={<><Button variant="ghost" onClick={() => setBuildingForm(null)}>Cancel</Button><Button type="submit" form="building-form" isLoading={inventorySaving}>Save building</Button></>}>
        {buildingForm && <form id="building-form" onSubmit={saveBuilding} className="space-y-4"><div className="grid grid-cols-2 gap-3"><Input label="Building name" value={buildingForm.name} onChange={e => setBuildingForm({ ...buildingForm, name: e.target.value })} required /><Input label="Code" value={buildingForm.code} onChange={e => setBuildingForm({ ...buildingForm, code: e.target.value })} required /></div><div className="grid grid-cols-2 gap-3"><Input label="Latitude" type="number" step="any" value={buildingForm.latitude} onChange={e => setBuildingForm({ ...buildingForm, latitude: e.target.value })} required /><Input label="Longitude" type="number" step="any" value={buildingForm.longitude} onChange={e => setBuildingForm({ ...buildingForm, longitude: e.target.value })} required /></div><Input label="Floors" type="number" min="1" value={buildingForm.floorCount} onChange={e => setBuildingForm({ ...buildingForm, floorCount: e.target.value })} required /></form>}
      </Modal>

      <Modal isOpen={!!roomForm} onClose={() => setRoomForm(null)} title={roomForm?.id ? 'Edit room details' : 'Add room'} description="Keep room identity and capacity aligned with the physical campus." footer={<><Button variant="ghost" onClick={() => setRoomForm(null)}>Cancel</Button><Button type="submit" form="room-form" isLoading={inventorySaving}>Save room</Button></>}>
        {roomForm && <form id="room-form" onSubmit={saveRoom} className="space-y-4"><Select label="Building" value={roomForm.buildingId} onChange={e => setRoomForm({ ...roomForm, buildingId: e.target.value })} disabled={!!roomForm.id}>{buildingRecords.map(building => <option key={building.id} value={building.id}>{building.code} · {building.name}</option>)}</Select><div className="grid grid-cols-2 gap-3"><Input label="Room number" value={roomForm.roomNumber} onChange={e => setRoomForm({ ...roomForm, roomNumber: e.target.value })} required /><Input label="Floor" type="number" min="0" value={roomForm.floor} onChange={e => setRoomForm({ ...roomForm, floor: e.target.value })} required /></div><Input label="Capacity" type="number" min="1" value={roomForm.capacity} onChange={e => setRoomForm({ ...roomForm, capacity: e.target.value })} required />{!roomForm.id && <div className="flex gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={roomForm.hasAC} onChange={e => setRoomForm({ ...roomForm, hasAC: e.target.checked })} /> Air conditioning</label><label className="flex items-center gap-2"><input type="checkbox" checked={roomForm.hasProjector} onChange={e => setRoomForm({ ...roomForm, hasProjector: e.target.checked })} /> Projector</label></div>}</form>}
      </Modal>

      <Modal isOpen={!!calendarSelection} onClose={() => setCalendarSelection(null)} title="Book room slot" description={calendarSelection ? `${calendarSelection.roomLabel} · ${calendarSelection.slot.label} · ${calendarDate}` : ''} footer={<><Button variant="ghost" onClick={() => setCalendarSelection(null)}>Cancel</Button><Button type="submit" form="calendar-booking-form" isLoading={calendarBooking}>Confirm booking</Button></>}>
        {calendarSelection && <form id="calendar-booking-form" onSubmit={bookCalendarSlot} className="space-y-4"><Input label="Purpose (optional)" placeholder="e.g. Group study or project review" value={calendarPurpose} onChange={event => setCalendarPurpose(event.target.value)} /><p className="text-xs text-ink-3">This reserves exactly one hour. The server will re-check availability before confirming.</p></form>}
      </Modal>
    </>
  );
};
