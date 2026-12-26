// Writes dist/sw.js after a build. It lists every built file, so the app works
// offline from its second start, and a changed build replaces the old one whole.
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
const cacheName = `circuitforge-${hash.digest('hex').slice(0, 16)}`;

await writeFile(
  join(dist, 'sw.js'),
  `const CACHE = ${JSON.stringify(cacheName)};
const FILES = ${JSON.stringify(['./', ...files.map((file) => `./${file}`)])};

// 'reload' asks the server, so a page the browser kept from the last version is never saved with this one.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))));
});

// A new version waits until every tab of the old one has closed, or until the
// person asks for it. Every tab then reloads, so a page never mixes two builds.
self.addEventListener('message', (event) => {
  if (event.data === 'use-this-version') self.skipWaiting();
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
console.log(`Service worker: ${files.length} files, ${cacheName}`);
