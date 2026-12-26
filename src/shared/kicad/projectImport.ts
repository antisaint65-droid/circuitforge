import type { NetClass } from '../connectivity/model';
import { newId as makeId } from '../core/id';
import { err, ok, type Result } from '../core/result';
import { checkStrict } from '../core/schema';
import { mm } from '../core/units';
import { findCopperConflicts } from '../pcb/copper';
import { LIMIT_WORDS, type LimitKind } from '../pcb/profiles';
import type { Pcb } from '../pcb/model';
import { createProjectDocument, type ProjectDocument, projectDocumentSchema } from '../project/model';
import { validateProject } from '../validation/engine';
import { givePackagesByName, importBoard } from './boardImport';
import { type KicadFile, readKicadFile } from './interop';
import { findFile, importSchematic, ImportStop, sheetFileOf, type ImportedSchematic, type SchematicOptions, type SheetFile } from './schematicImport';
import { importNetlist } from './netlist';
import { ConversionError, type ConversionNote, all, one, textOf } from './tree';
import type { SExpr } from './sexpr';
import { readZip, ZIP_LIMITS } from './zip';

/**
 * From files to a new project. Everything here treats the files as untrusted:
 * they are parsed, never run, and nothing outside this function sees them until
 * the finished project has passed every check a saved project must pass.
 */
export const PROJECT_FILES = ['.kicad_pro', '.kicad_sch', '.kicad_pcb', '.kicad_sym', '.net'] as const;
export const PROJECT_LIMITS = { files: 600, fileBytes: ZIP_LIMITS.fileBytes, totalBytes: ZIP_LIMITS.totalBytes } as const;
/** The oldest formats read: KiCad 6.0. */
export const OLDEST = { schematic: 20211123, board: 20211014, symbol_library: 20211014 } as const;
/** The newest formats this was tested with. Newer ones are read with a warning. */
export const NEWEST_TESTED = { schematic: 20260629, board: 20260630, symbol_library: 20260629 } as const;

export interface SourceFile {
  /** With its folders, when they are known. */
  path: string;
  data: Uint8Array;
}
export interface KicadImport {
  project: ProjectDocument;
  notes: ConversionNote[];
  /** Exactly the files that were read, byte for byte. */
  originals: SourceFile[];
  /** KiCad's full name for each net that has one, such as "/Power/OUT". */
  netNames: Record<string, string>;
  counts: { sheets: number; parts: number; nets: number; tracks: number };
}
/** Either a finished import, or a question: which of several designs is meant. */
export type KicadReading = { kind: 'done'; result: KicadImport } | { kind: 'choose'; designs: string[] };

const wanted = (path: string) => PROJECT_FILES.some((e) => path.toLowerCase().endsWith(e)) && !/(^|\/)(__MACOSX|\.git)\//.test(path) && !/-backups\//.test(path);
const extension = (path: string) => PROJECT_FILES.find((e) => path.toLowerCase().endsWith(e));
const baseName = (path: string) => path.split('/').at(-1)!;
const stem = (path: string) => path.replace(/\.[^./]+$/, '');

export async function readKicadProject(files: readonly SourceFile[], now: number, design?: string, newId: (prefix: string) => string = makeId): Promise<Result<KicadReading>> {
  try {
    const gathered = await gather(files);
    if (!gathered.ok) return gathered;
    return build(gathered.value, now, design, newId);
  } catch (error) {
    if (error instanceof ImportStop) return err(error.message);
    if (error instanceof ConversionError) return err(`The files could not be read: ${error.message}.`);
    // A bug, or a file built to cause one. Either way nothing was kept.
    return err('The files could not be read, so nothing was imported.');
  }
}

async function gather(files: readonly SourceFile[]): Promise<Result<SourceFile[]>> {
  const found: SourceFile[] = [];
  for (const file of files) {
    if (file.path.toLowerCase().endsWith('.zip')) {
      const unpacked = await readZip(file.data, wanted);
      if (!unpacked.ok) return unpacked;
      found.push(...unpacked.value);
    } else if (wanted(file.path)) {
      if (file.data.length > PROJECT_LIMITS.fileBytes) return err(`${baseName(file.path)} is larger than ${PROJECT_LIMITS.fileBytes / 1024 / 1024} MB.`);
      found.push(file);
    } else if (/\.(sch|lib|pro|dcm)$/i.test(file.path)) return err(OLD);
    else return err(`${baseName(file.path)} is not a KiCad project file. Choose ${PROJECT_FILES.join(', ')} files, or a .zip of them.`);
  }
  if (found.length > PROJECT_LIMITS.files) return err(`Choose at most ${PROJECT_LIMITS.files} files.`);
  if (found.reduce((n, f) => n + f.data.length, 0) > PROJECT_LIMITS.totalBytes) return err(`The files are larger than ${PROJECT_LIMITS.totalBytes / 1024 / 1024} MB together.`);
  if (new Set(found.map((f) => f.path)).size !== found.length) return err('Two of the files have the same name. Put the project in a .zip instead, which keeps its folders.');
  return found.length ? ok(found) : err('There are no KiCad project files in there.');
}
const OLD = 'This is a KiCad 5 project. Open it in KiCad 6 or later, save it, and import it again.';

function build(files: readonly SourceFile[], now: number, design: string | undefined, newId: (prefix: string) => string): Result<KicadReading> {
  const text = (file: SourceFile) => new TextDecoder().decode(file.data);
  const notes: ConversionNote[] = [];
  const say = (level: ConversionNote['level'], item: string, message: string) => void notes.push({ level, item: item.slice(0, 120), message });
  const kinds = Map.groupBy(files, (f) => extension(f.path)!);

  const parsed = new Map<string, KicadFile>();
  const read = (file: SourceFile, kind: 'schematic' | 'board'): KicadFile => {
    const before = parsed.get(file.path);
    if (before) return before;
    const source = text(file);
    if (/^EESchema/.test(source)) throw new ImportStop(OLD);
    // KiCad 9 leaves out a bracket in pads and vias with teardrops. It reads its own mistake, so this does too.
    const result = readKicadFile(kind === 'board' ? source.replaceAll(')filter_ratio ', ') (filter_ratio ') : source);
    if (!result.ok) throw new ImportStop(`${baseName(file.path)}: ${result.error}.`.replace(/\.\.$/, '.'));
    if (result.value.kind !== kind) throw new ImportStop(`${baseName(file.path)} holds a ${result.value.kind.replace('_', ' ')}, not a ${kind}.`);
    const version = result.value.version;
    if (version === null || version < OLDEST[kind]) throw new ImportStop(`${baseName(file.path)} was saved by a version of KiCad before 6.0. Open it in KiCad 6 or later, save it, and import it again.`);
    if (version > NEWEST_TESTED[kind]) say('changed', baseName(file.path), 'It was saved by a newer KiCad than this app was tested with. Look over the result with care.');
    parsed.set(file.path, result.value);
    return result.value;
  };

  /** An old board does not stop a newer schematic from being used. */
  const boardOf = (file: SourceFile): SExpr[] | null => {
    const quick = /^\s*\(kicad_pcb\s+\(version\s+(\d+)\)/.exec(text(file).slice(0, 200))?.[1];
    if (!rootSchematic || quick === undefined || Number(quick) >= OLDEST.board) return read(file, 'board').root;
    say('refused', baseName(file.path), 'The board was saved by a version of KiCad before 6.0, so only the schematic was imported. Open the board in KiCad 6 or later, save it, and import again.');
    return null;
  };

  // ── Which design ──
  const projects = kinds.get('.kicad_pro') ?? [];
  const schematics = kinds.get('.kicad_sch') ?? [];
  const boards = kinds.get('.kicad_pcb') ?? [];
  const netlists = kinds.get('.net') ?? [];
  const roots = projects.filter((p) => [...schematics, ...boards].some((s) => stem(s.path) === stem(p.path)));
  if (design === undefined && roots.length > 1) return ok({ kind: 'choose', designs: roots.map((r) => r.path) });
  const chosen = design === undefined ? roots[0] : roots.find((r) => r.path === design);
  if (design !== undefined && !chosen) return err('That design is not among the files.');
  const base = chosen && stem(chosen.path);
  const rootSchematic = base === undefined ? findRoot(schematics, (f) => read(f, 'schematic').root) : schematics.find((s) => stem(s.path) === base);
  if (rootSchematic === 'several') return err('These schematic files do not lead to one first sheet. Choose the .kicad_pro file too, or a .zip of the project folder.');
  const board = base === undefined ? (rootSchematic ? boards.find((b) => stem(b.path) === stem(rootSchematic.path)) ?? (boards.length === 1 ? boards[0] : undefined) : boards.length === 1 ? boards[0] : undefined) : boards.find((b) => stem(b.path) === base);
  if (!rootSchematic && !board && netlists.length !== 1) {
    return err(kinds.has('.kicad_sym') && files.length === kinds.get('.kicad_sym')!.length ? 'These are symbol libraries. Import them in the Component Library.' : netlists.length > 1 ? 'Choose one netlist at a time.' : 'There is no schematic, board or netlist among the files.');
  }

  const settings = readSettings(chosen && text(chosen), say);
  const aliases = new Map(settings.busAliases);
  const name = baseName(stem((chosen ?? rootSchematic ?? board ?? netlists[0])!.path)).replace(/[_]+/g, ' ').slice(0, 100) || 'KiCad project';
  const doc = createProjectDocument({ name }, now);
  const netClassId = settings.classes[0]?.id ?? doc.connectivity.netClasses[0]!.id;
  const options: SchematicOptions = { now, newId, say, variables: settings.variables, busAliases: aliases, netClassId };

  // ── Schematic or netlist ──
  let design_: ImportedSchematic;
  const used = new Set<string>([chosen?.path ?? '']);
  if (rootSchematic) {
    const sheets: SheetFile[] = schematics.map((f) => lazySheet(f.path, () => read(f, 'schematic').root));
    for (const sheet of reachable(sheets, rootSchematic.path)) {
      used.add(sheet.path);
      for (const a of all(sheet.root, 'bus_alias')) aliases.set(textOf(a[1]) ?? '', (one(a, 'members') ?? []).slice(1).map((m) => textOf(m) ?? ''));
    }
    design_ = importSchematic(sheets, sheets.find((s) => s.path === rootSchematic.path)!, options);
  } else if (!board && netlists[0]) {
    used.add(netlists[0].path);
    design_ = importNetlist(text(netlists[0]), options);
  } else {
    design_ = { definitions: [], symbols: [], components: [], nets: [], sheets: structuredClone(doc.schematic.sheets), partByPath: new Map(), footprintOf: new Map(), offBoard: new Set(), netByName: new Map() };
    say('changed', 'Schematic', 'There was no schematic, so the parts and nets come from the board and nothing is drawn.');
  }

  // ── Board ──
  let pcb: Pcb = { ...doc.pcb, designRules: { ...doc.pcb.designRules, ...settings.rules } };
  let footprints: ProjectDocument['shapes']['footprints'] = [];
  const boardRoot = board && boardOf(board);
  if (board && boardRoot) {
    used.add(board.path);
    const result = importBoard(boardRoot, design_, options);
    footprints = result.footprints;
    if (result.pcb) pcb = { ...result.pcb, designRules: pcb.designRules };
  } else {
    givePackagesByName(design_);
    if (design_.footprintOf.size && !board) say('left_out', 'Footprints', 'Without the .kicad_pcb file, the footprints’ shapes are not known. Each part keeps the name of its footprint. Add the shapes in the Component Library before placing parts.');
  }

  // A part that is on the board belongs there, whatever its mark says.
  const placed = new Set(pcb.footprints.map((f) => f.componentId));
  for (const c of design_.components) {
    if (!design_.offBoard.has(c.id)) continue;
    if (placed.has(c.id)) say('changed', c.reference, 'It is marked as not for the board, but it is on the board. The mark was left out.');
    else c.offBoard = true;
  }

  // ── Net classes ──
  const { classes, classOf } = settings;
  const full = new Map([...design_.netByName].map(([fullName, id]) => [id, fullName]));
  for (const net of design_.nets) net.netClassId = classOf(full.get(net.id) ?? net.name) ?? netClassId;

  const netClasses = classes.length ? classes : doc.connectivity.netClasses;
  if (fitClasses(netClasses, design_.nets, pcb)) say('changed', 'Net classes', 'KiCad draws new tracks and vias at a net class’s size, and this app treats that size as the least allowed. Where the board already has smaller ones, the class now allows them.');
  // KiCad writes 0 for "no limit of its own". The least that any class allows says the same here.
  const least = (key: 'trackWidth' | 'clearance' | 'viaDrill') => Math.min(...netClasses.map((c) => c[key]));
  pcb = { ...pcb, designRules: { ...pcb.designRules, minTrackWidth: settings.rules.minTrackWidth ?? least('trackWidth'), minClearance: settings.rules.minClearance ?? least('clearance'), minViaDrill: settings.rules.minViaDrill ?? least('viaDrill') } };

  const drawn: ProjectDocument = {
    ...doc,
    description: `Imported from KiCad: ${baseName((chosen ?? rootSchematic ?? board ?? netlists[0])!.path)}`,
    definitions: design_.definitions,
    components: design_.components,
    connectivity: { ...doc.connectivity, nets: design_.nets, netClasses },
    schematic: { sheets: design_.sheets },
    pcb,
    shapes: { symbols: design_.symbols, footprints },
    designRules: settings.more.map(({ kind, minimum }) => ({ id: newId('rul'), createdAt: now, updatedAt: now, name: `${LIMIT_WORDS[kind].label} from KiCad`, kind, minimum, scope: 'board' as const, enabled: true })),
  };
  // The same two gates every saved project passes. Failing either is a fault in this importer, and nothing is kept.
  const shaped = checkStrict(projectDocumentSchema, drawn);
  if (!shaped.ok) return err(`The import did not produce a sound project (${shaped.error[0]}), so nothing was kept.`);
  const checks = validateProject(shaped.value);
  const broken = checks.findings.filter((f) => f.domain === 'integrity' && f.severity === 'error');
  if (broken.length || checks.failedRules.length) return err(`The import did not produce a sound project (${broken[0]?.message ?? 'a check could not run'}), so nothing was kept.`);

  const tight = findCopperConflicts(shaped.value).filter((c) => c.gap > 1).length;
  if (tight) say('changed', 'Checks', `${tight} gap${tight === 1 ? ' is' : 's are'} smaller than the net class asks for. KiCad may allow ${tight === 1 ? 'it' : 'them'} by a custom rule or a pad’s own setting, which are not read, so the checks here will list ${tight === 1 ? 'it' : 'them'}.`);
  const spare = files.filter((f) => !used.has(f.path) && !['.kicad_sym', '.net'].includes(extension(f.path)!) && (base === undefined || f.path.startsWith(`${base.split('/').slice(0, -1).join('/')}`)));
  if (spare.some((f) => extension(f.path) === '.kicad_sch')) say('left_out', 'Files', `Sheets that the design does not use were not read: ${spare.filter((f) => extension(f.path) === '.kicad_sch').slice(0, 5).map((f) => baseName(f.path)).join(', ')}.`);
  if (kinds.has('.kicad_sym')) say('left_out', 'Files', 'Symbol libraries beside the project were not read. The schematic holds its own copy of every symbol it uses. Import the libraries in the Component Library if you want them there.');
  if (rootSchematic && netlists.length) say('left_out', 'Files', 'The netlist was not read, because the schematic says the same and more.');
  return ok({
    kind: 'done',
    result: {
      project: shaped.value,
      notes: tidyNotes(notes),
      originals: files.filter((f) => used.has(f.path)).map((f) => ({ path: f.path, data: f.data })),
      netNames: Object.fromEntries([...full].filter(([id]) => shaped.value.connectivity.nets.some((n) => n.id === id))),
      counts: { sheets: drawn.schematic.sheets.length, parts: drawn.components.length, nets: drawn.connectivity.nets.length, tracks: pcb.tracks.length },
    },
  });
}

/** What was refused comes first, and one message is said once for everything it is about. */
function tidyNotes(notes: readonly ConversionNote[]): ConversionNote[] {
  const order = { refused: 0, left_out: 1, changed: 2 } as const;
  return [...Map.groupBy(notes, (n) => `${n.level} ${n.message}`).values()]
    .map((same) => {
      const items = [...new Set(same.map((n) => n.item))];
      return { ...same[0]!, item: items.slice(0, 3).join(', ') + (items.length > 3 ? ` and ${items.length - 3} more` : '') };
    })
    .sort((a, b) => order[a.level] - order[b.level]);
}

/**
 * KiCad draws new tracks and vias at a net class's size, and this app takes that
 * size as the least allowed. So no class may ask for more than what is already
 * on its nets, or a finished board would be full of errors it does not have.
 */
function fitClasses(classes: NetClass[], nets: ProjectDocument['connectivity']['nets'], pcb: Pcb): boolean {
  const classOf = new Map(nets.map((n) => [n.id, classes.find((c) => c.id === n.netClassId)]));
  let changed = false;
  const lower = (c: NetClass | undefined, key: 'trackWidth' | 'viaDiameter' | 'viaDrill', size: number) => {
    if (!c || size >= c[key]) return;
    c[key] = size;
    changed = true;
  };
  for (const t of pcb.tracks) lower(classOf.get(t.netId), 'trackWidth', t.width);
  for (const v of pcb.vias) {
    lower(classOf.get(v.netId), 'viaDiameter', v.diameter);
    lower(classOf.get(v.netId), 'viaDrill', v.drill);
  }
  return changed;
}

/** Sheets that no other sheet uses. One of them is the design. */
function findRoot(files: readonly SourceFile[], rootOf: (file: SourceFile) => SExpr[]): SourceFile | undefined | 'several' {
  if (files.length < 2) return files[0];
  const used = new Set(files.flatMap((f) => sheetFiles(rootOf(f)).flatMap((name) => findFile(files, f.path, name)?.path ?? [])));
  const roots = files.filter((f) => !used.has(f.path));
  return roots.length === 1 ? roots[0] : 'several';
}
const sheetFiles = (root: SExpr[]): string[] => all(root, 'sheet').map(sheetFileOf);

/** Sheets are parsed when first needed, so files that belong to another design cost nothing. */
const lazySheet = (path: string, read: () => SExpr[]): SheetFile => ({ path, get root() { return read(); } });
function reachable(files: readonly SheetFile[], start: string): SheetFile[] {
  const seen = new Map<string, SheetFile>();
  const visit = (file: SheetFile | null | undefined) => {
    if (!file || seen.has(file.path)) return;
    seen.set(file.path, file);
    for (const name of sheetFiles(file.root)) visit(findFile(files, file.path, name));
  };
  visit(files.find((f) => f.path === start));
  return [...seen.values()];
}

// ── Project settings ──────────────────────────────────────────────────────

interface Settings {
  variables: Map<string, string>;
  busAliases: Map<string, string[]>;
  classes: NetClass[];
  classOf: (net: string) => string | undefined;
  rules: Partial<Pcb['designRules']>;
  more: { kind: LimitKind; minimum: number }[];
}
/** The settings file is JSON written by anyone, so every value is looked at before it is used. */
/** Limits this app keeps as rules for the whole board. KiCad writes 0 for one that is not in use. */
const MORE_LIMITS: Partial<Record<LimitKind, string>> = { via_diameter: 'min_via_diameter', annular_ring: 'min_via_annular_width', hole_spacing: 'min_hole_to_hole', hole_clearance: 'min_hole_clearance' };

function readSettings(source: string | undefined, say: (level: ConversionNote['level'], item: string, message: string) => void): Settings {
  const none: Settings = { variables: new Map(), busAliases: new Map(), classes: [], classOf: () => undefined, rules: {}, more: [] };
  if (source === undefined) {
    say('changed', 'Project settings', 'There was no .kicad_pro file, so net classes and design rules are this app’s defaults.');
    return none;
  }
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch {
    say('left_out', 'Project settings', 'The .kicad_pro file is damaged and was not read. Net classes and design rules are this app’s defaults.');
    return none;
  }
  const at = (from: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((o, k) => (typeof o === 'object' && o !== null && Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined), from);
  const listAt = (from: unknown, ...keys: string[]): unknown[] => { const v = at(from, ...keys); return Array.isArray(v) ? v.slice(0, 5000) : []; };
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const length = (v: unknown) => (typeof v === 'number' && v > 0 && v < 1000 ? mm(v) : undefined);
  const pairs = (v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.entries(v).slice(0, 5000) : []);

  const classes: NetClass[] = [];
  const old = new Map<string, string>();
  const ids = new Map<string, string>();
  const sorted = listAt(data, 'net_settings', 'classes').sort((a, b) => Number(text(at(b, 'name')) === 'Default') - Number(text(at(a, 'name')) === 'Default'));
  for (const raw of sorted) {
    const name = text(at(raw, 'name'))?.trim();
    if (!name || ids.has(name) || classes.length >= 200) continue;
    const id = classes.length === 0 ? 'default' : `class-${classes.length}`;
    ids.set(name, id);
    const base = classes[0] ?? { trackWidth: mm(0.25), clearance: mm(0.2), viaDiameter: mm(0.6), viaDrill: mm(0.3) };
    classes.push({ id, name, trackWidth: length(at(raw, 'track_width')) ?? base.trackWidth, clearance: length(at(raw, 'clearance')) ?? base.clearance, viaDiameter: length(at(raw, 'via_diameter')) ?? base.viaDiameter, viaDrill: length(at(raw, 'via_drill')) ?? base.viaDrill });
    // KiCad 6 listed the nets of each class.
    for (const net of listAt(raw, 'nets')) if (typeof net === 'string') old.set(net, id);
  }
  const patterns = listAt(data, 'net_settings', 'netclass_patterns').flatMap((p) => { const [pattern, id] = [text(at(p, 'pattern')), ids.get(text(at(p, 'netclass')) ?? '')]; return pattern && id ? [{ pattern, id }] : []; });
  const assigned = new Map(pairs(at(data, 'net_settings', 'netclass_assignments')).flatMap(([net, names]) => { const id = ids.get(text(Array.isArray(names) ? names[0] : names) ?? ''); return id ? [[net, id] as const] : []; }));
  const rules = at(data, 'board', 'design_settings', 'rules');
  const [track, clearance, hole, edge] = ['min_track_width', 'min_clearance', 'min_through_hole_diameter', 'min_copper_edge_clearance'].map((k) => length(at(rules, k)));
  return {
    variables: new Map(pairs(at(data, 'text_variables')).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as const] : []))),
    busAliases: new Map(pairs(at(data, 'schematic', 'bus_aliases')).flatMap(([k, v]) => (Array.isArray(v) ? [[k, v.filter((m) => typeof m === 'string')] as const] : []))),
    classes,
    classOf: (net) => assigned.get(net) ?? old.get(net) ?? patterns.find((p) => matches(p.pattern, net))?.id,
    rules: { ...(track && { minTrackWidth: track }), ...(clearance && { minClearance: clearance }), ...(hole && { minViaDrill: hole }), ...(edge && { minEdgeClearance: edge }) },
    more: (Object.entries(MORE_LIMITS) as [LimitKind, string][]).flatMap(([kind, key]) => {
      const minimum = length(at(rules, key));
      return minimum ? [{ kind, minimum }] : [];
    }),
  };
}

/** KiCad's * and ?, matched without building a regular expression out of someone's file. */
export function matches(pattern: string, name: string): boolean {
  let [p, n, star, from] = [0, 0, -1, 0];
  while (n < name.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n]) && pattern[p] !== '*') {
      p++;
      n++;
    } else if (pattern[p] === '*') {
      star = p++;
      from = n;
    } else if (star >= 0) {
      p = star + 1;
      n = ++from;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}
