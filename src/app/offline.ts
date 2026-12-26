import { create } from 'zustand';
import type { OfflineSupport } from '@/shared/services/offline';
import { preference } from '@/shared/settings/model';
import type { SettingsStore } from '@/shared/settings/store';

const CACHE_PREFIX = 'circuitforge-';

/** Follows the offline setting: keeps a copy of the app on the device, or removes it. Projects are never touched. */
export function createOfflineSupport(settings: SettingsStore): OfflineSupport {
  const supported = 'serviceWorker' in navigator && 'caches' in window && window.top === window.self;
  const store = create<ReturnType<OfflineSupport['getState']>>()(() => ({ status: supported ? 'off' : 'unsupported', updateReady: false }));
  if (!supported) return Object.assign(store, { checkForUpdate: async () => undefined, keep3d: () => undefined, useUpdate: () => undefined });

  const workers = navigator.serviceWorker;
  let registration: ServiceWorkerRegistration | null = null;

  // Any tab may accept the update, and then every tab must load it. Unsaved edits are kept as the page closes.
  // This watches the new version itself, because a page on its very first visit is not told about a change of worker.
  const loadOnceActive = (event: Event) => {
    if ((event.target as ServiceWorker).state === 'activated') window.location.reload();
  };

  const watch = (found: ServiceWorkerRegistration) => {
    registration = found;
    const look = () => {
      const { installing, waiting, active } = found;
      installing?.addEventListener('statechange', look, { once: true });
      if (active) for (const newer of [installing, waiting]) newer?.addEventListener('statechange', loadOnceActive);
      store.setState({
        status: active || waiting ? 'ready' : installing ? 'preparing' : 'failed',
        // A waiting worker beside an active one is a newer version of the app.
        updateReady: waiting !== null && active !== null,
      });
    };
    found.addEventListener('updatefound', look);
    look();
  };
  const turnOn = async () => {
    store.setState({ status: 'preparing' });
    try {
      watch(await workers.register('./sw.js'));
    } catch {
      store.setState({ status: 'failed' });
    }
  };
  const turnOff = async () => {
    for (const found of await workers.getRegistrations()) await found.unregister();
    for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX)) await caches.delete(name);
    registration = null;
    store.setState({ status: 'off', updateReady: false });
  };

  // One at a time, in order, so quick changes of mind end in the right state.
  let work = Promise.resolve();
  let wanted: string | null = null;
  const follow = () => {
    const next = preference(settings.getState().settings, 'offline');
    if (next === wanted) return;
    wanted = next;
    work = work.then(() => (next === 'keep' ? turnOn() : turnOff())).catch(() => store.setState({ status: 'failed' }));
  };
  follow();
  settings.subscribe(follow);

  return Object.assign(store, {
    checkForUpdate: async () => {
      await registration?.update();
    },
    keep3d: () => {
      // After any change of the setting has settled. With the copy turned off there is nobody to ask.
      void work.then(() => (registration?.active ?? registration?.waiting ?? registration?.installing)?.postMessage('keep-3d'));
    },
    useUpdate: () => {
      registration?.waiting?.postMessage('use-this-version');
    },
  });
}
