import type { DeviceConditionSource } from './manager';

/** Not in TypeScript's DOM types: only Chromium browsers offer these. */
interface BatteryManager extends EventTarget {
  level: number;
  charging: boolean;
}
type ChromiumNavigator = Navigator & { deviceMemory?: number; getBattery?: () => Promise<BatteryManager> };

/** Browsers do not report temperature, so `thermal` stays `unknown` here. */
export function createBrowserConditions(): DeviceConditionSource {
  const device = navigator as ChromiumNavigator;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  let battery: BatteryManager | null = null;

  document.addEventListener('visibilitychange', notify);
  device
    .getBattery?.()
    .then((found) => {
      battery = found;
      found.addEventListener('levelchange', notify);
      found.addEventListener('chargingchange', notify);
      notify();
    })
    .catch(() => undefined);

  return {
    read: () => ({
      cores: device.hardwareConcurrency || 1,
      memoryGb: device.deviceMemory ?? null,
      pageHidden: document.hidden,
      battery: battery && { level: battery.level, charging: battery.charging },
      thermal: 'unknown',
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
