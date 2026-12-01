import React, { useEffect, useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { RootStackParamList, RoomCalendar } from '../types';
import { classroomService } from '../services/classroom.service';
import { realtimeEvents, REALTIME_EVENTS } from '../services/realtimeEvents';
import { getErrorMessage } from '../lib/format';
import { AppText } from '../components/AppText';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { Chips } from '../components/Chips';
import { Field } from '../components/Field';
import { Screen, SectionLabel, StickyFooter } from '../components/Screen';
import { StatusBadge } from '../components/StatusBadge';
import { floorLabel } from './ClassroomsScreen';
import { colors, spacing } from '../theme';
import { formatTime } from '../lib/format';

const SLOTS = [9, 10, 11, 12, 13, 14, 15, 16, 17];

const dayOptions = () => {
  const options: { value: string; label: string }[] = [];
  const d = new Date();
  while (options.length < 5) {
    if (d.getDay() >= 1 && d.getDay() <= 5) {
      const value = d.toISOString().slice(0, 10);
      const label = options.length === 0 ? 'Today' : options.length === 1 ? 'Next weekday' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric' });
      options.push({ value, label });
    }
    d.setDate(d.getDate() + 1);
  }
  return options;
};

const slotLabel = (hour: number) => formatTime(new Date(2000, 0, 1, hour));

export const BookRoomScreen: React.FC = () => {
  const navigation = useNavigation();
  const route = useRoute<RouteProp<RootStackParamList, 'BookRoom'>>();
  const [room, setRoom] = useState(route.params?.room);

  // The room's occupancy, capacity or name can change while this screen is open (staff edits,
  // another booking) — keep the header current.
  useEffect(() => {
    const id = route.params?.room?.id;
    if (!id) return;
    return realtimeEvents.on(REALTIME_EVENTS.classroomsChanged, () => {
      classroomService
        .getRooms()
        .then(rooms => setRoom(prev => rooms.find(r => r.id === id) ?? prev))
        .catch(() => undefined);
    });
  }, [route.params?.room?.id]);

  const days = useMemo(dayOptions, []);
  const currentHour = new Date().getHours();
  const [day, setDay] = useState(() => days[0]?.value ?? '');
  const [start, setStart] = useState(() => String(SLOTS.find(h => h > currentHour) ?? SLOTS[0]));
  const [purpose, setPurpose] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [slotAvailability, setSlotAvailability] = useState<boolean | null>(null);
  const [checkingAvailability, setCheckingAvailability] = useState(false);
  const [roomCalendar, setRoomCalendar] = useState<RoomCalendar | null>(null);

  const slotOptions = SLOTS.map(h => ({
    value: String(h),
    label: slotLabel(h),
  }));
  // If the chosen slot is no longer offered (e.g. switched back to today), fall back to the first open slot.
  const effectiveStart = slotOptions.some(o => o.value === start) ? start : slotOptions[0]?.value ?? start;
  const startHour = Number(effectiveStart);
  const endHour = startHour + 1;
  const dayLabel = days.find(d => d.value === day)?.label;
  const summary = `${dayLabel}, ${slotLabel(startHour)} – ${slotLabel(endHour)}`;

  useEffect(() => {
    if (!room || !day) {
      setSlotAvailability(null);
      return;
    }

    let cancelled = false;
    setCheckingAvailability(true);
    classroomService.getCalendar(day, room.buildingId).then(calendar => {
        if (!cancelled) setRoomCalendar(calendar);
        const current = calendar.rooms.find(candidate => candidate.id === room.id)?.slots.find(slot => slot.startMinute === startHour * 60);
        if (!cancelled) setSlotAvailability(current?.status === 'FREE');
      })
      .catch(() => {
        if (!cancelled) setSlotAvailability(null);
      })
      .finally(() => {
        if (!cancelled) setCheckingAvailability(false);
      });

    return () => {
      cancelled = true;
    };
  }, [day, effectiveStart, room]);

  const handleBook = async () => {
    if (!room) return;
    if (!purpose.trim()) {
      Alert.alert('Add a purpose', 'A short note like “Group study” helps others know why the room is taken.');
      return;
    }

    if (slotAvailability === false) {
      Alert.alert('Room is no longer available', 'Choose another time or go back and select a different room.');
      return;
    }

    setSubmitting(true);
    try {
      await classroomService.createSlotBooking({
        roomId: room.id,
        bookingDate: day,
        slotStartMinute: startHour * 60,
        purpose: purpose.trim(),
      });
      Alert.alert('Room booked', `${room.roomNumber} is yours ${summary.toLowerCase()}.`, [
        { text: 'Done', onPress: () => navigation.goBack() },
      ]);
    } catch (error) {
      Alert.alert('Could not book this room', getErrorMessage(error, 'That slot may have just been taken — try another time.'));
    } finally {
      setSubmitting(false);
    }
  };

  if (!room) {
    return (
      <Screen>
        <AppText variant="body" tone="ink3">
          No room selected.
        </AppText>
      </Screen>
    );
  }

  const selectedRoomCalendar = roomCalendar?.rooms.find(candidate => candidate.id === room.id);

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen bottomSpace={32}>
        <Card>
          <View style={styles.roomRow}>
            <View style={styles.grow}>
              <AppText variant="title">{room.roomNumber}</AppText>
              <AppText variant="callout" tone="ink3" style={styles.meta}>
                {room.building?.name} · {floorLabel(room.floor)} · {room.capacity} seats
              </AppText>
            </View>
            <StatusBadge label={room.isOccupied ? 'In use now' : 'Free now'} tone={room.isOccupied ? 'warn' : 'ok'} />
          </View>
        </Card>

        <SectionLabel>Day</SectionLabel>
        <Chips value={day} onChange={setDay} options={days} />

        <SectionLabel>Available slots</SectionLabel>
        <Card style={styles.calendarCard}>
          <View style={styles.calendarHeader}>
            <View style={styles.grow}>
              <AppText variant="bodyMedium">{dayLabel} · room calendar</AppText>
              <AppText variant="caption" tone="ink3">Tap a free one-hour slot to select it</AppText>
            </View>
            <View style={styles.legend}><View style={[styles.legendDot, styles.freeDot]} /><AppText variant="caption" tone="ink3">Free</AppText></View>
          </View>
          {checkingAvailability && !selectedRoomCalendar ? <AppText variant="caption" tone="ink3">Loading this room’s calendar…</AppText> : (
            <View style={styles.slotGrid}>
              {(selectedRoomCalendar?.slots ?? []).map(slot => {
                const selected = slot.startMinute === startHour * 60;
                const free = slot.status === 'FREE';
                return <Pressable
                  key={slot.startMinute}
                  disabled={!free}
                  onPress={() => setStart(String(slot.startMinute / 60))}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !free, selected }}
                  accessibilityLabel={`${slot.label}, ${free ? 'free' : slot.status.toLowerCase().replace('_', ' ')}`}
                  style={[styles.slot, free ? styles.freeSlot : styles.blockedSlot, selected && styles.selectedSlot]}
                >
                  <AppText variant="label" tone={free ? (selected ? 'onInk' : 'ok') : 'ink4'}>{slot.label}</AppText>
                  <AppText variant="caption" tone={free ? (selected ? 'onInk' : 'ok') : 'ink4'}>{free ? (selected ? 'Selected' : 'Free') : slot.status === 'CLASS_SCHEDULED' ? 'Class' : slot.status === 'PAST' ? 'Past' : 'Booked'}</AppText>
                </Pressable>;
              })}
            </View>
          )}
        </Card>

        <SectionLabel>Purpose</SectionLabel>
        <Field value={purpose} onChangeText={setPurpose} placeholder="e.g. Group study, project review" />

        {checkingAvailability ? (
          <AppText variant="caption" tone="ink3" style={styles.availability}>
            Checking this room’s availability…
          </AppText>
        ) : slotAvailability === true ? (
          <AppText variant="caption" tone="ok" style={styles.availability}>
            This room is available for your selected time.
          </AppText>
        ) : slotAvailability === false ? (
          <AppText variant="caption" tone="critical" style={styles.availability}>
            This room is already booked for your selected time.
          </AppText>
        ) : null}
      </Screen>

      <StickyFooter>
        <View style={styles.summary}>
          <AppText variant="caption" tone="ink3">
            Booking
          </AppText>
          <AppText variant="bodyMedium">{summary}</AppText>
        </View>
        <Button
          title="Book room"
          onPress={handleBook}
          isLoading={submitting || checkingAvailability}
          disabled={!day || slotAvailability !== true}
        />
      </StickyFooter>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.canvas },
  grow: { flex: 1 },
  roomRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  meta: { marginTop: 4 },
  calendarCard: { marginBottom: spacing.sm },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 7, height: 7, borderRadius: 4 },
  freeDot: { backgroundColor: colors.ok },
  slotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  slot: { width: '31%', minHeight: 58, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  freeSlot: { backgroundColor: colors.ok + '12', borderColor: colors.ok + '55' },
  blockedSlot: { backgroundColor: colors.sunken, borderColor: colors.line },
  selectedSlot: { backgroundColor: colors.ink, borderColor: colors.ink },
  summary: { marginBottom: spacing.md },
  availability: { marginTop: -spacing.sm, marginBottom: spacing.md },
});
