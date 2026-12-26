import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { packageOf, padNumbersOf } from '@/shared/components/packages';
import type { SourceFile } from '@/shared/kicad/projectImport';
import type { NetlistData } from '@/shared/kicad/netlist';
import type { ProjectDocument } from '@/shared/project/model';

export const WORK = process.env.KICAD_WORK ?? '';
export const VERSION = Number.parseFloat(process.env.KICAD_VERSION ?? '0');
if (!WORK) throw new Error('Run this through scripts/kicad-check.sh.');

export interface Case {
  /** The .kicad_sch file, from the work folder. */
  schematic: string;
  /** KiCad's own board, when it is checked too. */
  board: string | null;
  /** Why this app does not read it, when it does not. */
  refused: string | null;
  exported: string | null;
  exportedBoard: string | null;
}
const LIMIT = 26_000_000;
export const filesUnder = (folder: string): SourceFile[] =>
  readdirSync(join(WORK, folder), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.kicad_(pro|sch|pcb)$/.test(f) && statSync(join(WORK, folder, f)).size < LIMIT)
    .map((path) => ({ path, data: new Uint8Array(readFileSync(join(WORK, folder, path))) }));

/** Groups of pins that are one net, written "R1.2 U3.14". Single pins connect nothing and are left out. */
export function groupsOf(project: ProjectDocument): string[] {
  const definitions = new Map(project.definitions.map((d) => [d.id, d]));
  const parts = new Map(project.components.map((c) => [c.id, c]));
  return project.connectivity.nets
    .map((n) => n.pins.flatMap((p) => {
      const c = parts.get(p.componentId)!;
      const d = definitions.get(c.definitionId)!;
      return padNumbersOf(d.pins.find((x) => x.id === p.pinId)!, packageOf(d, c.packageId)).map((pad) => `${c.reference}.${pad}`);
    }))
    .flatMap(tidy)
    .sort();
}
/** KiCad's nets. `spare` are pins it calls unconnected although they are drawn as one, such as a pair wired together and marked no-connect. */
export const groupsIn = (netlist: NetlistData, spare = false): string[] =>
  netlist.nets.filter((n) => n.name.startsWith('unconnected-') === spare).map((n) => n.pins.map((p) => `${p.reference}.${p.pin}`)).flatMap(tidy).sort();
const tidy = (pins: string[]): string[] => (new Set(pins).size > 1 ? [[...new Set(pins)].sort().join(' ')] : []);
/** KiCad's netlist leaves out parts that are not for the board, and an export can add ones only the board had. */
export const onlyParts = (groups: string[], references: ReadonlySet<string>): string[] => groups.flatMap((g) => tidy(g.split(' ').filter((p) => references.has(p.slice(0, p.lastIndexOf('.')))))).sort();
