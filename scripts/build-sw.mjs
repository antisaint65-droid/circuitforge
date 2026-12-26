// Writes dist/sw.js after a build. It lists every built file, so the app works
// offline from its second start, and a changed build replaces the old one whole.
//
// The 3D renderer is the one exception. It is larger than the rest of the app
// put together, so it is kept from its first use instead of being downloaded
// by people who never open a board. Once kept, updates bring the new one along.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const entries = await readdir(dist, { recursive: true, withFileTypes: true });
const files = entries
  .filter((entry) => entry.isFile() && entry.name !== 'sw.js' && !entry.name.endsWith('.map'))
  .map((entry) => relative(dist, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .sort();

const hash = createHash('sha256');
for (const file of files) hash.update(file).update(await readFile(join(dist, file)));
const isLater = (file) => /(^|\/)View3D-[\w-]+\.js$/.test(file);
const cacheName = `circuitforge-${hash.digest('hex').slice(0, 16)}`;

await writeFile(
  join(dist, 'sw.js'),
  `const CACHE = ${JSON.stringify(cacheName)};
const FILES = ${JSON.stringify(['./', ...files.filter((file) => !isLater(file)).map((file) => `./${file}`)])};
const LATER = ${JSON.stringify(files.filter(isLater).map((file) => `./${file}`))};

// True when an earlier version of the app kept its 3D files here. Then this one must too, or 3D would stop working offline.
async function uses3d() {
  for (const name of await caches.keys()) {
    if (!name.startsWith('circuitforge-') || name === CACHE) continue;
    const kept = await (await caches.open(name)).keys();
    if (kept.some((request) => /\\/View3D-[\\w-]+\\.js$/.test(new URL(request.url).pathname))) return true;
  }
  return false;
}

// 'reload' asks the server, so a page the browser kept from the last version is never saved with this one.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const wanted = (await uses3d()) ? [...FILES, ...LATER] : FILES;
      const cache = await caches.open(CACHE);
      await cache.addAll(wanted.map((file) => new Request(file, { cache: 'reload' })));
    })(),
  );
});

// A new version waits until every tab of the old one has closed, or until the
// person asks for it. Every tab then reloads, so a page never mixes two builds.
self.addEventListener('message', (event) => {
  if (event.data === 'use-this-version') self.skipWaiting();
  // Sent when a board has been shown, so a page that this worker does not control yet can ask too.
  if (event.data === 'keep-3d') {
    event.waitUntil(
      caches.open(CACHE).then(async (cache) => {
        // A full phone, or no signal, is no reason to complain. It is asked again next time.
        for (const file of LATER) if (!(await cache.match(file))) await cache.add(file).catch(() => undefined);
      }),
    );
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n.startsWith('circuitforge-') && n !== CACHE).map((n) => caches.delete(n))),
    ),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const key = request.mode === 'navigate' ? './' : request;
      return (await cache.match(key)) ?? fetch(request);
    }),
  );
});
`,
);
console.log(`Service worker: ${files.length} files, ${files.filter(isLater).length} of them kept on first use, ${cacheName}`);
