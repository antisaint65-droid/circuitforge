import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The module boundaries from docs/ARCHITECTURE.md, enforced on every test run. */
const SRC = resolve('src');
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts') && !file.endsWith('.test.ts'));

function importsOf(file: string): string[] {
  const code = readFileSync(join(SRC, file), 'utf8');
  return [...code.matchAll(/(?:from|import\(|import|new URL\()\s*'([^']+)'/g)].map(([, target]) => {
    if (target!.startsWith('@/')) return target!.slice(2);
    if (target!.startsWith('.')) return relative(SRC, resolve(SRC, dirname(file), target!)).replaceAll('\\', '/');
    return `npm:${target}`;
  });
}
const edges = files.flatMap((from) => importsOf(from).map((to) => ({ from, to })));
const violations = (test: (from: string, to: string) => boolean) =>
  edges.filter(({ from, to }) => test(from, to)).map(({ from, to }) => `${from} -> ${to}`);

describe('module boundaries', () => {
  it('finds real imports to check', () => {
    expect(edges.length).toBeGreaterThan(100);
  });

  it('shared code never depends on the app, the Hub or a studio', () => {
    expect(violations((from, to) => from.startsWith('shared/') && /^(app|hub|studios)\//.test(to))).toEqual([]);
  });

  it('a studio imports only shared code and its own files', () => {
    const own = (from: string) => from.split('/').slice(0, 2).join('/');
    expect(
      violations(
        (from, to) =>
          from.startsWith('studios/') && !to.startsWith('npm:') && !to.startsWith('shared/') && !to.startsWith(`${own(from)}/`),
      ),
    ).toEqual([]);
  });

  it('only app/studios.ts imports studios, and only through their index', () => {
    expect(
      violations(
        (from, to) =>
          to.startsWith('studios/') && !from.startsWith('studios/') && !(from === 'app/studios.ts' && /^studios\/\w+$/.test(to)),
      ),
    ).toEqual([]);
  });

  it('the Hub does not depend on the app shell', () => {
    expect(violations((from, to) => from.startsWith('hub/') && to.startsWith('app/'))).toEqual([]);
  });

  it('validation cannot see education or settings', () => {
    expect(
      violations((from, to) => from.startsWith('shared/validation/') && /^shared\/(education|settings)\//.test(to)),
    ).toEqual([]);
  });

  it('there is one checker, and nobody else decides what is a fault', () => {
    // The library checks parts with the same engine and its own rules. Everything else asks the shared service.
    const engines = files.filter((file) => /\brunRules\(/.test(readFileSync(join(SRC, file), 'utf8'))).sort();
    expect(engines).toEqual(['shared/library/rules.ts', 'shared/validation/engine.ts']);
    const ui = violations((from, to) => /^(studios|hub|app)\//.test(from) && /^shared\/validation\/(boardRules|circuitRules|ratingRules|facts|locate)/.test(to));
    expect(ui).toEqual([]);
  });

  it('domain code is free of React and the DOM-facing UI', () => {
    const domain = /^shared\/(core|components|connectivity|schematic|pcb|simulation|firmware|mechanical|project|persistence|validation|kicad|education|workers|settings|resources|engineering|records|shapes|manufacturing|library)\//;
    expect(violations((from, to) => domain.test(from) && (/^npm:react/.test(to) || to.startsWith('shared/ui/')))).toEqual([]);
  });

  it('only the composition root and its worker factory start workers', () => {
    const starters = files.filter((file) => /new Worker\(/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(starters).toEqual(['app/services.ts']);
  });

  it('nothing runs text as code or writes raw HTML', () => {
    const unsafe = files.filter((file) => /\beval\(|new Function\(|dangerouslySetInnerHTML|\.innerHTML|document\.write|insertAdjacentHTML/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(unsafe).toEqual([]);
  });

  it('only the Component Library may edit the library', () => {
    const editors = files.filter((file) => /editsLibrary: true/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(editors).toEqual(['studios/library/index.ts']);
    const users = files.filter((file) => file.startsWith('studios/') && /libraryEditor|useServices\(\)\.library/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(users.filter((file) => !file.startsWith('studios/library/'))).toEqual([]);
  });

  it('no text claims that a design is safe or certified', () => {
    const claims = files.flatMap((file) =>
      [...readFileSync(join(SRC, file), 'utf8').matchAll(/(design|project|board|circuit) is (electrically )?safe|safety certified|certified safe/gi)]
        .filter((match) => !/does not show that a $/.test(match.input.slice(0, match.index)))
        .map((match) => `${file}: ${match[0]}`),
    );
    expect(claims).toEqual([]);
  });

  it('the code for KiCad projects is only reached through its worker, or on demand', () => {
    const heavy = /shared\/kicad\/(projectImport|projectExport|schematicImport|boardImport|netlist)'/;
    const early = files
      .filter((file) => !file.startsWith('shared/kicad/'))
      .filter((file) => readFileSync(join(SRC, file), 'utf8').split('\n').some((line) => heavy.test(line) && /^(import|export) (?!type )/.test(line)));
    expect(early).toEqual([]);
    // It says what it reads and writes, so nothing here needs the browser or a database.
    const reaches = files.filter((file) => file.startsWith('shared/kicad/') && /\b(fetch|XMLHttpRequest|indexedDB|localStorage|importScripts)\b/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(reaches).toEqual([]);
  });

  it('only the shared store keeps projects', () => {
    const stores = files.filter((file) => /createProjectStore\(|indexedDB\.open/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(stores.sort()).toEqual(['app/services.ts', 'shared/persistence/indexedDbDriver.ts', 'shared/project/store.ts']);
  });

  it('3D libraries stay inside the 3D Studio', () => {
    expect(
      violations((from, to) => /^npm:(three|@react-three)/.test(to) && !from.startsWith('studios/board3d/')),
    ).toEqual([]);
  });
});
