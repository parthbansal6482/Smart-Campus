import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { medicalService } from './medical.service';

/**
 * The incident id is persisted because Expo can recreate the JS runtime while
 * a native location task is still running. Responders should keep receiving
 * movement updates until the incident is explicitly closed.
 */
export const EMERGENCY_LOCATION_TASK = 'smart-campus-emergency-location';
const ACTIVE_EMERGENCY_KEY = 'smart_campus_active_emergency_id';
const PENDING_LOCATION_QUEUE_KEY = 'smart_campus_pending_emergency_locations';
const PING_INTERVAL_MS = 5_000;
const MAX_PENDING_FIXES = 120;

type LocationTaskData = { locations?: Location.LocationObject[] };
type LocationFix = { latitude: number; longitude: number; accuracyM?: number; clientId: string };

const createClientId = () => `xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx`.replace(/[xy]/g, character => {
  const random = Math.floor(Math.random() * 16);
  const value = character === 'x' ? random : (random & 0x3) | 0x8;
  return value.toString(16);
});

const readQueue = async (): Promise<LocationFix[]> => {
  const raw = await AsyncStorage.getItem(PENDING_LOCATION_QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as LocationFix[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeQueue = (queue: LocationFix[]) => AsyncStorage.setItem(PENDING_LOCATION_QUEUE_KEY, JSON.stringify(queue));

let flushPromise: Promise<void> | null = null;

const flushQueuedFixes = async () => {
  if (flushPromise) return flushPromise;
  flushPromise = (async () => {
    const emergencyId = await AsyncStorage.getItem(ACTIVE_EMERGENCY_KEY);
    if (!emergencyId) return;
    let queue = await readQueue();
    while (queue.length > 0) {
      try {
        await medicalService.sendEmergencyLocation(emergencyId, queue[0]);
        queue = queue.slice(1);
        await writeQueue(queue);
      } catch {
        // Keep the first unsent fix so ordering is preserved across network retries.
        break;
      }
    }
  })().finally(() => {
    flushPromise = null;
  });
  return flushPromise;
};

const queueFix = async (emergencyId: string, location: Location.LocationObject) => {
  const queue = await readQueue();
  const fix: LocationFix = {
    latitude: location.coords.latitude,
    longitude: location.coords.longitude,
    accuracyM: location.coords.accuracy ?? undefined,
    clientId: createClientId(),
  };
  await writeQueue([...queue, fix].slice(-MAX_PENDING_FIXES));
  await flushQueuedFixes();
  return emergencyId;
};

if (!TaskManager.isTaskDefined(EMERGENCY_LOCATION_TASK)) {
  TaskManager.defineTask<LocationTaskData>(EMERGENCY_LOCATION_TASK, async ({ data, error }) => {
    if (error || !data?.locations?.length) return;

    const emergencyId = await AsyncStorage.getItem(ACTIVE_EMERGENCY_KEY);
    const location = data.locations[data.locations.length - 1];
    if (!emergencyId || !location) return;

    await queueFix(emergencyId, location).catch(() => undefined);
  });
}

let foregroundSubscription: Location.LocationSubscription | null = null;
let backgroundRunning = false;

const sendFix = (emergencyId: string, location: Location.LocationObject) => queueFix(emergencyId, location).catch(() => undefined);

const startForegroundFallback = async (emergencyId: string) => {
  foregroundSubscription = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: PING_INTERVAL_MS, distanceInterval: 5 },
    location => void sendFix(emergencyId, location)
  );
};

export const emergencyTracking = {
  isTracking: () => foregroundSubscription !== null || backgroundRunning,

  getPendingCount: async () => (await readQueue()).length,

  flush: flushQueuedFixes,

  start: async (emergencyId: string): Promise<boolean> => {
    if (emergencyTracking.isTracking()) return true;

    const foreground = await Location.requestForegroundPermissionsAsync();
    if (foreground.status !== 'granted') return false;

    await AsyncStorage.setItem(ACTIVE_EMERGENCY_KEY, emergencyId);
    await flushQueuedFixes();

    // Background permission is intentionally best-effort. If the user only
    // grants foreground access, the alert still receives live fixes while the
    // app is visible instead of failing completely.
    try {
      const background = await Location.requestBackgroundPermissionsAsync();
      if (background.status === 'granted') {
        await Location.startLocationUpdatesAsync(EMERGENCY_LOCATION_TASK, {
          accuracy: Location.Accuracy.High,
          timeInterval: PING_INTERVAL_MS,
          distanceInterval: 5,
          pausesUpdatesAutomatically: false,
          showsBackgroundLocationIndicator: true,
          foregroundService: {
            notificationTitle: 'Emergency location sharing is active',
            notificationBody: 'Campus responders can see your latest location.',
            notificationColor: '#B42318',
          },
        });
        backgroundRunning = true;
        return true;
      }
    } catch {
      // Fall through to foreground tracking when background updates are not
      // supported by the current build or permission state.
    }

    await startForegroundFallback(emergencyId);
    return true;
  },

  /** Reattaches tracking after app restart or a recreated JS runtime. */
  resume: async (knownEmergencyId?: string): Promise<boolean> => {
    const emergencyId = knownEmergencyId ?? (await AsyncStorage.getItem(ACTIVE_EMERGENCY_KEY));
    if (knownEmergencyId) await AsyncStorage.setItem(ACTIVE_EMERGENCY_KEY, knownEmergencyId);
    if (!emergencyId) return false;
    try {
      if (await Location.hasStartedLocationUpdatesAsync(EMERGENCY_LOCATION_TASK)) {
        backgroundRunning = true;
        return true;
      }
    } catch {
      // The native task API may be unavailable in a simulator or Expo Go.
    }
    return emergencyTracking.start(emergencyId);
  },

  stop: async () => {
    foregroundSubscription?.remove();
    foregroundSubscription = null;
    let nativeTaskRunning = false;
    try {
      nativeTaskRunning = await Location.hasStartedLocationUpdatesAsync(EMERGENCY_LOCATION_TASK);
    } catch {
      // Nothing to stop when the native location module is unavailable.
    }
    if (backgroundRunning || nativeTaskRunning) {
      await Location.stopLocationUpdatesAsync(EMERGENCY_LOCATION_TASK).catch(() => undefined);
    }
    backgroundRunning = false;
    await AsyncStorage.removeItem(ACTIVE_EMERGENCY_KEY);
    await AsyncStorage.removeItem(PENDING_LOCATION_QUEUE_KEY);
  },
};
