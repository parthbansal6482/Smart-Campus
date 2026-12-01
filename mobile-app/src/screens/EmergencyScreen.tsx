import React, { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, View } from 'react-native';
import * as Location from 'expo-location';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Check, MapPin, Phone, X } from 'lucide-react-native';
import { AppText } from '../components/AppText';
import { Button } from '../components/Button';
import { Chips } from '../components/Chips';
import { colors, fonts, radius, spacing } from '../theme';
import { formatTime } from '../lib/format';
import { medicalService } from '../services/medical.service';
import { realtimeEvents, REALTIME_EVENTS } from '../services/realtimeEvents';
import { EmergencyStatus } from '../types';
import { emergencyTracking } from '../services/emergencyTracking';
import { useCampusStore } from '../store/campusStore';

type Phase = 'ready' | 'countdown' | 'sending' | 'sent';
type Tag = 'NONE' | 'INJURY' | 'FAINTED' | 'ALLERGIC_REACTION' | 'OTHER';

const COUNTDOWN_SECONDS = 3;

const TAGS: { value: Tag; label: string }[] = [
  { value: 'INJURY', label: 'Injury' },
  { value: 'FAINTED', label: 'Fainted' },
  { value: 'ALLERGIC_REACTION', label: 'Allergic reaction' },
  { value: 'OTHER', label: 'Something else' },
];

export const EmergencyScreen: React.FC = () => {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('ready');
  const [secondsLeft, setSecondsLeft] = useState(COUNTDOWN_SECONDS);
  const [tag, setTag] = useState<Tag>('NONE');
  const [sentAt, setSentAt] = useState<Date | null>(null);
  const [emergencyId, setEmergencyId] = useState<string | null>(null);
  const [locationLabel, setLocationLabel] = useState('Current device location');
  const [status, setStatus] = useState<EmergencyStatus>('REPORTED');
  const [pendingLocationCount, setPendingLocationCount] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
  }, []);

  useEffect(() => {
    if (phase !== 'sent' || !emergencyId) return;
    const refreshQueue = () => {
      void emergencyTracking.flush().finally(async () => setPendingLocationCount(await emergencyTracking.getPendingCount()));
    };
    refreshQueue();
    const interval = setInterval(refreshQueue, 10_000);
    return () => clearInterval(interval);
  }, [emergencyId, phase]);

  // Responders moving the incident along (or closing it) shows up here as it happens.
  useEffect(() => {
    if (!emergencyId) return;
    const refresh = () =>
      medicalService
        .getMyEmergencies()
        .then(list => {
          const mine = list.find(e => e.id === emergencyId);
          if (!mine) return;
          setStatus(mine.status);
          if (mine.status === 'HANDLED' || mine.status === 'CANCELLED') void emergencyTracking.stop();
        })
        .catch(() => undefined);
    refresh();
    return realtimeEvents.on(REALTIME_EVENTS.medicalChanged, refresh);
  }, [emergencyId]);

  const sendAlert = async () => {
    setPhase('sending');
    try {
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const emergency = await medicalService.triggerEmergency({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        tag: tag === 'NONE' ? undefined : tag,
      });

      setEmergencyId(emergency.id);
      setLocationLabel(emergency.building?.name || 'Location shared from device');
      setSentAt(new Date());
      setPhase('sent');
      const trackingStarted = await emergencyTracking.start(emergency.id);
      if (!trackingStarted) {
        Alert.alert('Alert sent without live tracking', 'Keep location access enabled and call campus security if responders need an immediate update.');
      }
    } catch {
      setPhase('ready');
      Alert.alert('Couldn’t send alert', 'Please try again or call campus security directly.');
    }
  };

  const startCountdown = async () => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Location access is needed', 'Allow location access so responders can find you, or call campus security directly.');
      return;
    }

    setPhase('countdown');
    setSecondsLeft(COUNTDOWN_SECONDS);
    timer.current = setInterval(() => {
      setSecondsLeft(s => {
        if (s <= 1) {
          if (timer.current) clearInterval(timer.current);
          void sendAlert();
          return 0;
        }
        return s - 1;
      });
    }, 1000);
  };

  const cancelCountdown = () => {
    if (timer.current) clearInterval(timer.current);
    setPhase('ready');
  };

  // 0 = waiting, 1 = assigned, 2 = on the way, 3 = arrived or later.
  const progress = { REPORTED: 0, ASSIGNED: 1, ON_THE_WAY: 2, ARRIVED: 3, HANDLED: 3, CANCELLED: 0 }[status];
  const headline =
    status === 'HANDLED' ? 'Handled' : status === 'CANCELLED' ? 'Alert cancelled' : status === 'ARRIVED' ? 'Help has arrived' : status === 'ON_THE_WAY' ? 'Help is on the way' : 'Help is being sent';

  const callSecurity = () => Linking.openURL(`tel:${useCampusStore.getState().settings.securityPhone.replace(/\s/g, '')}`);

  const cancelAlert = () =>
    Alert.alert('Cancel the alert?', 'Only cancel if you no longer need help.', [
      { text: 'Keep alert', style: 'cancel' },
      {
        text: 'I’m safe, cancel',
        style: 'destructive',
        onPress: async () => {
          if (emergencyId) {
            await medicalService.cancelEmergency(emergencyId).catch(() => undefined);
          }
          await emergencyTracking.stop();
          navigation.goBack();
        },
      },
    ]);

  return (
    <View style={[styles.container, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.topBar}>
        <AppText variant="label" tone="critical">
          Emergency
        </AppText>
        {phase !== 'sent' && (
          <Pressable
            onPress={() => (phase === 'countdown' ? cancelCountdown() : navigation.goBack())}
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={12}
            style={styles.close}
          >
            <X size={20} color={colors.ink2} />
          </Pressable>
        )}
      </View>

      {phase !== 'sent' ? (
        <>
          <View>
            <AppText variant="display">
              {phase === 'countdown' ? 'Sending alert…' : phase === 'sending' ? 'Contacting the medical team…' : 'Get medical help'}
            </AppText>
            <AppText variant="callout" tone="ink3" style={styles.lede}>
              {phase === 'countdown'
                ? 'Your alert goes out when the countdown ends.'
                : phase === 'sending'
                  ? 'We’re sharing your location with campus responders.'
                : 'We’ll send your location to the campus ambulance and medical team.'}
            </AppText>
          </View>

          <View style={styles.location}>
            <MapPin size={18} color={colors.critical} />
            <View style={styles.flex}>
              <AppText variant="bodyMedium">{locationLabel}</AppText>
              <AppText variant="caption" tone="ink3">
                {locationLabel === 'Current device location' ? 'GPS will be shared with responders' : 'Resolved from your emergency location'}
              </AppText>
            </View>
          </View>

          <View style={styles.center}>
            {phase === 'ready' ? (
              <Pressable
                onPress={startCountdown}
                accessibilityRole="button"
                accessibilityLabel="Send emergency alert"
                style={({ pressed }) => [styles.sos, pressed && { backgroundColor: colors.criticalPressed }]}
              >
                <AppText style={styles.sosText}>SOS</AppText>
                <AppText variant="caption" style={styles.sosCaption}>
                  Tap to send
                </AppText>
              </Pressable>
            ) : (
              <View style={[styles.sos, styles.sosCounting]}>
                <AppText style={[styles.sosText, { color: colors.critical }]}>{phase === 'sending' ? '…' : secondsLeft}</AppText>
              </View>
            )}
          </View>

          {phase === 'countdown' ? (
            <Button title="Cancel" variant="secondary" onPress={cancelCountdown} />
          ) : phase === 'sending' ? null : (
            <View>
              <AppText variant="label" tone="ink3" style={styles.tagLabel}>
                What’s happening? (optional)
              </AppText>
              <Chips value={tag} onChange={setTag} options={TAGS} />
            </View>
          )}
        </>
      ) : (
        <>
          <View>
            <View style={styles.sentIcon}>
              <Check size={24} color={colors.ok} />
            </View>
            <AppText variant="display">{headline}</AppText>
            <AppText variant="callout" tone="ink3" style={styles.lede}>
              {status === 'HANDLED' || status === 'CANCELLED'
                ? 'This alert is closed. You can leave this screen.'
                : 'Stay where you are if it’s safe. Keep your phone nearby — a responder may call you.'}
            </AppText>
            {pendingLocationCount > 0 && status !== 'HANDLED' && status !== 'CANCELLED' && (
              <AppText variant="caption" tone="warn" style={styles.queueNotice}>
                Connection interrupted. {pendingLocationCount} location {pendingLocationCount === 1 ? 'update is' : 'updates are'} queued and will retry automatically.
              </AppText>
            )}
          </View>

          <View style={styles.timeline}>
            <TimelineStep done title="Alert sent" detail={`${locationLabel} · ${sentAt ? formatTime(sentAt) : ''}`} />
            <TimelineStep
              done={progress >= 1}
              current={progress === 0}
              title={progress >= 1 ? 'Responder assigned' : 'Waiting for a responder'}
              detail={progress === 0 ? 'The medical team has been notified' : undefined}
            />
            <TimelineStep done={progress >= 2} current={progress === 1} title="Ambulance on the way" />
            <TimelineStep done={progress >= 3} current={progress === 2} title="Arrived" last />
          </View>

          <View style={styles.actions}>
            <Button
              title={`Call campus security`}
              variant="secondary"
              icon={<Phone size={16} color={colors.ink} />}
              onPress={callSecurity}
            />
            <Button title="I’m safe — cancel alert" variant="ghost" onPress={cancelAlert} />
          </View>
        </>
      )}
    </View>
  );
};

const TimelineStep: React.FC<{ title: string; detail?: string; done?: boolean; current?: boolean; last?: boolean }> = ({
  title,
  detail,
  done,
  current,
  last,
}) => (
  <View style={styles.step}>
    <View style={styles.stepRail}>
      <View style={[styles.stepDot, done && styles.stepDotDone, current && styles.stepDotCurrent]}>
        {done && <Check size={11} color={colors.onInk} strokeWidth={3} />}
      </View>
      {!last && <View style={[styles.stepLine, done && { backgroundColor: colors.ink }]} />}
    </View>
    <View style={styles.stepBody}>
      <AppText variant={current || done ? 'bodyMedium' : 'body'} tone={current || done ? 'ink' : 'ink4'}>
        {title}
      </AppText>
      {detail && (
        <AppText variant="caption" tone="ink3">
          {detail}
        </AppText>
      )}
    </View>
  </View>
);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas, paddingHorizontal: spacing.xxl, justifyContent: 'space-between' },
  flex: { flex: 1 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 },
  close: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.sunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lede: { marginTop: spacing.sm },
  queueNotice: { marginTop: spacing.sm },
  location: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  center: { alignItems: 'center' },
  sos: {
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: colors.critical,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 10,
    borderColor: colors.criticalSoft,
  },
  sosCounting: { backgroundColor: colors.surface, borderColor: colors.criticalLine },
  sosText: { fontFamily: fonts.serif, fontSize: 64, lineHeight: 70, color: colors.onInk },
  sosCaption: { color: 'rgba(255,255,255,0.8)', marginTop: -4 },
  tagLabel: { marginBottom: spacing.sm },
  sentIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.okSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  timeline: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.lg,
  },
  step: { flexDirection: 'row', gap: spacing.md },
  stepRail: { alignItems: 'center', width: 18 },
  stepDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDotDone: { backgroundColor: colors.ink, borderColor: colors.ink },
  stepDotCurrent: { borderColor: colors.ink, borderWidth: 5 },
  stepLine: { width: 1.5, flex: 1, backgroundColor: colors.line, marginVertical: 2, minHeight: 18 },
  stepBody: { flex: 1, paddingBottom: spacing.lg },
  actions: { gap: spacing.sm },
});
