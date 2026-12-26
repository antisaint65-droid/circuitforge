/** Differences between places the app runs. Capacitor file and share plugins will go here too. */

interface ClaudeHost {
  use(name: 'downloads'): Promise<{ save(file: { filename: string; data: string | Blob }): Promise<unknown> } | null>;
}

export async function saveFile(name: string, data: string | Uint8Array): Promise<boolean> {
  const type = typeof data === 'string' ? 'application/json' : name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream';
  const blob = new Blob([data as string | Uint8Array<ArrayBuffer>], { type });
  // The hosted preview runs in a frame that blocks ordinary downloads.
  const host = (window as { claude?: ClaudeHost }).claude;
  if (host) {
    const downloads = await host.use('downloads');
    if (!downloads) return false;
    await downloads.save({ filename: name, data: typeof data === 'string' ? data : blob });
    return true;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
