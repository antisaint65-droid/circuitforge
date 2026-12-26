import { create } from 'zustand';
import type { ComponentDefinition } from '../components/model';
import { isLibraryRef, shapeBase, shapeRef } from '../components/ownership';
import { newId } from '../core/id';
import { deepFreeze, sameData } from '../core/immutable';
import { err, ok, type Result } from '../core/result';
import type { ConversionNote } from '../kicad/tree';
import type { Footprint, SymbolShape } from '../shapes/model';
import type { ValidationReport } from '../validation/model';
import { BUILTIN_PARTS, BUILTIN_PUBLISHED_AT } from './builtin';
import { broadCategory, BUILTIN_CATEGORIES, type Category } from './categories';
import { type Duplicate, duplicateFinder } from './duplicates';
import { claimed, fromBase64, type ImportBatch, type ImportFile, linkFootprints, safeFileName, writeLibraryFile } from './exchange';
import { type ComponentEntry, type ComponentSummary, LIBRARY_SCHEMA_VERSION, type LibraryBundle, type ModelFile, type PartDraft, type ShapeSummary, summarizeComponent, summarizeShape } from './model';
import { inspectModel, type ModelInfo } from './model3d';
import type { DraftInfo, LibraryChange, LibraryRepository } from './repository';
import { validateFootprint, validatePart } from './rules';
import { type LibraryFilters, type LibraryResults, searchLibrary } from './search';

export interface LibraryState {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** The newest version of every part, built in and stored. */
  components: readonly ComponentSummary[];
  shapes: readonly ShapeSummary[];
  categories: readonly Category[];
  drafts: readonly DraftInfo[];
  unreadable: number;
}

/** What every studio may ask. Answers are frozen; a project gets its own copy when a part is added. */
export interface LibraryReader {
  /** Loads the index the first time. Safe to call often. */
  start(): Promise<void>;
  search(query: string, filters?: LibraryFilters): LibraryResults;
  /** A part with exactly the symbols and footprints it names. Pass it to `component.add`. */
  bundle(id: string, version?: number): Promise<LibraryBundle | null>;
  versions(id: string): Promise<readonly ComponentEntry[]>;
  model(sha256: string): Promise<ModelFile | null>;
}

export interface ImportItem {
  key: string;
  bundle: LibraryBundle;
  report: ValidationReport;
  duplicates: Duplicate[];
  /** `same`: already here, unchanged. `refused`: has errors, so it cannot be added. */
  status: 'new' | 'same' | 'refused';
}
export interface ImportPlan {
  parts: ImportItem[];
  footprints: { key: string; footprint: Footprint; report: ValidationReport; status: 'new' | 'refused' }[];
  categories: Category[];
  models: ModelFile[];
  notes: ConversionNote[];
}

interface SettledIds {
  parts: Set<string>;
  shapes: Map<string, { from: SymbolShape | Footprint; to: SymbolShape | Footprint }[]>;
}

const SAVE_FAILED = 'It could not be saved. Free some space on this device, then try again.';
const MOVED_ON = 'This part was changed in another tab. Your draft is safe. Make a copy, or open the newest version and edit that.';

const builtinPart = (id: string, version?: number) => BUILTIN_PARTS.findLast((p) => p.definition.id === id && (version === undefined || p.definition.version === version));
const latestBuiltins = [...new Map(BUILTIN_PARTS.map((p) => [p.definition.id, p.definition])).values()].map((d) => summarizeComponent(d, BUILTIN_PUBLISHED_AT));
const uniqueShapes = <T extends SymbolShape | Footprint>(shapes: readonly T[]) => [...new Map(shapes.map((s) => [s.id, s])).values()];
const BUILTIN_SYMBOLS = uniqueShapes(BUILTIN_PARTS.flatMap((p) => p.symbols));
const BUILTIN_FOOTPRINTS = uniqueShapes(BUILTIN_PARTS.flatMap((p) => p.footprints));
const builtinShapes = [
  ...BUILTIN_SYMBOLS.map((s) => summarizeShape('symbol', s, BUILTIN_PUBLISHED_AT)),
  ...BUILTIN_FOOTPRINTS.map((f) => summarizeShape('footprint', f, BUILTIN_PUBLISHED_AT)),
];
export const isBuiltin = (id: string): boolean => builtinPart(id) !== undefined;

/** Content alone, for asking whether a shape or part really changed. */
const content = <T extends { id: string; version: number }>({ id: _id, version: _version, ...rest }: T) => rest;

export function createComponentLibrary(
  repository: LibraryRepository,
  readFiles: (files: readonly ImportFile[]) => Promise<ImportBatch>,
  now: () => number = Date.now,
) {
  const store = create<LibraryState>()(() => ({ status: 'idle', components: latestBuiltins, shapes: builtinShapes, categories: BUILTIN_CATEGORIES, drafts: [], unreadable: 0 }));
  let loading: Promise<void> | null = null;

  const load = async () => {
    if (store.getState().status === 'idle') store.setState({ status: 'loading' });
    try {
      const index = await repository.loadIndex();
      store.setState({
        status: 'ready',
        components: [...latestBuiltins, ...index.components],
        shapes: [...builtinShapes, ...index.shapes],
        categories: [...BUILTIN_CATEGORIES, ...index.categories],
        drafts: index.drafts,
        unreadable: index.unreadable,
      });
    } catch {
      loading = null;
      store.setState({ status: 'failed' });
    }
  };
  const latest = (id: string) => store.getState().components.find((c) => c.id === id);

  const shapesFor = async (d: ComponentDefinition): Promise<Pick<LibraryBundle, 'symbols' | 'footprints'>> => {
    const symbolRefs = [...new Set((d.symbols ?? []).map((s) => s.ref))].filter(isLibraryRef);
    const footprintRefs = [...new Set((d.packages ?? []).flatMap((p) => p.footprintRef ?? []))].filter(isLibraryRef);
    const stored = await repository.shapes(symbolRefs.filter((r) => !BUILTIN_SYMBOLS.some((s) => s.id === r)), footprintRefs.filter((r) => !BUILTIN_FOOTPRINTS.some((f) => f.id === r)));
    return {
      symbols: symbolRefs.flatMap((r) => [...BUILTIN_SYMBOLS, ...stored.symbols].find((s) => s.id === r) ?? []),
      footprints: footprintRefs.flatMap((r) => [...BUILTIN_FOOTPRINTS, ...stored.footprints].find((f) => f.id === r) ?? []),
    };
  };
  const latestShape = (kind: ShapeSummary['kind'], ref: string) => store.getState().shapes.find((s) => s.kind === kind && s.base === shapeBase(ref))?.version ?? 0;

  /** Runs a write, reloads the index, and turns a storage failure into words. */
  const write = async (change: LibraryChange): Promise<Result<void>> => {
    try {
      const done = await repository.commit(change);
      await load();
      return done.ok ? done : err(MOVED_ON);
    } catch (error) {
      return err(error instanceof Error && error.name === 'InvalidLibraryError' ? error.message : SAVE_FAILED);
    }
  };

  const reader: LibraryReader = {
    start: () => (loading ??= load()),
    search: (query, filters = {}) => searchLibrary(store.getState().components, query, filters, store.getState().categories),
    async bundle(id, version) {
      const builtin = builtinPart(id, version);
      if (builtin) return { definition: builtin.definition, symbols: builtin.symbols, footprints: builtin.footprints };
      await reader.start();
      const wanted = version ?? latest(id)?.version;
      const entry = wanted === undefined ? null : await repository.component(id, wanted);
      return entry && deepFreeze({ definition: entry.definition, ...(await shapesFor(entry.definition)) });
    },
    async versions(id) {
      const builtin = BUILTIN_PARTS.filter((p) => p.definition.id === id);
      if (builtin.length) return builtin.map((p) => ({ schemaVersion: LIBRARY_SCHEMA_VERSION, publishedAt: BUILTIN_PUBLISHED_AT, note: p.note, definition: p.definition }));
      return deepFreeze(await repository.versions(id));
    },
    model: (sha256) => repository.model(sha256),
  };

  const finished = (draft: PartDraft): LibraryBundle => {
    const { definition: d } = draft;
    const { symbolRef: _symbol, footprintRef: _footprint, ...rest } = d;
    const [firstSymbol, firstPackage] = [d.symbols?.[0]?.ref, d.packages?.[0]?.footprintRef];
    return {
      // The first symbol and package are the defaults, so the short names always follow them.
      definition: { ...rest, category: broadCategory(d.categoryId, store.getState().categories), ...(firstSymbol !== undefined && { symbolRef: firstSymbol }), ...(firstPackage !== undefined && { footprintRef: firstPackage }) },
      symbols: draft.symbols.filter((s) => d.symbols?.some((x) => x.ref === s.id)),
      footprints: draft.footprints.filter((f) => d.packages?.some((p) => p.footprintRef === f.id)),
    };
  };
  const checkBundle = (bundle: LibraryBundle, categories = store.getState().categories, modelFiles?: ReadonlySet<string>) => validatePart({ ...bundle, categories, ...(modelFiles && { modelFiles }) });

  const library = {
    ...reader,
    store,
    refresh: load,
    check: checkBundle,
    /** A draft as it would be published, and what the checks say about it. */
    checkDraft: (draft: PartDraft) => checkBundle(finished(draft)),
    duplicatesOf: (definition: ComponentDefinition) => duplicateFinder(store.getState().components)(summarizeComponent(definition, 0)),

    // --- Making and editing ---

    /** `edit` leads to the next version of the same part. `copy` leads to a new part of your own. */
    async startDraft(from?: { id: string; version?: number; as: 'edit' | 'copy' }): Promise<Result<string>> {
      const at = now();
      const base = { schemaVersion: LIBRARY_SCHEMA_VERSION, id: newId('dft'), createdAt: at, updatedAt: at };
      let draft: PartDraft = {
        ...base,
        definition: { id: newId('lib'), version: 1, name: '', description: '', category: 'other', referencePrefix: 'U', pins: [], source: 'user', specifications: [] },
        symbols: [],
        footprints: [],
      };
      if (from) {
        const source = await reader.bundle(from.id, from.version);
        if (!source) return err('That part is no longer in the library.');
        if (from.as === 'edit' && isBuiltin(from.id)) return err('Built-in parts cannot be edited. Make your own copy instead.');
        const origin = { id: source.definition.id, version: source.definition.version };
        const copy = structuredClone(source);
        draft =
          from.as === 'edit'
            ? { ...base, basedOn: { id: from.id, version: latest(from.id)!.version }, ...copy }
            : { ...base, copiedFrom: origin, ...copy, definition: { ...copy.definition, id: newId('lib'), version: 1, name: `${copy.definition.name} (copy)`, source: 'user' } };
      }
      try {
        await repository.saveDraft(draft);
      } catch {
        return err(SAVE_FAILED);
      }
      await load();
      return ok(draft.id);
    },
    draft: (id: string) => repository.draft(id),
    async saveDraft(draft: PartDraft): Promise<Result<PartDraft>> {
      const next = { ...draft, updatedAt: now() };
      try {
        await repository.saveDraft(next);
      } catch (error) {
        return err(error instanceof Error && error.name === 'InvalidLibraryError' ? error.message : SAVE_FAILED);
      }
      const { id, updatedAt, basedOn, definition } = next;
      store.setState((s) => ({ drafts: [{ id, name: definition.name, updatedAt, ...(basedOn && { basedOn }) }, ...s.drafts.filter((d) => d.id !== id)] }));
      return ok(next);
    },
    async discardDraft(id: string): Promise<Result<void>> {
      try {
        await repository.removeDraft(id);
      } catch {
        return err(SAVE_FAILED);
      }
      store.setState((s) => ({ drafts: s.drafts.filter((d) => d.id !== id) }));
      return ok(undefined);
    },

    /** Makes a draft a permanent version. Refused if the checks find errors. */
    async publish(draft: PartDraft, note: string): Promise<Result<{ id: string; version: number }>> {
      const bundle = finished(draft);
      const { definition } = bundle;
      if (isBuiltin(definition.id)) return err('Built-in parts cannot be edited. Make your own copy instead.');
      const report = checkBundle(bundle);
      if (report.counts.error || report.failedRules.length) return err(`Fix the ${report.counts.error === 1 ? 'error' : 'errors'} below first.`);
      if (draft.basedOn) {
        const before = await reader.bundle(draft.basedOn.id, draft.basedOn.version);
        if (before && sameData(content(before.definition), content(definition)) && sameData(before.symbols, bundle.symbols) && sameData(before.footprints, bundle.footprints)) return err('Nothing has changed since the last version.');
      }
      // A shape that was edited becomes its own next version. An untouched one is simply named again.
      const renamed = new Map<string, string>();
      const settle = <T extends SymbolShape | Footprint>(kind: ShapeSummary['kind'], shapes: readonly T[], known: readonly T[]): T[] =>
        shapes.flatMap((shape) => {
          const same = known.find((k) => k.id === shape.id);
          if (same && sameData(content(same), content(shape))) return [];
          const version = latestShape(kind, shape.id) + 1;
          const id = shapeRef(shapeBase(shape.id), version);
          renamed.set(shape.id, id);
          return [{ ...shape, id, version, source: shape.source === 'builtin' ? 'user' : shape.source }];
        });
      const stored = await shapesFor(definition);
      // A changed built-in shape cannot take the built-in's name.
      const freed = <T extends SymbolShape | Footprint>(shapes: readonly T[], known: readonly T[], builtins: readonly T[], prefix: string) =>
        shapes.map((shape) => {
          const same = known.find((k) => k.id === shape.id);
          if (!builtins.some((b) => b.id === shape.id) || (same && sameData(same, shape))) return shape;
          const id = shapeRef(newId(prefix), 1);
          renamed.set(shape.id, id);
          return { ...shape, id };
        });
      const symbols = settle('symbol', freed(bundle.symbols, stored.symbols, BUILTIN_SYMBOLS, 'sym'), stored.symbols);
      const footprints = settle('footprint', freed(bundle.footprints, stored.footprints, BUILTIN_FOOTPRINTS, 'fp'), stored.footprints);
      const follow = (ref: string): string => {
        const once = renamed.get(ref) ?? ref;
        return renamed.get(once) ?? once;
      };
      const version = (draft.basedOn?.version ?? 0) + 1;
      const entry: ComponentEntry = {
        schemaVersion: LIBRARY_SCHEMA_VERSION,
        publishedAt: now(),
        note: note.trim() || (draft.basedOn ? 'Edited' : 'First version'),
        definition: {
          ...definition,
          version,
          ...(definition.symbolRef !== undefined && { symbolRef: follow(definition.symbolRef) }),
          ...(definition.footprintRef !== undefined && { footprintRef: follow(definition.footprintRef) }),
          ...(definition.symbols && { symbols: definition.symbols.map((s) => ({ ...s, ref: follow(s.ref) })) }),
          ...(definition.packages && { packages: definition.packages.map((p) => (p.footprintRef === undefined ? p : { ...p, footprintRef: follow(p.footprintRef) })) }),
        },
        ...(draft.copiedFrom && { copiedFrom: draft.copiedFrom }),
      };
      const done = await write({ components: [{ entry, after: draft.basedOn?.version ?? null }], symbols, footprints, finishDraft: draft.id });
      return done.ok ? ok({ id: definition.id, version }) : done;
    },

    async remove(id: string): Promise<Result<void>> {
      if (isBuiltin(id)) return err('Built-in parts cannot be deleted.');
      try {
        await repository.removeComponent(id);
      } catch (error) {
        return err(error instanceof Error && error.name === 'InvalidLibraryError' ? error.message : SAVE_FAILED);
      }
      await load();
      return ok(undefined);
    },
    async removeShape(kind: ShapeSummary['kind'], base: string): Promise<Result<void>> {
      if (builtinShapes.some((s) => s.kind === kind && s.base === base)) return err('Built-in shapes cannot be deleted.');
      const done = await repository.removeShape(kind, base).catch(() => err(SAVE_FAILED));
      if (done.ok) await load();
      return done;
    },
    /** The newest version of a shape, to use in another part. */
    async shape(kind: ShapeSummary['kind'], base: string): Promise<SymbolShape | Footprint | null> {
      const ref = shapeRef(base, latestShape(kind, base));
      const builtin = (kind === 'symbol' ? BUILTIN_SYMBOLS : BUILTIN_FOOTPRINTS).find((s) => s.id === ref);
      if (builtin) return builtin;
      const { symbols, footprints } = await repository.shapes(kind === 'symbol' ? [ref] : [], kind === 'footprint' ? [ref] : []);
      return symbols[0] ?? footprints[0] ?? null;
    },

    async addCategory(input: { name: string; prefix: string; parentId?: string }): Promise<Result<string>> {
      const name = input.name.trim();
      if (!name) return err('A category needs a name.');
      if (!/^[A-Za-z]{1,4}$/.test(input.prefix.trim())) return err('Use one to four letters, such as R or U.');
      if (store.getState().categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) return err(`There is already a category called ${name}.`);
      const category: Category = { id: newId('cat'), name, prefix: input.prefix.trim(), source: 'user', ...(input.parentId && { parentId: input.parentId }) };
      const done = await write({ categories: [category] });
      return done.ok ? ok(category.id) : done;
    },
    async removeCategory(id: string): Promise<Result<void>> {
      const { categories, components } = store.getState();
      if (BUILTIN_CATEGORIES.some((c) => c.id === id)) return err('Built-in categories cannot be deleted.');
      if (components.some((c) => c.categoryId === id) || categories.some((c) => c.parentId === id)) return err('This category is in use. Move what is in it first.');
      await repository.removeCategory(id).catch(() => undefined);
      await load();
      return ok(undefined);
    },

    // --- 3D files ---

    /** Checks a file and stores it under its hash. The same file is stored once. */
    async addModel(name: string, data: Uint8Array): Promise<Result<{ sha256: string; name: string; info: ModelInfo }>> {
      const safe = safeFileName(name);
      const info = inspectModel(data, safe);
      if (!info.ok) return info;
      const sha256 = await hashOf(data);
      try {
        await repository.addModel({ schemaVersion: LIBRARY_SCHEMA_VERSION, sha256, name: safe, format: info.value.format, size: data.byteLength, addedAt: now(), data });
      } catch {
        return err(SAVE_FAILED);
      }
      return ok({ sha256, name: safe, info: info.value });
    },

    // --- Import and export ---

    /** Reads, converts and checks files. Stores nothing. */
    async planImport(files: readonly ImportFile[]): Promise<ImportPlan> {
      await reader.start();
      const batch = await readFiles(files);
      const notes = [...batch.notes];
      const { shapes, categories: known, components } = store.getState();
      const wanted = new Set(batch.parts.flatMap((p) => (p.definition.packages ?? []).flatMap((k) => (k.footprintRef && !isLibraryRef(k.footprintRef) ? [k.footprintRef.split(':').at(-1)!] : []))));
      const here = new Set(batch.footprints.map((f) => f.name));
      const owned: Footprint[] = [];
      for (const s of shapes) {
        if (s.kind !== 'footprint' || !wanted.has(s.name) || here.has(s.name)) continue;
        const shape = await library.shape('footprint', s.base);
        if (shape) owned.push(shape as Footprint);
      }
      const categories = batch.categories.filter((c) => !known.some((k) => k.id === c.id));
      const models: ModelFile[] = [];
      for (const m of batch.models) {
        const data = fromBase64(m.base64);
        const info = data.ok ? inspectModel(data.value, m.name) : data;
        if (data.ok && info.ok && (await hashOf(data.value)) === m.sha256) {
          models.push({ schemaVersion: LIBRARY_SCHEMA_VERSION, sha256: m.sha256, name: m.name, format: info.value.format, size: data.value.byteLength, addedAt: now(), data: data.value });
        } else notes.push({ level: 'refused', item: m.name, message: info.ok ? 'The 3D file does not match its fingerprint, so it was left out.' : info.error });
      }
      const files3d = new Set(models.map((m) => m.sha256));
      const findDuplicates = duplicateFinder(components);
      const settled: SettledIds = { parts: new Set(), shapes: new Map() };
      const parts: ImportItem[] = [];
      for (const [i, incoming] of linkFootprints(batch.parts, [...batch.footprints, ...owned]).entries()) {
        const { bundle, same } = await settleIds(incoming, settled);
        const report = checkBundle(bundle, [...known, ...categories]);
        const missing = (bundle.definition.packages ?? []).flatMap((p) => p.models ?? []).filter((m) => m.sha256 && !files3d.has(m.sha256));
        for (const m of missing) if (!(await repository.model(m.sha256!))) notes.push({ level: 'left_out', item: bundle.definition.name, message: `The 3D file "${m.name}" did not come with the part.` });
        parts.push({
          key: `part-${i}`,
          bundle,
          report,
          duplicates: same ? [] : findDuplicates(summarizeComponent(bundle.definition, 0)),
          status: same ? 'same' : report.counts.error || report.failedRules.length ? 'refused' : 'new',
        });
      }
      return {
        parts,
        footprints: batch.footprints.map((footprint, i) => {
          const report = validateFootprint(footprint);
          return { key: `footprint-${i}`, footprint, report, status: report.counts.error || report.failedRules.length ? 'refused' : 'new' };
        }),
        categories,
        models,
        notes,
      };
    },

    /** Stores the chosen items in one step. Items with errors can never be chosen. `categoryId` is for parts that came without a category. */
    async acceptImport(plan: ImportPlan, chosen: ReadonlySet<string>, categoryId?: string): Promise<Result<{ parts: number; footprints: number }>> {
      const parts = plan.parts.filter((p) => p.status === 'new' && chosen.has(p.key));
      const alone = plan.footprints.filter((f) => f.status === 'new' && chosen.has(f.key)).map((f) => f.footprint);
      if (!parts.length && !alone.length) return err('Choose at least one item.');
      const { shapes } = store.getState();
      const isNew = (kind: ShapeSummary['kind']) => (s: SymbolShape | Footprint) => !shapes.some((x) => x.kind === kind && x.base === shapeBase(s.id) && x.version >= s.version);
      const symbols = uniqueShapes(parts.flatMap((p) => p.bundle.symbols)).filter(isNew('symbol'));
      const footprints = uniqueShapes([...parts.flatMap((p) => p.bundle.footprints), ...alone]).filter(isNew('footprint'));
      const withCategory = (d: ComponentDefinition): ComponentDefinition => {
        const id = d.categoryId ?? categoryId;
        return { ...d, ...(id !== undefined && { categoryId: id }), category: broadCategory(id, [...store.getState().categories, ...plan.categories]) };
      };
      const usedCategories = new Set(parts.map((p) => p.bundle.definition.categoryId));
      const usedFiles = new Set(parts.flatMap((p) => (p.bundle.definition.packages ?? []).flatMap((k) => (k.models ?? []).map((m) => m.sha256))));
      const done = await write({
        components: parts.map(({ bundle: { definition } }) => ({
          entry: {
            schemaVersion: LIBRARY_SCHEMA_VERSION,
            publishedAt: now(),
            note: `Imported from ${definition.source === 'kicad' ? 'KiCad' : 'a library file'}`,
            definition: withCategory(definition),
          },
          after: null,
        })),
        symbols,
        footprints,
        categories: plan.categories.filter((c) => usedCategories.has(c.id) || plan.categories.some((x) => x.parentId === c.id && usedCategories.has(x.id))),
        models: plan.models.filter((m) => usedFiles.has(m.sha256)),
      });
      return done.ok ? ok({ parts: parts.length, footprints: alone.length }) : done;
    },

    /** The newest version of each part, with its shapes, categories and 3D files. */
    async exportParts(ids: readonly string[]): Promise<{ text: string; notes: ConversionNote[]; parts: LibraryBundle[] }> {
      const parts = (await Promise.all(ids.map((id) => reader.bundle(id)))).filter((b) => b !== null);
      const hashes = new Set(parts.flatMap((p) => (p.definition.packages ?? []).flatMap((k) => (k.models ?? []).flatMap((m) => m.sha256 ?? []))));
      const models = (await Promise.all([...hashes].map((h) => repository.model(h)))).filter((m) => m !== null);
      return { ...writeLibraryFile({ parts, categories: store.getState().categories, models }, now()), parts };
    },
  };

  /**
   * Keeps an incoming part's ids when they are free. When they are taken, the
   * part is either the very one already here, or gets ids of its own. An import
   * never adds a version to a part you have.
   */
  async function settleIds(incoming: LibraryBundle, settled: SettledIds): Promise<{ bundle: LibraryBundle; same: boolean }> {
    const { definition } = incoming;
    const valid = /^[a-z0-9-]{3,64}$/.test(definition.id);
    if (valid && latest(definition.id)) {
      const mine = await reader.bundle(definition.id, definition.version);
      if (mine && sameData(claimed(mine), claimed(incoming))) return { bundle: mine, same: true };
    }
    const renamed = new Map<string, string>();
    const settle = async <T extends SymbolShape | Footprint>(kind: ShapeSummary['kind'], shapes: readonly T[], prefix: string): Promise<T[]> => {
      const out: T[] = [];
      for (const shape of shapes) {
        // Parts in one file share shapes by id. The same id with other contents is a different shape.
        const seen = settled.shapes.get(`${kind}/${shape.id}`) ?? [];
        const before = seen.find((s) => sameData(s.from, shape));
        if (before) {
          if (before.to.id !== shape.id) renamed.set(shape.id, before.to.id);
          out.push(before.to as T);
          continue;
        }
        const keep = (to: T) => {
          settled.shapes.set(`${kind}/${shape.id}`, [...seen, { from: shape, to }]);
          out.push(to);
        };
        const sound = /^[a-z0-9-]{3,64}@\d+$/.test(shape.id) && shape.id.endsWith(`@${shape.version}`);
        let owned: T | undefined;
        if (sound && latestShape(kind, shape.id)) {
          const builtin = (kind === 'symbol' ? BUILTIN_SYMBOLS : BUILTIN_FOOTPRINTS).find((s) => s.id === shape.id);
          const stored = await repository.shapes(kind === 'symbol' ? [shape.id] : [], kind === 'footprint' ? [shape.id] : []);
          owned = (builtin ?? stored.symbols[0] ?? stored.footprints[0]) as T | undefined;
        }
        const strip = (s: T) => ({ ...s, source: '', ...(s.provenance && { provenance: { ...s.provenance, check: undefined } }) });
        if (owned && sameData(strip(owned), strip(shape))) keep(owned);
        else if (sound && !latestShape(kind, shape.id) && !seen.length) keep(shape);
        else {
          const id = shapeRef(newId(prefix), 1);
          renamed.set(shape.id, id);
          keep({ ...shape, id, version: 1 });
        }
      }
      return out;
    };
    const symbols = await settle('symbol', incoming.symbols, 'sym');
    const footprints = await settle('footprint', incoming.footprints, 'fp');
    const free = valid && !latest(definition.id) && !settled.parts.has(definition.id);
    const id = free ? definition.id : newId('lib');
    settled.parts.add(id);
    const follow = (ref: string) => renamed.get(ref) ?? ref;
    return {
      same: false,
      bundle: {
        symbols,
        footprints,
        definition: {
          ...definition,
          id,
          version: free ? definition.version : 1,
          ...(definition.symbolRef !== undefined && { symbolRef: follow(definition.symbolRef) }),
          ...(definition.footprintRef !== undefined && { footprintRef: follow(definition.footprintRef) }),
          ...(definition.symbols && { symbols: definition.symbols.map((s) => ({ ...s, ref: follow(s.ref) })) }),
          ...(definition.packages && { packages: definition.packages.map((p) => (p.footprintRef === undefined ? p : { ...p, footprintRef: follow(p.footprintRef) })) }),
        },
      },
    };
  }
  return library;
}
export type ComponentLibrary = ReturnType<typeof createComponentLibrary>;

async function hashOf(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
