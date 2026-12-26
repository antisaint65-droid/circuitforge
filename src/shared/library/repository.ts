import { shapeBase } from '../components/ownership';
import { err, ok, type Result } from '../core/result';
import { checkStrict, type Schema } from '../core/schema';
import type { StorageDriver, StorageTransaction, StoreName } from '../persistence/driver';
import type { Footprint, SymbolShape } from '../shapes/model';
import { type Category, categorySchema } from './categories';
import {
  type ComponentEntry, componentEntrySchema, type ComponentSummary, componentSummarySchema, draftSchema, footprintEntrySchema, LIBRARY_SCHEMA_VERSION, type ModelFile, modelFileSchema,
  type PartDraft, type ShapeSummary, shapeSummarySchema, storedCategorySchema, summarizeComponent, summarizeShape, symbolEntrySchema,
} from './model';

/**
 * The library's shelf in the app's one database.
 *
 * `library`        component/<id>/<version>, symbol/<id>/<version>, footprint/…, category/<id>, draft/<id>
 * `library_index`  a summary of each part and shape, written in the same transaction
 * `models`         3D files under their hash
 */
const pad = (version: number) => String(version).padStart(6, '0');
const componentKey = (id: string, version: number) => `component/${id}/${pad(version)}`;
const shapeKey = (kind: ShapeKind, ref: string, version: number) => `${kind}/${shapeBase(ref)}/${pad(version)}`;
type ShapeKind = 'symbol' | 'footprint';

export interface DraftInfo {
  id: string;
  name: string;
  updatedAt: number;
  basedOn?: PartDraft['basedOn'];
}
export interface LibraryIndex {
  components: ComponentSummary[];
  shapes: ShapeSummary[];
  categories: Category[];
  drafts: DraftInfo[];
  /** Stored items this version cannot read. Counted, never hidden or deleted. */
  unreadable: number;
}

/** Everything one publish or import writes. All of it lands, or none. */
export interface LibraryChange {
  components?: readonly { entry: ComponentEntry; /** The version this follows, or null for a new part. */ after: number | null }[];
  symbols?: readonly SymbolShape[];
  footprints?: readonly Footprint[];
  categories?: readonly Category[];
  models?: readonly ModelFile[];
  finishDraft?: string;
}

export class InvalidLibraryError extends Error {
  override name = 'InvalidLibraryError';
}
function checked<T>(schema: Schema<T>, value: unknown, what: string): T {
  const result = checkStrict(schema, value);
  if (!result.ok) throw new InvalidLibraryError(`${what} was not saved because its data is not valid: ${result.error[0]}`);
  return result.value;
}
const readable = <T>(schema: Schema<T>, raw: unknown): T | null => {
  const result = checkStrict(schema, raw);
  return result.ok ? result.value : null;
};

const WRITES: StoreName[] = ['library', 'library_index', 'models'];

export function createLibraryRepository(driver: StorageDriver, now: () => number = Date.now) {
  const versionsOf = async (tx: StorageTransaction, id: string): Promise<ComponentEntry[]> =>
    (await tx.getAll('library', `component/${id}/`)).flatMap((raw) => readable(componentEntrySchema, raw) ?? []);

  return {
    loadIndex: (): Promise<LibraryIndex> =>
      driver.transaction(['library', 'library_index'], 'read', async (tx) => {
        let unreadable = 0;
        const read = async <T, U>(store: 'library' | 'library_index', prefix: string, schema: Schema<T>, pick: (value: T) => U): Promise<U[]> =>
          (await tx.getAll(store, prefix)).flatMap((raw) => {
            const value = readable(schema, raw);
            if (value === null) unreadable++;
            return value === null ? [] : [pick(value)];
          });
        const same = <T,>(value: T) => value;
        return {
          components: await read('library_index', 'component/', componentSummarySchema, same),
          shapes: [...(await read('library_index', 'symbol/', shapeSummarySchema, same)), ...(await read('library_index', 'footprint/', shapeSummarySchema, same))],
          categories: await read('library', 'category/', storedCategorySchema, (c) => c.category),
          drafts: (await read('library', 'draft/', draftSchema, (d): DraftInfo => ({ id: d.id, name: d.definition.name, updatedAt: d.updatedAt, ...(d.basedOn && { basedOn: d.basedOn }) }))).sort((a, b) => b.updatedAt - a.updatedAt),
          unreadable,
        };
      }),

    /** Published versions, oldest first. */
    versions: (id: string) => driver.transaction(['library'], 'read', (tx) => versionsOf(tx, id)),

    component: (id: string, version: number) =>
      driver.transaction(['library'], 'read', async (tx) => readable(componentEntrySchema, await tx.get('library', componentKey(id, version)))),

    shapes: (symbolRefs: readonly string[], footprintRefs: readonly string[]) =>
      driver.transaction(['library'], 'read', async (tx) => {
        const version = (ref: string) => Number(ref.split('@').at(-1));
        const symbols: SymbolShape[] = [];
        const footprints: Footprint[] = [];
        for (const ref of symbolRefs) {
          const found = readable(symbolEntrySchema, await tx.get('library', shapeKey('symbol', ref, version(ref))));
          if (found) symbols.push(found.symbol);
        }
        for (const ref of footprintRefs) {
          const found = readable(footprintEntrySchema, await tx.get('library', shapeKey('footprint', ref, version(ref))));
          if (found) footprints.push(found.footprint);
        }
        return { symbols, footprints };
      }),

    /** Refuses with `conflict` if another tab has published in between. Versions are only ever added. */
    commit: (change: LibraryChange): Promise<Result<void, 'conflict'>> =>
      driver.transaction(WRITES, 'write', async (tx) => {
        const at = now();
        // Read and check everything first, so a refusal has written nothing.
        for (const { entry, after } of change.components ?? []) {
          checked(componentEntrySchema, entry, entry.definition.name || 'The part');
          const latest = (await tx.get('library_index', `component/${entry.definition.id}`)) as ComponentSummary | undefined;
          if ((latest?.version ?? null) !== after) return err('conflict' as const);
        }
        const shapes = [
          ...(change.symbols ?? []).map((symbol) => ({ kind: 'symbol' as const, shape: symbol, stored: { schemaVersion: LIBRARY_SCHEMA_VERSION, publishedAt: at, note: '', symbol }, schema: symbolEntrySchema as Schema<unknown> })),
          ...(change.footprints ?? []).map((footprint) => ({ kind: 'footprint' as const, shape: footprint, stored: { schemaVersion: LIBRARY_SCHEMA_VERSION, publishedAt: at, note: '', footprint }, schema: footprintEntrySchema as Schema<unknown> })),
        ];
        for (const { kind, shape, stored, schema } of shapes) {
          checked(schema, stored, shape.name || 'A shape');
          if ((await tx.get('library', shapeKey(kind, shape.id, shape.version))) !== undefined) return err('conflict' as const);
        }
        for (const model of change.models ?? []) checked(modelFileSchema, model, model.name);
        for (const category of change.categories ?? []) checked(categorySchema, category, category.name || 'The category');

        for (const { entry } of change.components ?? []) {
          await tx.put('library', componentKey(entry.definition.id, entry.definition.version), entry);
          await tx.put('library_index', `component/${entry.definition.id}`, summarizeComponent(entry.definition, entry.publishedAt));
        }
        for (const { kind, shape, stored } of shapes) {
          await tx.put('library', shapeKey(kind, shape.id, shape.version), stored);
          const key = `${kind}/${shapeBase(shape.id)}`;
          const known = (await tx.get('library_index', key)) as ShapeSummary | undefined;
          if (!known || known.version < shape.version) await tx.put('library_index', key, summarizeShape(kind, shape, at));
        }
        for (const category of change.categories ?? []) await tx.put('library', `category/${category.id}`, { schemaVersion: LIBRARY_SCHEMA_VERSION, category });
        for (const model of change.models ?? []) await tx.put('models', model.sha256, model);
        if (change.finishDraft) await tx.delete('library', `draft/${change.finishDraft}`);
        return ok(undefined);
      }),

    /** Deletes every version of a part, and whatever only it used. Projects keep their own copies. */
    removeComponent: (id: string) =>
      driver.transaction(['library', 'library_index', 'models', 'projects', 'checkpoints'], 'write', async (tx) => {
        const own = await tx.getAll('library', `component/${id}/`);
        const versions = await versionsOf(tx, id);
        // An entry this version cannot read may still name shapes, so nothing is deleted around it by guesswork.
        if (versions.length !== own.length) throw new InvalidLibraryError('This part has versions this app cannot read, so it was not deleted.');
        for (const entry of versions) await tx.delete('library', componentKey(id, entry.definition.version));
        await tx.delete('library_index', `component/${id}`);

        // Compared as text, so a mention inside an unreadable entry still counts as a use.
        const others = JSON.stringify([await tx.getAll('library', 'component/'), await tx.getAll('library', 'draft/')]);
        const refs = (kind: ShapeKind) => new Set(versions.flatMap(({ definition: d }) => (kind === 'symbol' ? (d.symbols ?? []).map((s) => s.ref) : (d.packages ?? []).flatMap((p) => p.footprintRef ?? []))));
        for (const kind of ['symbol', 'footprint'] as const) {
          for (const base of new Set([...refs(kind)].map(shapeBase))) {
            if (others.includes(`"${base}@`)) continue;
            for (const raw of (await tx.getAll('library', `${kind}/${base}/`)) as Record<ShapeKind, { version: number }>[]) await tx.delete('library', shapeKey(kind, base, raw[kind].version));
            await tx.delete('library_index', `${kind}/${base}`);
          }
        }
        const files = new Set(versions.flatMap(({ definition: d }) => (d.packages ?? []).flatMap((p) => (p.models ?? []).flatMap((m) => m.sha256 ?? []))));
        if (files.size) {
          const kept = others + JSON.stringify([await tx.getAll('projects'), await tx.getAll('checkpoints')]);
          for (const sha of files) if (!kept.includes(sha)) await tx.delete('models', sha);
        }
      }),

    /** Refused while any part or draft uses it. */
    removeShape: (kind: ShapeKind, base: string): Promise<Result<void>> =>
      driver.transaction(['library', 'library_index'], 'write', async (tx) => {
        const uses = JSON.stringify([await tx.getAll('library', 'component/'), await tx.getAll('library', 'draft/')]);
        if (uses.includes(`"${base}@`)) return err('A part in the library uses this, so it was not deleted.');
        for (const raw of (await tx.getAll('library', `${kind}/${base}/`)) as Record<ShapeKind, { version: number }>[]) await tx.delete('library', shapeKey(kind, base, raw[kind].version));
        await tx.delete('library_index', `${kind}/${base}`);
        return ok(undefined);
      }),

    removeCategory: (id: string) => driver.transaction(['library'], 'write', (tx) => tx.delete('library', `category/${id}`)),

    saveDraft: async (draft: PartDraft) => {
      const sound = checked(draftSchema, draft, 'The draft');
      await driver.transaction(['library'], 'write', (tx) => tx.put('library', `draft/${sound.id}`, sound));
    },
    draft: (id: string) => driver.transaction(['library'], 'read', async (tx) => readable(draftSchema, await tx.get('library', `draft/${id}`))),
    removeDraft: (id: string) => driver.transaction(['library'], 'write', (tx) => tx.delete('library', `draft/${id}`)),

    model: (sha256: string) => driver.transaction(['models'], 'read', async (tx) => readable(modelFileSchema, await tx.get('models', sha256))),
    addModel: async (model: ModelFile) => {
      const sound = checked(modelFileSchema, model, model.name);
      await driver.transaction(['models'], 'write', (tx) => tx.put('models', sound.sha256, sound));
    },
  };
}
export type LibraryRepository = ReturnType<typeof createLibraryRepository>;
