import { componentDefinitionSchema, type ComponentDefinition } from '../components/model';
import { isLibraryRef } from '../components/ownership';
import type { Provenance } from '../components/provenance';
import { err, ok, type Result } from '../core/result';
import { checkStrict, type Schema } from '../core/schema';
import { importFootprint } from '../kicad/footprintImport';
import { readKicadFile } from '../kicad/interop';
import { importSymbolLibrary } from '../kicad/symbolImport';
import type { ConversionNote } from '../kicad/tree';
import { type Footprint, footprintSchema, type SymbolShape, symbolSchema } from '../shapes/model';
import { type Category, categorySchema } from './categories';
import type { LibraryBundle, ModelFile } from './model';

/** CircuitForge's own library file: plain JSON, complete, and the only format that carries ratings and sources. */
const FILE_KIND = 'circuitforge-library';
const FILE_VERSION = 1;
export const LIBRARY_FILE_EXTENSION = '.cflib.json';

export const IMPORT_LIMITS = { fileBytes: 25 * 1024 * 1024, files: 500, parts: 20_000 } as const;
export const IMPORT_EXTENSIONS = ['.kicad_sym', '.kicad_mod', '.json'] as const;

export interface ImportFile {
  name: string;
  text: string;
}
export interface ImportedModel {
  sha256: string;
  name: string;
  /** Still only a claim: checked when the import is accepted. */
  base64: string;
}
/** What files contain, converted and well-formed. Nothing has been stored. */
export interface ImportBatch {
  parts: LibraryBundle[];
  /** Footprints that came by themselves. */
  footprints: Footprint[];
  categories: Category[];
  models: ImportedModel[];
  notes: ConversionNote[];
}

/** The last part of a path, with nothing that could mean a folder or break a line. */
export const safeFileName = (name: string): string => (name.split(/[\\/]/).at(-1) ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').slice(0, 120) || 'file';

/** Runs in a worker. A file that cannot be read becomes a note; the others carry on. */
export function readLibraryFiles(files: readonly ImportFile[], now: number): ImportBatch {
  const batch: ImportBatch = { parts: [], footprints: [], categories: [], models: [], notes: [] };
  if (files.length > IMPORT_LIMITS.files) {
    batch.notes.push({ level: 'refused', item: 'Files', message: `Choose at most ${IMPORT_LIMITS.files} files at once.` });
    return batch;
  }
  for (const file of files) {
    const name = safeFileName(file.name);
    const refuse = (message: string) => batch.notes.push({ level: 'refused', item: name, message });
    if (file.text.length > IMPORT_LIMITS.fileBytes) refuse(`Larger than ${IMPORT_LIMITS.fileBytes / 1024 / 1024} MB.`);
    else if (!IMPORT_EXTENSIONS.some((e) => name.toLowerCase().endsWith(e))) refuse(`Only ${IMPORT_EXTENSIONS.join(', ')} files can be imported.`);
    else {
      try {
        if (name.toLowerCase().endsWith('.json')) readOwnFile(file.text, batch, refuse);
        else readKicad(file.text, name, now, batch, refuse);
      } catch {
        // A bug or a file built to cause one. Either way, nothing from it is kept.
        refuse('The file could not be read.');
      }
    }
  }
  if (batch.parts.length + batch.footprints.length > IMPORT_LIMITS.parts) {
    return { parts: [], footprints: [], categories: [], models: [], notes: [{ level: 'refused', item: 'Files', message: `More than ${IMPORT_LIMITS.parts} parts at once. Import them in smaller groups.` }] };
  }
  return batch;
}

function readKicad(text: string, name: string, now: number, batch: ImportBatch, refuse: (message: string) => void): void {
  if (/^EESchema-LIBRARY/.test(text)) return void refuse('This is a KiCad 5 library. Open it in KiCad 6 or later and save it, then import it again.');
  const file = readKicadFile(text);
  if (!file.ok) return void refuse(file.error);
  const { kind, root } = file.value;
  if (kind === 'symbol_library') {
    const found = importSymbolLibrary(root, name, now);
    batch.notes.push(...found.notes);
    for (const part of found.parts) batch.parts.push({ ...part, footprints: [] });
    if (!found.parts.length && !found.notes.length) refuse('The library is empty.');
  } else if (kind === 'footprint') {
    const found = importFootprint(root, name, now);
    batch.notes.push(...found.notes);
    if (found.footprint) batch.footprints.push(found.footprint);
  } else {
    refuse(`This is a KiCad ${kind}, not a library. Import whole projects from the Projects screen.`);
  }
}

function readOwnFile(text: string, batch: ImportBatch, refuse: (message: string) => void): void {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return void refuse('This is not a CircuitForge library file.');
  }
  if (typeof data !== 'object' || data === null || data.kind !== FILE_KIND) return void refuse('This is not a CircuitForge library file.');
  if (typeof data.formatVersion !== 'number' || data.formatVersion > FILE_VERSION) return void refuse('This was made with a newer version of CircuitForge. Update the app to read it.');
  const listOf = (key: string) => (Array.isArray(data[key]) ? (data[key] as unknown[]) : []);
  const read = <T>(schema: Schema<T>, raw: unknown, what: string): T | null => {
    const checked = checkStrict(schema, raw);
    if (checked.ok) return checked.value;
    const name = (raw as { name?: unknown } | null)?.name;
    batch.notes.push({ level: 'refused', item: typeof name === 'string' ? name.slice(0, 80) : what, message: `Damaged: ${checked.error[0]}.` });
    return null;
  };
  for (const raw of listOf('categories')) {
    const category = read(categorySchema, raw, 'A category');
    if (!category) continue;
    if (/^[a-z0-9-]{3,64}$/.test(category.id) && category.name.trim()) batch.categories.push({ ...category, source: 'imported' });
    else batch.notes.push({ level: 'refused', item: category.name.slice(0, 80) || 'A category', message: 'Damaged: it has no valid id or name.' });
  }
  for (const raw of listOf('footprints')) {
    const footprint = read(footprintSchema, raw, 'A footprint');
    if (footprint) batch.footprints.push(claimedShape(footprint));
  }
  for (const raw of listOf('parts')) {
    const entry = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const definition = read(componentDefinitionSchema, entry.definition, 'A part');
    if (!definition) continue;
    const shapes = <T>(schema: Schema<T>, value: unknown) => (Array.isArray(value) ? value : []).map((s: unknown) => read(schema, s, definition.name));
    const [symbols, footprints] = [shapes(symbolSchema, entry.symbols), shapes(footprintSchema, entry.footprints)];
    if ([...symbols, ...footprints].includes(null)) {
      batch.notes.push({ level: 'refused', item: definition.name, message: 'Not imported, because one of its shapes is damaged.' });
      continue;
    }
    batch.parts.push(claimed({ definition, symbols: symbols as SymbolShape[], footprints: footprints as Footprint[] }));
  }
  for (const raw of listOf('models')) {
    const m = raw as Partial<ImportedModel> | null;
    if (typeof m?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256) && typeof m.name === 'string' && typeof m.base64 === 'string') {
      batch.models.push({ sha256: m.sha256, name: safeFileName(m.name), base64: m.base64 });
    } else batch.notes.push({ level: 'refused', item: 'A 3D model', message: 'Damaged, so it was left out.' });
  }
}

/** A check recorded in a file is that file's word. Only checks made in this library count here. */
const asClaim = (source: Provenance): Provenance => (source.check ? { ...source, check: { ...source.check, where: 'elsewhere' } } : source);
const claimedShape = <T extends SymbolShape | Footprint>(shape: T): T => ({
  ...shape,
  source: shape.source === 'kicad' ? 'kicad' : 'imported',
  ...(shape.provenance && { provenance: asClaim(shape.provenance) }),
});

export function mapSources(d: ComponentDefinition, change: (source: Provenance) => Provenance): ComponentDefinition {
  return {
    ...d,
    ...(d.provenance && {
      provenance: {
        ...(d.provenance.identity && { identity: change(d.provenance.identity) }),
        ...(d.provenance.pins && { pins: change(d.provenance.pins) }),
      },
    }),
    ...(d.characteristics && { characteristics: d.characteristics.map((c) => ({ ...c, provenance: change(c.provenance) })) }),
    ...(d.packages && {
      packages: d.packages.map((p) => ({
        ...p,
        ...(p.body && { body: { ...p.body, provenance: change(p.body.provenance) } }),
        ...(p.models && { models: p.models.map((m) => ({ ...m, provenance: change(m.provenance) })) }),
      })),
    }),
  };
}

/** How a part looks once it has come from a file. Applied to both sides when asking "is this the same part?". */
export const claimed = ({ definition, symbols, footprints }: LibraryBundle): LibraryBundle => ({
  definition: { ...mapSources(definition, asClaim), source: definition.source === 'kicad' ? 'kicad' : 'imported' },
  symbols: symbols.map(claimedShape),
  footprints: footprints.map(claimedShape),
});

export function writeLibraryFile(
  content: { parts: readonly LibraryBundle[]; categories: readonly Category[]; models: readonly ModelFile[] },
  now: number,
): { text: string; notes: ConversionNote[] } {
  const notes: ConversionNote[] = [];
  const used = new Set(content.parts.map((p) => p.definition.categoryId));
  const categories = content.categories.filter((c) => c.source !== 'builtin' && (used.has(c.id) || content.categories.some((child) => child.parentId === c.id && used.has(child.id))));
  // The finished file has to stay small enough to be read back in.
  let room = IMPORT_LIMITS.fileBytes * 0.7;
  const models = content.models.flatMap((m) => {
    const base64 = toBase64(m.data);
    room -= base64.length;
    if (room >= 0) return [{ sha256: m.sha256, name: m.name, base64 }];
    notes.push({ level: 'left_out', item: m.name, message: 'Left out, because the file would be too large to import again. Export fewer parts at once.' });
    return [];
  });
  const text = JSON.stringify({ kind: FILE_KIND, formatVersion: FILE_VERSION, exportedAt: new Date(now).toISOString(), categories, parts: content.parts, models }, null, 1);
  return { text, notes };
}

export function toBase64(data: Uint8Array): string {
  let text = '';
  for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(text);
}
export function fromBase64(text: string): Result<Uint8Array> {
  try {
    return ok(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return err('The data is damaged.');
  }
}

/** Fits footprints that came beside symbols onto the parts that name them: "Package_SO:SOIC-8" finds SOIC-8. */
export function linkFootprints(parts: readonly LibraryBundle[], available: readonly Footprint[]): LibraryBundle[] {
  const byName = Map.groupBy(available, (f) => f.name);
  return parts.map((part) => {
    const added = new Map(part.footprints.map((f) => [f.id, f]));
    const packages = part.definition.packages?.map((p) => {
      const wanted = p.footprintRef === undefined || isLibraryRef(p.footprintRef) ? undefined : byName.get(p.footprintRef.split(':').at(-1)!);
      // Two footprints with one name: choosing would be a guess.
      if (wanted?.length !== 1) return p;
      added.set(wanted[0]!.id, wanted[0]!);
      return { ...p, footprintRef: wanted[0]!.id };
    });
    if (!packages) return part;
    const { footprintRef } = packages[0]!;
    return { ...part, footprints: [...added.values()], definition: { ...part.definition, packages, ...(footprintRef !== undefined && { footprintRef }) } };
  });
}
