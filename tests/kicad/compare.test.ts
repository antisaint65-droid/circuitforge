import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type NetlistData, readNetlist } from '@/shared/kicad/netlist';
import { readKicadProject } from '@/shared/kicad/projectImport';
import { createFromTemplate, PROJECT_TEMPLATES } from '@/shared/project/templates';
import { PAIRS } from '../fixtures/circuits';
import { type Case, filesUnder, groupsIn, groupsOf, KICAD_SAYS, onlyParts, VERSION, WORK } from './shared';
import { actualOf, type Judged, match, type Violation } from './match';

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
  const violationsOf = (board: string) => (JSON.parse(readFileSync(join(WORK, `${board}.check.json`), 'utf8')) as { violations?: Violation[] }).violations ?? [];
  const boardIn = (folder: string) => {
    const file = readdirSync(join(WORK, 'exports', folder)).find((f) => f.endsWith('.kicad_pcb'));
    return file ? `exports/${folder}/${file}` : null;
  };
  // The small designs made to have one fault each, and their mended twins.
  PAIRS.forEach((pair, i) => {
    const types = KICAD_SAYS[pair.rule];
    // KiCad knows bodies only by their courtyards.
    if (!types || pair.fault === 'two bodies in one place') return;
    it(`${pair.rule}: KiCad agrees about ${pair.fault}`, () => {
      const said = (side: string) => violationsOf(boardIn(`pair_${i}_${side}`)!).filter((v) => types.includes(v.type));
      const [bad, good] = [said('bad'), said('good')];
      console.log(`  ${pair.rule} (${pair.fault}): KiCad says ${JSON.stringify(violationsOf(boardIn(`pair_${i}_bad`)!).map((v) => v.type))}, mended ${JSON.stringify(violationsOf(boardIn(`pair_${i}_good`)!).map((v) => v.type))}`);
      expect(bad.length).toBeGreaterThan(0);
      expect(good).toEqual([]);
    });
  });

  // Whole boards: the same fault on the same objects, one by one (see match.ts). What the two are known to see
  // differently is written down here, each with its reason, and in docs/GUARDRAILS.md. Anything else fails.
  const partOf = (text: string) => / of (\S+?)(?: on .*)?$/.exec(text)?.[1];
  const samePart = (v: Violation) => partOf(v.items[0]!.description) !== undefined && partOf(v.items[0]!.description) === partOf(v.items[1]?.description ?? '');
  const bare = (v: Violation) => v.items.some((x) => x.description.startsWith('NPTH pad'));
  const ONLY_KICAD: { rule: string; reason: string; when: (v: Violation, unfitted: string[]) => boolean }[] = [
    { rule: 'copper-near-edge', reason: 'KiCad takes a bare hole for an edge', when: bare },
    { rule: 'copper-near-hole', reason: 'a hole and copper of one footprint', when: samePart },
    { rule: 'copper-near-hole', reason: 'not supported here: copper of another net near a plated hole', when: (v) => !bare(v) },
    { rule: 'copper-clearance', reason: 'pads of one footprint', when: (v) => v.items.every((x) => /^(Pad|PTH pad)/.test(x.description)) && samePart(v) },
    { rule: 'parts-overlap', reason: 'a part that is not fitted', when: (v, unfitted) => v.items.some((x) => unfitted.includes(x.uuid)) },
  ];
  const ONLY_HERE: { rule: string; reason: string; when: (f: Judged) => boolean }[] = [
    { rule: 'holes-too-close', reason: 'KiCad does not compare two bare holes', when: (f) => f.message.includes('run into each other') },
    { rule: 'parts-overlap', reason: 'KiCad compares courtyards only, by their exact shape', when: (f) => !f.message.startsWith('The courtyards') },
  ];
  /** Checks of KiCad's that this app has no equal for, so nothing is claimed about them. A new one has to be added here by hand. */
  const NOT_COMPARED: Record<string, string> = {
    connection_width: 'needs the fill of copper areas', starved_thermal: 'needs the fill of copper areas', isolated_copper: 'needs the fill of copper areas', zones_intersect: 'this app compares areas of any two nets by outline, KiCad with priorities',
    diff_pair_gap_out_of_range: 'spacing of pairs is not checked here', diff_pair_uncoupled_length_too_long: 'spacing of pairs is not checked here',
    drill_out_of_range: 'its limit is not the one compared here', padstack: 'how a footprint is made', padstack_invalid: 'how a footprint is made',
    footprint_type_mismatch: 'how a footprint is made', lib_footprint_issues: 'libraries on the computer', lib_footprint_mismatch: 'libraries on the computer', npth_inside_courtyard: 'holes inside courtyards', pth_inside_courtyard: 'holes inside courtyards',
    nonmirrored_text_on_back_layer: 'print', text_on_edge_cuts: 'print', silk_edge_clearance: 'print', silk_over_copper: 'print', silk_overlap: 'print', text_height: 'print', text_thickness: 'print',
    solder_mask_bridge: 'solder mask', track_dangling: 'loose ends', via_dangling: 'loose ends', missing_courtyard: 'missing courtyards', malformed_courtyard: 'missing courtyards', extra_footprint: 'compared as nets and parts', missing_footprint: 'compared as nets and parts',
  };
  // KiCad stops counting at some point. After that a missing one says nothing.
  const full = (n: number) => n === 199 || n === 499;
  const agreedOn = new Map<string, number>();
  /** KiCad 8 calls it a clearance of zero when a net touches a pad that has none. Later versions call it a short. */
  const saidAs = (v: Violation) => (VERSION < 9 && v.type === 'clearance' && actualOf(v) === 0 ? 'shorting_items' : v.type);
  const told = (v: Violation) => `${v.description} · ${v.items.map((x) => x.description).join(' · ')}`;
  for (const folder of readdirSync(join(WORK, 'exports')).filter((f) => !f.startsWith('pair_'))) {
    const board = boardIn(folder);
    if (!board) continue;
    it(`both find the same faults on ${folder}`, () => {
      const { findings: ours, unfitted, known } = JSON.parse(readFileSync(join(WORK, `${board}.ours.json`), 'utf8')) as { findings: Judged[]; unfitted: string[]; known: string[] };
      const names = new Set(known);
      const theirs = violationsOf(board);
      const wrong = { onlyKicad: [] as string[], onlyHere: [] as string[], figures: [] as string[], unknownChecks: [] as string[] };
      for (const [rule, types] of Object.entries(KICAD_SAYS)) {
        const mine = ours.filter((f) => f.rule === rule);
        const kicad = theirs.filter((v) => types.includes(saidAs(v)));
        if (!mine.length && !kicad.length) continue;
        const m = match(mine, kicad, names);
        const capped = types.some((t) => full(theirs.filter((v) => v.type === t).length));
        const excused = new Map<string, number>();
        const excuse = (list: { reason: string } | undefined) => (list ? (excused.set(list.reason, (excused.get(list.reason) ?? 0) + 1), true) : false);
        const missed = m.onlyKicad.filter((v) => !excuse(ONLY_KICAD.find((d) => d.rule === rule && d.when(v, unfitted))));
        // KiCad gives the gap to one stretch of the edge, and here it is to the nearest. So KiCad's may be larger, and never smaller.
        const figures = m.figures.filter(([f, v]) => !excuse(rule === 'copper-near-edge' && f.measured! < actualOf(v)! ? { reason: 'KiCad measured to a stretch of the edge that is further away' } : undefined));
        const extra = m.onlyHere.filter((f) => !excuse(ONLY_HERE.find((d) => d.rule === rule && d.when(f))));
        agreedOn.set(rule, (agreedOn.get(rule) ?? 0) + m.agreed.length);
        console.log(`  ${folder} ${rule}: here ${mine.length}, KiCad ${kicad.length}${capped ? ' (stopped counting)' : ''}, agreed ${m.agreed.length}, figures differ ${figures.length}, only KiCad ${missed.length}, only here ${extra.length}${capped ? ' (not judged)' : ''}, KiCad repeats ${m.repeats}, known differences ${JSON.stringify(Object.fromEntries(excused))}`);
        wrong.onlyKicad.push(...missed.map((v) => `${rule}: ${told(v)}`));
        if (!capped) wrong.onlyHere.push(...extra.map((f) => `${rule}: ${f.message}`));
        wrong.figures.push(...figures.map(([f, v]) => `${rule}: ${f.message} ≠ ${actualOf(v)} · ${told(v)}`));
      }
      const compared = new Set(Object.values(KICAD_SAYS).flat());
      wrong.unknownChecks.push(...new Set(theirs.map((v) => v.type).filter((t) => !compared.has(t) && !(t in NOT_COMPARED))));
      for (const [k, list] of Object.entries(wrong)) for (const line of list.slice(0, 12)) console.log(`    ✗ ${k} ${folder} ${line}`);
      expect(Object.fromEntries(Object.entries(wrong).map(([k, list]) => [k, list.slice(0, 8)]))).toEqual({ onlyKicad: [], onlyHere: [], figures: [], unknownChecks: [] });
    });
  }
  it('had something to compare', () => {
    const total = [...agreedOn.values()].reduce((a, b) => a + b, 0);
    console.log(`  agreed on ${total} faults in all: ${JSON.stringify(Object.fromEntries(agreedOn))}`);
    expect(total).toBeGreaterThan(100);
  });
});
