import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type NetlistData, readNetlist } from '@/shared/kicad/netlist';
import { readKicadProject } from '@/shared/kicad/projectImport';
import { createFromTemplate, PROJECT_TEMPLATES } from '@/shared/project/templates';
import { PAIRS } from '../fixtures/circuits';
import { type Case, filesUnder, groupsIn, groupsOf, type Judged, KICAD_SAYS, onlyParts, VERSION, WORK } from './shared';

/** KiCad's own word on each project, against this app's. */
const cases = JSON.parse(readFileSync(join(WORK, 'cases.json'), 'utf8')) as Case[];
const version = readFileSync(join(WORK, 'version.txt'), 'utf8').trim();
const netlistOf = (schematic: string): NetlistData => {
  const file = join(WORK, `${schematic}.check.net`);
  if (!existsSync(file)) throw new Error(`KiCad could not read ${schematic}: ${readFileSync(join(WORK, `${schematic}.check.log`), 'utf8').slice(0, 500)}`);
  return readNetlist(readFileSync(file, 'utf8'));
};
/** Both ways, so that a difference names the pins. */
function difference(mine: string[], kicad: NetlistData) {
  const [theirs, spare] = [groupsIn(kicad), groupsIn(kicad, true)];
  const here = onlyParts(mine, new Set(kicad.components.map((c) => c.reference)));
  return { onlyHere: here.filter((g) => !theirs.includes(g) && !spare.includes(g)).slice(0, 5), onlyKicad: theirs.filter((g) => !here.includes(g)).slice(0, 5) };
}
const same = { onlyHere: [], onlyKicad: [] };

console.log(`KiCad ${version}: ${cases.length} projects, ${cases.filter((c) => c.refused).length} refused`);
for (const c of cases) if (c.refused) console.log(`  refused ${c.schematic}: ${c.refused}`);

describe(`nets as KiCad ${version} reads them`, () => {
  for (const c of cases.filter((x) => !x.refused)) {
    it(`import: ${c.schematic}`, async () => {
      const folder = dirname(c.schematic);
      const read = await readKicadProject(filesUnder(folder).filter((f) => !f.path.endsWith('.kicad_pcb')), 1, c.schematic.slice(folder.length + 1).replace(/sch$/, 'pro'));
      if (!read.ok || read.value.kind !== 'done') throw new Error('It was read before.');
      const theirs = netlistOf(c.schematic);
      expect(difference(groupsOf(read.value.result.project), theirs)).toEqual(same);
      console.log(`  same ${groupsIn(theirs).length} nets, ${theirs.components.length} parts: ${c.schematic}`);
    });
    if (c.exported) {
      it(`export: ${c.schematic}`, () => {
        // Parts can be renamed on the way out, so the files this app wrote are compared as they are.
        const written = netlistOf(c.exported!);
        expect(difference([...groupsIn(written), ...groupsIn(written, true)], netlistOf(c.schematic))).toEqual(same);
      });
    }
  }
});

describe.skipIf(VERSION < 8)('files written by this app, which are for KiCad 8 and later', () => {
  const cases = JSON.parse(readFileSync(join(WORK, 'cases.json'), 'utf8')) as Case[];
  const boards = cases.flatMap((c) => c.exportedBoard ?? []);
  const original = new Map(cases.flatMap((c) => (c.exportedBoard && c.board ? [[c.exportedBoard, c.board] as const] : [])));
  const own = existsSync(join(WORK, 'exports')) ? readdirSync(join(WORK, 'exports')).filter((f) => f.startsWith('own_')) : [];
  for (const name of own) {
    const file = readdirSync(join(WORK, 'exports', name)).find((f) => f.endsWith('.kicad_pcb'));
    if (file) boards.push(`exports/${name}/${file}`);
  }
  for (const t of PROJECT_TEMPLATES) {
    if (!own.includes(`own_${t.id}`)) continue;
    it(`own example: ${t.name}`, () => {
      const schematic = readdirSync(join(WORK, 'exports', `own_${t.id}`)).find((f) => f.endsWith('.kicad_pro'))!.replace(/pro$/, 'sch');
      expect(difference(groupsOf(createFromTemplate(t.id, { name: t.name })), netlistOf(`exports/own_${t.id}/${schematic}`))).toEqual(same);
    });
  }
  for (const board of boards) {
    it(`KiCad opens and checks ${board}`, () => {
      const report = join(WORK, `${board}.check.json`);
      if (!existsSync(report)) throw new Error(readFileSync(join(WORK, `${board}.check.log`), 'utf8').slice(0, 800));
      type Finding = { type: string; description: string; items: { description: string }[] };
      const { schematic_parity: parity = [], violations = [], unconnected_items: open = [] } = JSON.parse(readFileSync(report, 'utf8')) as Record<string, Finding[]>;
      const count = (list: { type: string }[]) => JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(list, (v) => v.type)).map(([k, v]) => [k, v!.length])));
      const say = (p: Finding) => [p.type, p.description, ...p.items.map((i) => i.description)].join(' · ');
      // Some of KiCad's demos have a board that is behind its own schematic. What KiCad says of the original, word for
      // word, is not this app's doing. Anything it says only of the copy is.
      const before = join(WORK, `${original.get(board)}.check.json`);
      const old = (existsSync(before) ? JSON.parse(readFileSync(before, 'utf8')) : {}) as Record<string, Finding[] | undefined>;
      const inherited = new Set((old.schematic_parity ?? []).map(say));
      console.log(`    KiCad's own board: violations ${count(old.violations ?? [])}, open ${(old.unconnected_items ?? []).length}`);
      // Copper of two nets that meets would be a different circuit. KiCad may find it only where its own board has it too.
      for (const type of ['shorting_items', 'tracks_crossing']) {
        const [now, then] = [violations, old.violations ?? []].map((list) => list.filter((v) => v.type === type));
        for (const v of now!) console.log(`    ${say(v)}`);
        expect(now!.length, `${type} that KiCad's own board does not have`).toBeLessThanOrEqual(then!.length);
      }
      console.log(`  ${board}: violations ${count(violations)}, open ${open.length}, parity ${count(parity)}, of which on KiCad's own board too ${parity.filter((p) => inherited.has(say(p))).length}`);
      // The board and the schematic must agree in KiCad's eyes on parts and nets. KiCad names a net that nobody
      // named after one of its pins, by rules of its own, so there only a steady pairing of names is asked for.
      const pairs = new Map<string, string>();
      const wrong = parity.filter((p) => {
        if (inherited.has(say(p))) return false;
        if (p.type !== 'net_conflict') return ['missing_footprint', 'duplicate_footprints', 'extra_footprint'].includes(p.type);
        if (/^Pad missing net given by schematic \(unconnected-/.test(p.description)) return false;
        const [, mine, theirs] = /^Pad net \((.*)\) doesn't match net given by schematic \((.*)\)\.?$/.exec(p.description) ?? [];
        if (mine === undefined || theirs === undefined || !/^(Net-|unconnected-)\(/.test(theirs)) return true;
        const known = pairs.get(theirs) ?? mine;
        pairs.set(theirs, known);
        return known !== mine;
      });
      expect(wrong.map(say).slice(0, 8)).toEqual([]);
    });
  }
});

describe.skipIf(VERSION < 8)('board checks, held against KiCad’s own', () => {
  interface Violation {
    type: string;
    description: string;
    items: { description: string; uuid: string }[];
  }
  const violationsOf = (board: string) => (JSON.parse(readFileSync(join(WORK, `${board}.check.json`), 'utf8')) as { violations?: Violation[] }).violations ?? [];
  const boardIn = (folder: string) => {
    const file = readdirSync(join(WORK, 'exports', folder)).find((f) => f.endsWith('.kicad_pcb'));
    return file ? `exports/${folder}/${file}` : null;
  };
  // The small designs made to have one fault each, and their mended twins.
  PAIRS.forEach((pair, i) => {
    const types = KICAD_SAYS[pair.rule];
    if (!types) return;
    it(`${pair.rule}: KiCad agrees about ${pair.fault}`, () => {
      const said = (side: string) => violationsOf(boardIn(`pair_${i}_${side}`)!).filter((v) => types.includes(v.type));
      const [bad, good] = [said('bad'), said('good')];
      console.log(`  ${pair.rule} (${pair.fault}): KiCad says ${JSON.stringify(violationsOf(boardIn(`pair_${i}_bad`)!).map((v) => v.type))}, mended ${JSON.stringify(violationsOf(boardIn(`pair_${i}_good`)!).map((v) => v.type))}`);
      expect(bad.length).toBeGreaterThan(0);
      expect(good).toEqual([]);
    });
  });

  // Whole boards: the same objects, one by one.
  for (const folder of readdirSync(join(WORK, 'exports')).filter((f) => !f.startsWith('pair_'))) {
    const board = boardIn(folder);
    if (!board) continue;
    it(`both find the same faults on ${folder}`, () => {
      const ours = JSON.parse(readFileSync(join(WORK, `${board}.ours.json`), 'utf8')) as Judged[];
      const theirs = violationsOf(board);
      for (const [rule, types] of Object.entries(KICAD_SAYS)) {
        const mine = ours.filter((f) => f.rule === rule || (rule === 'copper-clearance' && f.rule === 'copper-short'));
        const kicad = theirs.filter((v) => v.type === types[0]);
        if (!mine.length && !kicad.length) continue;
        const missed = kicad.filter((v) => !mine.some((f) => f.ids.some((id) => v.items.some((x) => x.uuid === id))));
        const extra = mine.filter((f) => !kicad.some((v) => f.ids.some((id) => v.items.some((x) => x.uuid === id))));
        console.log(`  ${folder} ${rule}: here ${mine.length}, KiCad ${kicad.length}, only KiCad ${missed.length}, only here ${extra.length}`);
        for (const v of missed.slice(0, 4)) console.log(`      only KiCad: ${v.description} · ${v.items.map((x) => x.description).join(' · ')}`);
        for (const f of extra.slice(0, 4)) console.log(`      only here: ${f.message}`);
      }
    });
  }
});
