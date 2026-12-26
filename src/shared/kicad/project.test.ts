import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { packageOf, padNumbersOf } from '../components/packages';
import type { ProjectDocument } from '../project/model';
import { createFromTemplate, PROJECT_TEMPLATES } from '../project/templates';
import { findAirwires } from '../pcb/ratsnest';
import { findCopperConflicts } from '../pcb/copper';
import { compareBoard } from '../pcb/annotation';
import { drawingFaults, markedOpen } from '../schematic/graph';
import { busMembers } from './buses';
import { exportKicadProject, uuidFor } from './projectExport';
import { type KicadImport, matches, NEWEST_TESTED, PROJECT_LIMITS, readKicadProject, type SourceFile } from './projectImport';
import { readKicadFile } from './interop';
import { all, one, textOf } from './tree';
import { writeZip } from './zip';

const bytes = (text: string) => new TextEncoder().encode(text);
const load = (folder: string, ...names: string[]): SourceFile[] => names.map((path) => ({ path, data: new Uint8Array(readFileSync(`tests/fixtures/kicad/${folder}/${path}`)) }));
async function read(files: readonly SourceFile[], design?: string): Promise<KicadImport> {
  const result = await readKicadProject(files, 1000, design);
  if (!result.ok) throw new Error(result.error);
  if (result.value.kind !== 'done') throw new Error('It asked which design');
  return result.value.result;
}
const refusal = async (files: readonly SourceFile[]) => {
  const result = await readKicadProject(files, 1000);
  return result.ok ? 'accepted' : result.error;
};
/** Nets as groups of pads, "R1.2 U3.14". */
function groups(doc: ProjectDocument): string[] {
  const parts = new Map(doc.components.map((c) => [c.id, c]));
  return doc.connectivity.nets
    .map((n) => n.pins.flatMap((p) => {
      const c = parts.get(p.componentId)!;
      const d = doc.definitions.find((x) => x.id === c.definitionId)!;
      return padNumbersOf(d.pins.find((x) => x.id === p.pinId)!, packageOf(d, c.packageId)).map((pad) => `${c.reference}.${pad}`);
    }).sort().join(' '))
    .filter((g) => g.includes(' '))
    .sort();
}
/** The same groups, as KiCad itself wrote them onto the pads of the board file. */
function groupsInBoard(text: string): string[] {
  const root = readKicadFile(text);
  if (!root.ok) throw new Error(root.error);
  const byNet = new Map<string, Set<string>>();
  for (const f of all(root.value.root, 'footprint')) {
    const reference = textOf(all(f, 'property').find((p) => textOf(p[1]) === 'Reference')?.[2] ?? all(f, 'fp_text').find((t) => textOf(t[1]) === 'reference')?.[2]);
    for (const pad of all(f, 'pad')) {
      const net = one(pad, 'net');
      const name = net && (textOf(net[2]) ?? textOf(net[1]));
      if (name && !name.startsWith('unconnected-')) byNet.set(name, (byNet.get(name) ?? new Set()).add(`${reference}.${textOf(pad[1])}`));
    }
  }
  return [...byNet.values()].map((s) => [...s].sort().join(' ')).filter((g) => g.includes(' ')).sort();
}

describe('real KiCad projects', () => {
  it.each(['kicad6-ecc83', 'kicad10-ecc83'])('%s: every net is what KiCad wrote on the board, and the copper fits it', async (folder) => {
    const files = load(folder, 'ecc83-pp.kicad_pro', 'ecc83-pp.kicad_sch', 'ecc83-pp.kicad_pcb');
    const before = files.map((f) => f.data.slice());
    const { project, originals, counts, notes } = await read(files);
    expect(groups(project)).toEqual(groupsInBoard(new TextDecoder().decode(files[2]!.data)));
    expect(counts).toMatchObject({ sheets: 1, parts: 15, nets: 9 });
    expect(drawingFaults(project)).toEqual([]);
    // Placed, turned and flipped right, every track meets its own pads and nothing else.
    expect(findCopperConflicts(project).filter((c) => c.gap <= 1)).toEqual([]);
    expect(findAirwires(project)).toEqual([]);
    expect(project.pcb.outline).toHaveLength(4);
    expect(project.pcb.tracks.length).toBeGreaterThan(50);
    expect(originals.map((f) => f.data)).toEqual(before);
    expect(notes.every((n) => n.message.length > 10)).toBe(true);
  });
  it('kicad7-complex_hierarchy: a sheet used twice becomes two, with its own parts and nets', async () => {
    const { project, counts } = await read(load('kicad7-complex_hierarchy', 'complex_hierarchy.kicad_pro', 'complex_hierarchy.kicad_sch', 'ampli_ht.kicad_sch'));
    expect(counts).toMatchObject({ sheets: 3, parts: 68, nets: 50 });
    expect(project.schematic.sheets.map((s) => s.name)).toEqual(['Main', 'ampli_ht_vertical', 'ampli_ht_horizontal']);
    const [, first, second] = project.schematic.sheets;
    expect([first!.symbols.length, first!.parentId]).toEqual([second!.symbols.length, project.schematic.sheets[0]!.id]);
    expect(first!.symbols.map((s) => s.componentId)).not.toContain(second!.symbols[0]!.componentId);
    // Without the board, a part still knows the name of its footprint, and says that the shape is missing.
    expect(project.definitions.some((d) => d.packages?.[0]?.footprintRef?.includes(':'))).toBe(true);
    expect(drawingFaults(project)).toEqual([]);
  });
  it('come out as files that KiCad reads as the same circuit, and are not changed by going round again', async () => {
    for (const files of [load('kicad10-ecc83', 'ecc83-pp.kicad_pro', 'ecc83-pp.kicad_sch', 'ecc83-pp.kicad_pcb'), load('kicad7-complex_hierarchy', 'complex_hierarchy.kicad_pro', 'complex_hierarchy.kicad_sch', 'ampli_ht.kicad_sch')]) {
      const { project } = await read(files);
      const made = await exportKicadProject(project, 1000);
      if (!made.ok) throw new Error(made.error);
      expect(made.value.notes.some((n) => n.message.startsWith('Drawn as it is here'))).toBe(false);
      const again = await read(made.value.files.filter((f) => /\.kicad_(pro|sch|pcb)$/.test(f.path)).map((f) => ({ path: f.path, data: bytes(f.text) })));
      expect(groups(again.project)).toEqual(groups(project));
      expect(again.project.pcb.outline).toEqual(project.pcb.outline);
      expect(again.project.pcb.tracks.map((t) => [t.start, t.end, t.width, t.layerId])).toEqual(project.pcb.tracks.map((t) => [t.start, t.end, t.width, t.layerId]));
      const place = (d: ProjectDocument) => d.pcb.footprints.map((f) => [d.components.find((c) => c.id === f.componentId)!.reference, f.position, f.rotation, f.side]);
      expect(place(again.project)).toEqual(place(project));
    }
  });
});

// ── Small sheets made for one rule each ───────────────────────────────────

const pin = (number: string, x: number, angle: number, type = 'passive', name = '~', more = '') => `(pin ${type} line (at ${x} 0 ${angle}) (length 2.54)${more} (name "${name}" (effects (font (size 1 1)))) (number "${number}" (effects (font (size 1 1)))))`;
/** A resistor: pin 1 is 5.08 to the left of its middle, pin 2 the same to the right. */
const R = `(symbol "t:R" (pin_numbers hide) (property "Reference" "R" (at 0 0 0)) (property "Value" "R" (at 0 0 0)) (symbol "R_0_1" (rectangle (start -2.54 -1) (end 2.54 1) (stroke (width 0)) (fill (type none)))) (symbol "R_1_1" ${pin('1', -5.08, 0)} ${pin('2', 5.08, 180)}))`;
const supply = (name: string) => `(symbol "t:${name}" (power) (property "Reference" "#PWR" (at 0 0 0)) (property "Value" "${name}" (at 0 0 0)) (symbol "${name}_0_1" (polyline (pts (xy 0 0) (xy 0 2)) (stroke (width 0)) (fill (type none)))) (symbol "${name}_1_1" (pin power_in line (at 0 0 90) (length 0) hide (name "${name}") (number "1"))))`;
const LIB = `(lib_symbols ${R} ${supply('GND')} ${supply('VCC')})`;
let id = 0;
const uid = () => uuidFor(`test ${id++}`);
const part = (ref: string, x: number, y: number, more = '', lib = 't:R', unit = 1) => `(symbol (lib_id "${lib}") (at ${x} ${y} ${/^\d+$/.test(more) ? more : 0})${/^\d*$/.test(more) ? '' : ` ${more}`} (unit ${unit}) (uuid "${uid()}") (property "Reference" "${ref}" (at 0 0 0)) (property "Value" "${lib.split(':')[1]}" (at 0 0 0)) (property "Footprint" "" (at 0 0 0)))`;
const wire = (x1: number, y1: number, x2: number, y2: number, tag = 'wire') => `(${tag} (pts (xy ${x1} ${y1}) (xy ${x2} ${y2})) (uuid "${uid()}"))`;
const label = (text: string, x: number, y: number, tag = 'label') => `(${tag} "${text}" (at ${x} ${y} 0) (uuid "${uid()}"))`;
const junction = (x: number, y: number) => `(junction (at ${x} ${y}) (diameter 0))`;
const sheetFile = (body: string, lib = LIB, version = 20231120) => `(kicad_sch (version ${version}) (generator "t") (uuid "${uid()}") (paper "A4") ${lib} ${body})`;
const block = (name: string, file: string, x: number, y: number, pins: [string, number][]) => `(sheet (at ${x} ${y}) (size 20 30) (uuid "${uid()}") (property "Sheetname" "${name}" (at 0 0 0)) (property "Sheetfile" "${file}" (at 0 0 0)) ${pins.map(([text, down]) => `(pin "${text}" input (at ${x} ${y + down} 180) (uuid "${uid()}"))`).join(' ')})`;
const sheets = (root: string, others: Record<string, string> = {}): SourceFile[] => [{ path: 'top.kicad_pro', data: bytes('{}') }, { path: 'top.kicad_sch', data: bytes(root) }, ...Object.entries(others).map(([path, text]) => ({ path, data: bytes(text) }))];
const netsOf = async (body: string, others?: Record<string, string>) => groups((await read(sheets(sheetFile(body), others))).project);

describe('what KiCad counts as connected', () => {
  // R1 lies on the left of the wire at y 20, R2 on the right; R3 stands above and R4 below.
  const cross = `${part('R1', 10, 20)} ${part('R2', 60, 20)} ${part('R3', 35, 5, '90')} ${part('R4', 35, 40, '90')} ${wire(15.08, 20, 54.92, 20)}`;
  it('is not two wires that cross', async () => {
    expect(await netsOf(`${cross} ${wire(35, 10.08, 35, 34.92)}`)).toEqual(['R1.2 R2.1', 'R3.1 R4.2']);
  });
  it('is not a wire that ends on the middle of another without a dot', async () => {
    expect(await netsOf(`${cross} ${wire(35, 10.08, 35, 20)}`)).toEqual(['R1.2 R2.1']);
  });
  it('is a crossing with a dot, even where the wires were never cut', async () => {
    expect(await netsOf(`${cross} ${wire(35, 10.08, 35, 34.92)} ${junction(35, 20)}`)).toEqual(['R1.2 R2.1 R3.1 R4.2']);
  });
  it('is a pin on a pin, and pins right through turns and mirrors', async () => {
    expect(await netsOf(`${part('R1', 10, 20)} ${part('R2', 20.16, 20)}`)).toEqual(['R1.2 R2.1']);
    expect(await netsOf(`${part('R1', 10, 20)} ${part('R2', 20.16, 20, '(mirror y)')}`)).toEqual(['R1.2 R2.2']);
    expect(await netsOf(`${part('R1', 10, 20)} ${part('R2', 20.16, 20, '180')}`)).toEqual(['R1.2 R2.2']);
    expect(await netsOf(`${part('R1', 10, 20)} ${part('R2', 20.16, 20, '(mirror x)')}`)).toEqual(['R1.2 R2.1']);
  });
  it('is one name on one sheet, but not a local name on two', async () => {
    const child = sheetFile(`${part('R3', 10, 20)} ${label('A', 15.08, 20)} ${part('R4', 10, 40)} ${label('B', 15.08, 40, 'global_label')}`);
    const root = `${part('R1', 10, 20)} ${label('A', 15.08, 20)} ${part('R2', 40, 20)} ${label('A', 45.08, 20)} ${part('R5', 10, 60)} ${label('B', 15.08, 60, 'global_label')} ${block('Sub', 'sub.kicad_sch', 100, 10, [])}`;
    const { project } = await read(sheets(sheetFile(root), { 'sub.kicad_sch': child }));
    expect(groups(project)).toEqual(['R1.2 R2.2', 'R4.2 R5.2']);
    // Here one name is one net everywhere, so the second A keeps its full name.
    expect(project.connectivity.nets.map((n) => n.name).sort()).toEqual(['/A', '/Sub/A', 'B']);
    expect(drawingFaults(project)).toEqual([]);
  });
  it('is a label half-way along a wire, and a supply by its name', async () => {
    const body = `${part('R1', 10, 20)} ${part('R2', 60, 20)} ${wire(15.08, 20, 54.92, 20)} ${label('MID', 30, 20)} ${part('R3', 10, 60)} ${label('MID', 15.08, 60)} ${part('#PWR1', 4.92, 20, '', 't:GND')} ${part('#PWR2', 65.08, 20, '', 't:GND')} ${part('#PWR3', 4.92, 60, '', 't:VCC')}`;
    const { project } = await read(sheets(sheetFile(body)));
    expect(groups(project)).toEqual(['R1.1 R2.2', 'R1.2 R2.1 R3.2']);
    expect(project.connectivity.nets.map((n) => [n.name, n.kind]).sort()).toEqual([['GND', 'ground'], ['MID', 'unspecified'], ['VCC', 'power']]);
  });
  it('goes through the pins of a sheet, singly and as a bus with other numbers', async () => {
    const child = sheetFile(`${part('R3', 10, 20)} ${label('IN', 15.08, 20, 'hierarchical_label')} ${part('R4', 10, 40)} ${label('Q1', 15.08, 40)} ${label('Q[0..1]', 90, 90, 'hierarchical_label')} ${wire(90, 90, 80, 90, 'bus')}`);
    const root = `${part('R1', 10, 20)} ${wire(15.08, 20, 100, 20)} ${block('Sub', 'sub.kicad_sch', 100, 10, [['IN', 10], ['Q[0..1]', 20]])} ${wire(80, 30, 100, 30, 'bus')} ${label('D[4..5]', 85, 30)} ${part('R2', 10, 70)} ${label('D5', 15.08, 70)}`;
    const { project, notes } = await read(sheets(sheetFile(root), { 'sub.kicad_sch': child }));
    expect(groups(project)).toEqual(['R1.2 R3.2', 'R2.2 R4.2']);
    const sub = project.schematic.sheets[1]!;
    expect(sub.labels.find((l) => l.scope === 'sheet')!.port).toEqual({ side: 'left', offset: 10_000_000 });
    expect(notes.some((n) => n.item === 'Buses')).toBe(true);
  });
  it('is not a pin marked as left open', async () => {
    const { project } = await read(sheets(sheetFile(`${part('R1', 10, 20)} (no_connect (at 15.08 20) (uuid "${uid()}"))`)));
    expect([groups(project), [...markedOpen(project)].length]).toEqual([[], 1]);
  });
  it('is a hidden supply pin of an old library, by the pin’s own name', async () => {
    const chip = `(symbol "t:U" (property "Reference" "U" (at 0 0 0)) (property "Value" "U" (at 0 0 0)) (symbol "U_1_1" ${pin('7', -5.08, 0, 'power_in', 'GND', ' hide')} ${pin('1', 5.08, 180)}))`;
    const { project } = await read(sheets(sheetFile(`${part('U1', 60, 20, '', 't:U')} ${part('U2', 60, 60, '', 't:U')} ${part('R1', 10, 20)} ${part('#PWR1', 4.92, 20, '', 't:GND')}`, `(lib_symbols ${R} ${supply('GND')} ${chip})`)));
    expect(groups(project)).toEqual(['R1.1 U1.7 U2.7']);
  });
  it('reads bus names the way KiCad does', () => {
    const names = (text: string, aliases = new Map<string, string[]>()) => busMembers(text, aliases)?.map((m) => `${m.name}:${m.key}`);
    expect(names('D[7..5]')).toEqual(['D5:0', 'D6:1', 'D7:2']);
    expect(names('USB{DP, DM}')).toEqual(['USB.DP:DP', 'USB.DM:DM']);
    expect(names('{MEM CLK}', new Map([['MEM', ['A[0..1]', 'WE']]]))).toEqual(['A0:A0', 'A1:A1', 'WE:WE', 'CLK:CLK']);
    expect([names('~{RESET}'), names('A{slash}B'), names('PLAIN'), names('X[0..99999]')]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('parts from a schematic', () => {
  it('give a number to those without one, and to the second of two with the same', async () => {
    const { project, notes } = await read(sheets(sheetFile(`${part('R?', 10, 20)} ${part('R1', 10, 40)} ${part('R1', 10, 60)}`)));
    expect(project.components.map((c) => c.reference).sort()).toEqual(['R1', 'R2', 'R3']);
    expect(notes.filter((n) => n.item === 'References')).toHaveLength(2);
  });
  it('keep fields as plain data, whatever they are called', async () => {
    const hostile = part('R1', 10, 20).replace('(property "Footprint"', '(property "__proto__" "x" (at 0 0 0)) (property "constructor" "y" (at 0 0 0)) (property "<img src=x onerror=alert(1)>" "z" (at 0 0 0)) (property "Footprint"');
    const { project } = await read(sheets(sheetFile(hostile)));
    expect(Object.entries(project.components[0]!.parameters)).toEqual([['constructor', 'y'], ['<img src=x onerror=alert(1)>', 'z']]);
    expect(({} as { x?: unknown }).x).toBeUndefined();
  });
});

describe('files that are refused', () => {
  const good = () => sheetFile(part('R1', 10, 20));
  it('says which sheet is missing, and does not go looking for it elsewhere', async () => {
    for (const file of ['gone.kicad_sch', '../../etc/passwd', 'C:\\secret.kicad_sch']) {
      expect(await refusal(sheets(sheetFile(block('Sub', file.replaceAll('\\', '\\\\'), 10, 10, []))))).toContain('which was not chosen');
    }
  });
  it('stops at a sheet inside itself', async () => {
    const loop = sheetFile(block('Again', 'a.kicad_sch', 10, 10, []));
    expect(await refusal(sheets(sheetFile(block('A', 'a.kicad_sch', 10, 10, [])), { 'a.kicad_sch': loop }))).toContain('contains itself');
  });
  it('stops rather than guess at pins it cannot see', async () => {
    expect(await refusal(sheets(sheetFile(part('U1', 10, 10, '', 't:Missing'))))).toContain('U1 on sheet Main has no symbol in the file');
    const broken = R.replace('(at -5.08 0 0)', '(at -5.08 0 33)');
    expect(await refusal(sheets(sheetFile(part('R1', 10, 10), `(lib_symbols ${broken})`)))).toContain('Without its pins the connections are not known');
  });
  it('names KiCad 5, damage, wrong kinds and strangers', async () => {
    expect(await refusal([{ path: 'a.sch', data: bytes('EESchema Schematic File Version 4') }])).toContain('KiCad 5 project');
    expect(await refusal(sheets(sheetFile('', LIB, 20200101)))).toContain('before 6.0');
    expect(await refusal(sheets(good().slice(0, -20)))).toMatch(/^top\.kicad_sch: /);
    expect(await refusal(sheets('(kicad_pcb (version 20240108))'))).toContain('holds a board, not a schematic');
    expect(await refusal([{ path: 'notes.txt', data: bytes('hello') }])).toContain('is not a KiCad project file');
    expect(await refusal([])).toContain('no KiCad project files');
    expect(await refusal([{ path: 'big.kicad_sch', data: new Uint8Array(PROJECT_LIMITS.fileBytes + 1) }])).toContain('larger than 25 MB');
    expect(await refusal(Array.from({ length: PROJECT_LIMITS.files + 1 }, (_, i) => ({ path: `${i}.kicad_sch`, data: bytes('x') })))).toContain('at most 600 files');
    expect(await refusal([{ path: 'x.zip', data: writeZip([{ path: '../x.kicad_sch', data: bytes(good()) }], 0) }])).toContain('points outside the zip');
  });
  it('never throws, however a real file is broken', async () => {
    const [pro, sch, pcb] = load('kicad10-ecc83', 'ecc83-pp.kicad_pro', 'ecc83-pp.kicad_sch', 'ecc83-pp.kicad_pcb') as [SourceFile, SourceFile, SourceFile];
    let state = 99;
    const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
    let kept = 0;
    for (let i = 0; i < 60; i++) {
      const target = [sch, pcb, pro][i % 3]!;
      const data = target.data.slice();
      for (let k = 0; k < 1 + (i % 9); k++) data[random(data.length)] = 32 + random(95);
      const files = [pro, sch, pcb].map((f) => (f === target ? { ...f, data: i % 7 ? data : data.slice(0, random(data.length)) } : f));
      const result = await readKicadProject(files, 1);
      if (result.ok && result.value.kind === 'done') {
        kept++;
        expect(drawingFaults(result.value.result.project)).toEqual([]);
      } else if (!result.ok) expect(result.error.length).toBeGreaterThan(10);
    }
    expect(kept).toBeGreaterThan(5);
  });
  it('warns about a file from a later KiCad than was tested', async () => {
    const { notes } = await read(sheets(sheetFile(part('R1', 10, 20), LIB, NEWEST_TESTED.schematic + 10_000)));
    expect(notes.some((n) => n.message.includes('newer KiCad than this app was tested with'))).toBe(true);
  });
});

describe('choosing files', () => {
  it('asks when a zip holds several designs, and takes the one that is named', async () => {
    const zip = { path: 'both.zip', data: writeZip(['a', 'b'].flatMap((d) => [{ path: `${d}/${d}.kicad_pro`, data: bytes('{}') }, { path: `${d}/${d}.kicad_sch`, data: bytes(sheetFile(part(d === 'a' ? 'R1' : 'R2', 10, 20))) }]), 0) };
    expect(await readKicadProject([zip], 1)).toEqual({ ok: true, value: { kind: 'choose', designs: ['a/a.kicad_pro', 'b/b.kicad_pro'] } });
    const { project, originals } = await read([zip], 'b/b.kicad_pro');
    expect([project.name, project.components[0]!.reference, originals.map((f) => f.path)]).toEqual(['b', 'R2', ['b/b.kicad_pro', 'b/b.kicad_sch']]);
  });
  it('finds the first sheet without a project file, or says it cannot', async () => {
    const child = sheetFile(part('R2', 10, 20));
    const root = sheetFile(`${part('R1', 10, 20)} ${block('Sub', 'sub/child.kicad_sch', 60, 10, [])}`);
    const { project, notes } = await read([{ path: 'child.kicad_sch', data: bytes(child) }, { path: 'top.kicad_sch', data: bytes(root) }]);
    expect(project.components).toHaveLength(2);
    expect(notes.some((n) => n.message.includes('no .kicad_pro file'))).toBe(true);
    expect(await refusal([{ path: 'a.kicad_sch', data: bytes(child) }, { path: 'b.kicad_sch', data: bytes(sheetFile('')) }])).toContain('do not lead to one first sheet');
  });
  it('gives nets the classes their names ask for', async () => {
    const settings = { net_settings: { classes: [{ name: 'Power', track_width: 0.8, clearance: 0.3 }, { name: 'Default', track_width: 0.25, clearance: 0.2, via_diameter: 0.8, via_drill: 0.4 }], netclass_patterns: [{ netclass: 'Power', pattern: 'V*C' }] }, board: { design_settings: { rules: { min_clearance: 0, min_track_width: 0.15 } } } };
    const files = sheets(sheetFile(`${part('R1', 10, 20)} ${part('#PWR3', 4.92, 20, '', 't:VCC')}`));
    files[0]!.data = bytes(JSON.stringify(settings));
    const { connectivity, pcb } = (await read(files)).project;
    expect(connectivity.netClasses.map((c) => [c.name, c.trackWidth, c.viaDrill])).toEqual([['Default', 250_000, 400_000], ['Power', 800_000, 400_000]]);
    expect(connectivity.nets.find((n) => n.name === 'VCC')!.netClassId).toBe(connectivity.netClasses[1]!.id);
    expect(pcb.designRules).toMatchObject({ minTrackWidth: 150_000, minClearance: 200_000 });
    expect([matches('*a*b*', 'xxaxxbxx'), matches('/P?wer/*', '/Power/X'), matches('a', 'ab'), matches('*'.repeat(200) + 'z', 'a'.repeat(5000))]).toEqual([true, true, false, false]);
  });
  it('ignores a damaged settings file and says so', async () => {
    const files = sheets(sheetFile(part('R1', 10, 20)));
    files[0]!.data = bytes('{"net_settings": ');
    expect((await read(files)).notes.some((n) => n.message.includes('damaged and was not read'))).toBe(true);
  });
});

describe('boards that this app cannot hold', () => {
  const layers = (n: number) => `(layers (0 "F.Cu" signal) ${Array.from({ length: n - 2 }, (_, i) => `(${i + 1} "In${i + 1}.Cu" signal)`).join(' ')} (31 "B.Cu" signal))`;
  const board = (body: string, n = 2) => `(kicad_pcb (version 20240108) (generator "t") (general (thickness 1.6)) ${layers(n)} (net 0 "") (net 1 "A") ${body})`;
  const withBoard = (text: string) => [...sheets(sheetFile(`${part('R1', 10, 20)} ${label('A', 15.08, 20)}`)), { path: 'top.kicad_pcb', data: bytes(text) }];
  const via = (kind: string) => `(via ${kind} (at 5 5) (size 0.6) (drill 0.3) (layers "F.Cu" "In1.Cu") (net 1))`;
  it.each([['blind vias', board(via('blind'), 4)], ['micro vias', board(via('micro'), 4)], ['14 layers', board('', 14)], ['3 layers', board('', 3)]])('keep the schematic and say why: %s', async (_, text) => {
    const { project, notes } = await read(withBoard(text));
    expect([project.components.length, project.pcb.tracks, project.pcb.vias, project.pcb.footprints]).toEqual([1, [], [], []]);
    expect(notes[0]).toMatchObject({ level: 'refused', item: 'Board' });
  });
  it('turn curves into short straight pieces that stay close to them', async () => {
    const { project, notes } = await read(withBoard(board('(arc (start 0 0) (mid 5 2.0710678) (end 10 0) (width 0.25) (layer "F.Cu") (net 1)) (gr_circle (center 20 20) (end 30 20) (stroke (width 0.1)) (layer "Edge.Cuts")) (gr_rect (start 18 18) (end 22 22) (stroke (width 0.1)) (layer "Edge.Cuts"))')));
    const { tracks, outline } = project.pcb;
    expect(tracks.length).toBeGreaterThan(4);
    expect([tracks[0]!.start, tracks.at(-1)!.end]).toEqual([{ x: 0, y: 0 }, { x: 10_000_000, y: 0 }]);
    // The curve's centre and size follow from its three points.
    const radius = (5 ** 2 + 2.0710678 ** 2) / (2 * 2.0710678);
    for (const t of tracks) for (const p of [{ x: (t.start.x + t.end.x) / 2e6, y: (t.start.y + t.end.y) / 2e6 }]) expect(Math.abs(Math.hypot(p.x - 5, p.y - (2.0710678 - radius)) - radius)).toBeLessThan(0.006);
    for (const p of outline) expect(Math.abs(Math.hypot(p.x - 20e6, p.y - 20e6) - 10e6)).toBeLessThan(10);
    expect(notes.some((n) => n.message.includes('cut-out'))).toBe(true);
  });
  it('read a board that KiCad 9 wrote with its own missing bracket', async () => {
    const footprint = '(footprint "t:X" (layer "F.Cu") (at 5 5) (property "Reference" "X1" (at 0 0 0)) (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "A") (teardrops (curved_edges no)filter_ratio 0.9) (enabled yes))))';
    expect((await read(withBoard(board(footprint)))).project.pcb.footprints).toHaveLength(1);
  });
});

describe('a netlist', () => {
  const comp = (ref: string) => `(comp (ref "${ref}") (value "10k") (footprint "Resistor_SMD:R_0805") (libsource (lib "Device") (part "R") (description "")) (property (name "MPN") (value "abc")))`;
  const list = (nets: string) => `(export (version "E") (components ${comp('R1')} ${comp('R2')}) (nets ${nets}))`;
  const node = (ref: string, p: string) => `(node (ref "${ref}") (pin "${p}") (pinfunction "A") (pintype "passive"))`;
  it('gives parts and connections, with nothing drawn', async () => {
    const { project, notes } = await read([{ path: 'x.net', data: bytes(list(`(net (code "1") (name "/OUT") ${node('R1', '1')} ${node('R2', '2')}) (net (code "2") (name "unconnected-(R1-Pad2)") ${node('R1', '2')})`)) }]);
    expect(groups(project)).toEqual(['R1.1 R2.2']);
    expect(project.connectivity.nets.map((n) => n.name)).toEqual(['OUT']);
    expect(project.components[0]!.parameters).toEqual({ MPN: 'abc' });
    expect(project.schematic.sheets[0]!.symbols).toEqual([]);
    expect(notes.some((n) => n.message.includes('no drawing'))).toBe(true);
  });
  it('is refused when it contradicts itself or is something else', async () => {
    const net = (nets: string) => refusal([{ path: 'x.net', data: bytes(list(nets)) }]);
    expect(await net(`(net (name "A") ${node('R1', '1')}) (net (name "B") ${node('R1', '1')})`)).toBe('R1 pin 1 is on two nets.');
    expect(await net(`(net (name "A") ${node('R9', '1')})`)).toContain('does not list as a part');
    const twice = list('').replace('"R2"', '"R1"');
    expect(await refusal([{ path: 'x.net', data: bytes(twice) }])).toBe('The netlist has two parts called R1.');
    expect(await refusal([{ path: 'x.net', data: bytes('* spice netlist') }])).toContain('not a netlist in KiCad’s own format');
  });
});

describe('going out to KiCad', () => {
  const back = async (doc: ProjectDocument) => {
    const made = await exportKicadProject(doc, 1000);
    if (!made.ok) throw new Error(made.error);
    const files = made.value.files.filter((f) => /\.kicad_(pro|sch|pcb)$/.test(f.path)).map((f) => ({ path: f.path, data: bytes(f.text) }));
    return { ...made.value, read: await read(files) };
  };
  it.each(PROJECT_TEMPLATES.map((t) => t.id))('writes %s so that it reads back as the same circuit', async (template) => {
    const doc = createFromTemplate(template, { name: 'Test / "quoted" ünï' });
    const { read: again, files, notes } = await back(doc);
    expect(groups(again.project)).toEqual(groups(doc));
    expect(files.every((f) => !/["\\:*?<>|]|\.\./.test(f.path))).toBe(true);
    if (doc.components.length) expect(notes.some((n) => n.message.includes('not drawn here'))).toBe(true);
  });
  it('keeps the marks for parts that are not fitted or not for the board, both ways', async () => {
    const { project, notes } = await read(sheets(sheetFile(`${part('R1', 10, 20, '(in_bom no) (on_board no) (dnp yes)')} ${part('R2', 60, 20, '(in_bom yes) (on_board yes) (dnp no)')}`)));
    const marks = (doc: ProjectDocument) => doc.components.map((c) => [c.reference, c.offBoard, c.doNotPopulate]).sort();
    expect(marks(project)).toEqual([['R1', true, true], ['R2', undefined, false]]);
    expect(compareBoard(project).conflicts.map((c) => c.message)).toEqual(['R2 has no footprint, so it cannot go on the board yet.']);
    expect(notes.some((n) => n.message.startsWith('KiCad leaves 1 part out of its parts list, such as R1.'))).toBe(true);
    expect(marks((await back(project)).read.project)).toEqual(marks(project));
  });
  it('drops the wires and names every pin where KiCad would join what is only drawn close together', async () => {
    const { project } = await read(sheets(sheetFile(`${part('R1', 10, 20)} ${part('R2', 60, 20)} ${wire(15.08, 20, 54.92, 20)} ${part('R3', 10, 60)} ${part('R4', 60, 60)} ${wire(15.08, 60, 54.92, 60)}`)));
    // Slide R3 with its wire onto R1. Here that joins nothing.
    const [sheet] = project.schematic.sheets;
    const up = (p: { x: number; y: number }) => ({ x: p.x, y: p.y - 40_000_000 });
    const ref = (componentId: string) => project.components.find((c) => c.id === componentId)!.reference;
    const moved: ProjectDocument = { ...project, schematic: { sheets: [{ ...sheet!, symbols: sheet!.symbols.map((s) => (['R3', 'R4'].includes(ref(s.componentId)) ? { ...s, position: up(s.position) } : s)), wires: sheet!.wires.map((w) => (w.points[0]!.y === 60_000_000 ? { ...w, points: w.points.map(up) } : w)) }] } };
    expect(drawingFaults(moved)).toEqual([]);
    const result = await exportKicadProject(moved, 1000);
    // Two pins on one spot are joined in KiCad with or without wires, so this drawing cannot go out at all.
    expect(!result.ok && result.error).toContain('move them apart');
    const apart: ProjectDocument = { ...moved, schematic: { sheets: [{ ...moved.schematic.sheets[0]!, symbols: moved.schematic.sheets[0]!.symbols.map((s) => (['R3', 'R4'].includes(ref(s.componentId)) ? { ...s, position: { x: s.position.x, y: s.position.y + 10_000_000 } } : s)) }] } };
    const { read: again, notes } = await back(apart);
    expect(groups(again.project)).toEqual(groups(project));
    expect(notes.some((n) => n.message.startsWith('Drawn as it is here'))).toBe(true);
  });
  it('keeps bus-like net names and unnumbered parts from meaning something else', async () => {
    const { project } = await read(sheets(sheetFile(`${part('R1', 10, 20)} ${label('X', 15.08, 20)} ${part('R2', 60, 20)} ${label('X', 65.08, 20)}`)));
    const odd: ProjectDocument = { ...project, components: project.components.map((c) => (c.reference === 'R1' ? { ...c, reference: 'LAMP' } : c)), connectivity: { ...project.connectivity, nets: project.connectivity.nets.map((n) => ({ ...n, name: 'D[0..3]' })) } };
    const { read: again, notes } = await back(odd);
    expect(groups(again.project)).toEqual(['LAMP1.2 R2.2']);
    expect(notes.map((n) => n.item)).toEqual(expect.arrayContaining(['LAMP', 'D[0..3]']));
  });
  it('makes ids that KiCad accepts and that stay the same', () => {
    expect(uuidFor('a')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect([uuidFor('a') === uuidFor('a'), uuidFor('a') === uuidFor('b')]).toEqual([true, false]);
    expect(new Set(Array.from({ length: 20_000 }, (_, i) => uuidFor(`wire ${i}`))).size).toBe(20_000);
  });
});
