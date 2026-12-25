/** Differences between places the app runs. Capacitor file and share plugins will go here too. */

interface ClaudeHost {
  use(name: 'downloads'): Promise<{ save(file: { filename: string; data: string }): Promise<unknown> } | null>;
}

export async function saveFile(name: string, text: string): Promise<boolean> {
  // The hosted preview runs in a frame that blocks ordinary downloads.
  const host = (window as { claude?: ClaudeHost }).claude;
  if (host) {
    const downloads = await host.use('downloads');
    if (!downloads) return false;
    await downloads.save({ filename: name, data: text });
    return true;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

/** Offline support is an extra: any failure leaves a normal online app. */
export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || window.top !== window.self) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
