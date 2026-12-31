import type { DeviceFacts } from '@/shared/benchmark/model';
import { type AppSettings, preference } from '@/shared/settings/model';
import { version } from '../../package.json';

export const APP_VERSION: string = version;

/** Only what any web page can see. Nothing here is sent anywhere. */
export function deviceFacts(settings: AppSettings): DeviceFacts {
  const { hardwareConcurrency, deviceMemory, userAgent, webdriver } = navigator as Navigator & { deviceMemory?: number };
  return {
    app: APP_VERSION,
    browser: userAgent,
    cores: hardwareConcurrency || null,
    memoryGb: deviceMemory ?? null,
    screen: `${window.innerWidth} × ${window.innerHeight} at ${window.devicePixelRatio}`,
    profile: preference(settings, 'profile'),
    rendering: preference(settings, 'rendering'),
    automated: webdriver === true,
  };
}

/** Null when another tab is already doing this. Where the browser has no locks, nothing is known, and it goes ahead. */
export async function onlyOneTab<T>(name: string, work: () => Promise<T>): Promise<T | null> {
  if (!navigator.locks) return work();
  return navigator.locks.request(name, { ifAvailable: true }, (lock) => (lock ? work() : null)) as Promise<T | null>;
}

/** True once it is gone. */
export function removeDatabase(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    // A tab that still has it open holds this up. It happens as soon as that tab lets go.
    const late = setTimeout(() => resolve(false), 5000);
    const end = (gone: boolean) => {
      clearTimeout(late);
      resolve(gone);
    };
    request.onsuccess = () => end(true);
    request.onerror = () => end(false);
  });
}
