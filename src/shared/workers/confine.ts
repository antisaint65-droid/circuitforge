/** What a calculation has no use for: ways to reach the network, stored projects, other pages or more workers. */
const REACHES_OUT = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'RTCPeerConnection', 'importScripts',
  'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'FileReaderSync', 'Notification', 'cookieStore',
] as const;
const FROM_NAVIGATOR = ['storage', 'serviceWorker', 'locks', 'usb', 'serial', 'hid', 'gpu', 'sendBeacon'] as const;

/**
 * Takes these away from the worker that calls it, for good. Call it once an
 * engine has loaded and before it is given anything.
 *
 * This is a second line of defence and NOT a sandbox. Script can still load
 * more script with `import()`, which no page can switch off for its workers
 * without a header that GitHub Pages does not let us set. So an engine must
 * also be code that we have read and built, never code that a person imports.
 * See docs/SIMULATION.md.
 */
export function confine(scope: object = globalThis): string[] {
  const left: string[] = [];
  const takeAway = (owner: object | undefined, names: readonly string[]) => {
    for (const name of names) {
      // The same thing can be there twice: on the worker itself and on what it is made from.
      for (let at: object | null | undefined = owner; at; at = Object.getPrototypeOf(at) as object | null) {
        if (!Object.hasOwn(at, name)) continue;
        try {
          Object.defineProperty(at, name, { value: undefined, writable: false, configurable: false });
        } catch {
          // Counted below.
        }
      }
      if (owner && (owner as Record<string, unknown>)[name] !== undefined) left.push(name);
    }
  };
  takeAway(scope, REACHES_OUT);
  takeAway((scope as { navigator?: object }).navigator, FROM_NAVIGATOR);
  return left;
}
