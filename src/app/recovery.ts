import { createRecoveryJournal, NO_JOURNAL, type RecoveryJournal } from '@/shared/project/recovery';
import { newId } from '@/shared/core/id';

const LOCK = 'circuitforge-session:';

/** localStorage, or undefined where the browser blocks it. */
export function instantStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Each tab holds a lock for as long as it lives, so another tab can tell work
 * that was abandoned from work that is merely unsaved next door.
 */
export function createBrowserJournal(): RecoveryJournal {
  const storage = instantStorage();
  if (!storage) return NO_JOURNAL;
  const session = newId();
  void navigator.locks?.request(LOCK + session, () => new Promise(() => undefined));
  return createRecoveryJournal(storage, session, async () => {
    const { held = [] } = (await navigator.locks?.query()) ?? {};
    return new Set(held.flatMap(({ name }) => (name?.startsWith(LOCK) ? [name.slice(LOCK.length)] : [])));
  });
}

/** Browsers warn of closing in different ways. Phones often only hide the page before ending it. */
export function onPageLeaving(action: () => void): void {
  window.addEventListener('pagehide', action);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) action();
  });
}
