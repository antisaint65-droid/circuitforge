import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readNetlist } from '@/shared/kicad/netlist';
import { readKicadProject } from '@/shared/kicad/projectImport';
import { createFromTemplate, PROJECT_TEMPLATES } from '@/shared/project/templates';
import { type Case, filesUnder, groupsIn, groupsOf, WORK } from './shared';

/** KiCad's own word on each project, against this app's. */
const cases = JSON.parse(readFileSync(join(WORK, 'cases.json'), 'utf8')) as Case[];
const version = readFileSync(join(WORK, 'version.txt'), 'utf8').trim();
const kicadNets = (schematic: string): string[] => {
  const file = join(WORK, `${schematic}.check.net`);
  if (!existsSync(file)) throw new Error(`KiCad could not read ${schematic}: ${readFileSync(join(WORK, `${schematic}.check.log`), 'utf8').slice(0, 500)}`);
  return groupsIn(readNetlist(readFileSync(file, 'utf8')));
};
/** Both ways, so that a difference names the pins. */
const difference = (mine: string[], theirs: string[]) => ({ onlyHere: mine.filter((g) => !theirs.includes(g)).slice(0, 5), onlyKicad: theirs.filter((g) => !mine.includes(g)).slice(0, 5) });
const same = { onlyHere: [], onlyKicad: [] };

console.log(`KiCad ${version}: ${cases.length} projects, ${cases.filter((c) => c.refused).length} refused`);
for (const c of cases) if (c.refused) console.log(`  refused ${c.schematic}: ${c.refused}`);

describe(`nets as KiCad ${version} reads them`, () => {
  for (const c of cases.filter((x) => !x.refused)) {
    it(`import: ${c.schematic}`, async () => {
      const folder = dirname(c.schematic);
      const read = await readKicadProject(filesUnder(folder).filter((f) => !f.path.endsWith('.kicad_pcb')), 1, c.schematic.slice(folder.length + 1).replace(/sch$/, 'pro'));
      if (!read.ok || read.value.kind !== 'done') throw new Error('It was read before.');
      const theirs = kicadNets(c.schematic);
      expect(difference(groupsOf(read.value.result.project), theirs)).toEqual(same);
      console.log(`  same ${theirs.length} nets: ${c.schematic}`);
    });
    if (c.exported) {
      it(`export: ${c.schematic}`, () => {
        // Parts can be renamed on the way out, so the files this app wrote are compared as they are.
        expect(difference(groupsIn(readNetlist(readFileSync(join(WORK, `${c.exported}.check.net`), 'utf8'))), kicadNets(c.schematic))).toEqual(same);
      });
    }
  }
});

describe('files written by this app', () => {
  const boards = (JSON.parse(readFileSync(join(WORK, 'cases.json'), 'utf8')) as Case[]).flatMap((c) => c.exportedBoard ?? []);
  const own = existsSync(join(WORK, 'exports')) ? readdirSync(join(WORK, 'exports')).filter((f) => f.startsWith('own_')) : [];
  for (const name of own) {
    const file = readdirSync(join(WORK, 'exports', name)).find((f) => f.endsWith('.kicad_pcb'));
    if (file) boards.push(`exports/${name}/${file}`);
  }
  for (const t of PROJECT_TEMPLATES) {
    if (!own.includes(`own_${t.id}`)) continue;
    it(`own example: ${t.name}`, () => {
      const schematic = readdirSync(join(WORK, 'exports', `own_${t.id}`)).find((f) => f.endsWith('.kicad_pro'))!.replace(/pro$/, 'sch');
      expect(difference(groupsOf(createFromTemplate(t.id, { name: t.name })), kicadNets(`exports/own_${t.id}/${schematic}`))).toEqual(same);
    });
  }
  for (const board of boards) {
    it(`KiCad opens and checks ${board}`, () => {
      const report = join(WORK, `${board}.check.json`);
      if (!existsSync(report)) throw new Error(readFileSync(join(WORK, `${board}.check.log`), 'utf8').slice(0, 800));
      const { schematic_parity: parity = [], violations = [], unconnected_items: open = [] } = JSON.parse(readFileSync(report, 'utf8')) as Record<string, { type: string; description: string; items: { description: string }[] }[]>;
      const count = (list: { type: string }[]) => JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(list, (v) => v.type)).map(([k, v]) => [k, v!.length])));
      console.log(`  ${board}: violations ${count(violations)}, open ${open.length}, parity ${count(parity)}`);
      // The board and the schematic must agree in KiCad's eyes on parts and nets.
      expect(parity.filter((p) => ['net_conflict', 'missing_footprint', 'duplicate_footprints'].includes(p.type)).map((p) => [p.type, p.description, ...p.items.map((i) => i.description)].join(' · ')).slice(0, 8)).toEqual([]);
    });
  }
});
