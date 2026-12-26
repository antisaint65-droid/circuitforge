// Checks a finished build before it is tested or deployed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const problems = [];
const need = (ok, message) => ok || problems.push(message);
const read = (file) => (existsSync(join(dist, file)) ? readFileSync(join(dist, file), 'utf8') : '');

for (const file of ['index.html', 'sw.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png']) {
  need(existsSync(join(dist, file)), `${file} is missing`);
}

// Pages serves the app from a sub-folder, so an address starting with "/" would break it.
const html = read('index.html');
const links = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
need(links.some((link) => link.endsWith('.js')), 'index.html loads no script');
need(links.some((link) => link.endsWith('.css')), 'index.html loads no stylesheet');
for (const link of links) {
  need(!/^(\/|https?:)/.test(link), `index.html uses an address that is not relative: ${link}`);
  need(existsSync(join(dist, link)), `index.html points at a missing file: ${link}`);
}
need(!html.includes('/src/main.tsx'), 'index.html still points at the source code');

const manifest = JSON.parse(read('manifest.webmanifest') || '{}');
need(manifest.start_url === './' && manifest.scope === './', 'manifest start_url and scope must be "./"');
for (const icon of manifest.icons ?? []) need(existsSync(join(dist, icon.src)), `manifest icon is missing: ${icon.src}`);

// Offline start needs every file in the worker's list.
const files = readdirSync(dist, { recursive: true })
  .map((file) => file.split(sep).join('/'))
  .filter((file) => statSync(join(dist, file)).isFile() && file !== 'sw.js' && !file.endsWith('.map'));
const cached = new Set(JSON.parse(/const FILES = (\[.*?\]);/.exec(read('sw.js'))?.[1] ?? '[]'));
const later = new Set(JSON.parse(/const LATER = (\[.*?\]);/.exec(read('sw.js'))?.[1] ?? '[]'));
// The 3D renderer, and nothing else, may wait for its first use.
const holds3d = files.filter((file) => file.endsWith('.js') && read(file).includes('WebGLRenderer'));
need(holds3d.length === 1 && /(^|\/)View3D-[\w-]+\.js$/.test(holds3d[0]), `the 3D renderer should be in one file of its own, but is in: ${holds3d.join(', ') || 'none'}`);
need(later.size === 1 && later.has(`./${holds3d[0]}`), 'sw.js should keep the 3D renderer on first use, and only that');
for (const file of files) need(cached.has(`./${file}`) !== later.has(`./${file}`), `sw.js does not cache ${file} exactly once`);
for (const file of holds3d) need(!html.includes(file), 'index.html loads the 3D renderer at the start');
need(files.some((file) => /import\.worker/.test(file)), 'the import worker was not built as its own file');
need(files.some((file) => /project\.worker/.test(file)), 'the KiCad worker was not built as its own file');
// Words that only the KiCad importer says.
for (const link of links.filter((l) => l.endsWith('.js'))) need(!read(link).includes('Without its pins the connections are not known'), 'index.html loads the KiCad code at the start');
need(!files.some((file) => /\.kicad_/.test(file)), 'KiCad test files ended up in the app');
need(files.some((file) => /validation\.worker/.test(file)), 'the checks worker was not built as its own file');

if (problems.length) {
  console.error(`The build is not fit to deploy:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
const kb = (pattern) => Math.round(files.filter((f) => pattern.test(f)).reduce((n, f) => n + statSync(join(dist, f)).size, 0) / 1024);
console.log(`Build verified: ${files.length} files, ${kb(/\.js$/) - kb(/View3D-/)} KB script at install, ${kb(/View3D-/)} KB for 3D on first use, ${kb(/\.css$/)} KB styles, all addresses relative.`);
