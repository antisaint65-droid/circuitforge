import { type ComponentDefinition, componentDefinitionSchema } from '../components/model';
import { shapeBase } from '../components/ownership';
import { type Trust, trustOf } from '../components/provenance';
import { bytes, type Infer, int, list, num, object, oneOf, optional, positiveInt, str } from '../core/schema';
import { type Footprint, footprintSchema, type SymbolShape, symbolSchema } from '../shapes/model';
import { categorySchema } from './categories';

export const LIBRARY_SCHEMA_VERSION = 1;

const published = {
  schemaVersion: positiveInt,
  publishedAt: int,
  /** What changed, in the person's words. */
  note: str,
};
/** One published version. Written once and never changed. */
export const componentEntrySchema = object({
  ...published,
  definition: componentDefinitionSchema,
  /** The part this one was copied from. */
  copiedFrom: optional(object({ id: str, version: positiveInt })),
});
export type ComponentEntry = Infer<typeof componentEntrySchema>;
export const symbolEntrySchema = object({ ...published, symbol: symbolSchema });
export const footprintEntrySchema = object({ ...published, footprint: footprintSchema });

/** A part with the exact shapes it names: what a project copies in. */
export interface LibraryBundle {
  definition: ComponentDefinition;
  symbols: SymbolShape[];
  footprints: Footprint[];
}

/** Unfinished work. Kept in the database as it is edited, so closing the app loses nothing. */
export const draftSchema = object({
  schemaVersion: positiveInt,
  id: str,
  createdAt: int,
  updatedAt: int,
  /** The version being edited. Publishing is refused if the library has moved on since. */
  basedOn: optional(object({ id: str, version: positiveInt })),
  copiedFrom: optional(object({ id: str, version: positiveInt })),
  definition: componentDefinitionSchema,
  symbols: list(symbolSchema),
  footprints: list(footprintSchema),
});
export type PartDraft = Infer<typeof draftSchema>;

export const storedCategorySchema = object({ schemaVersion: positiveInt, category: categorySchema });

export const modelFileSchema = object({
  schemaVersion: positiveInt,
  sha256: str,
  name: str,
  format: oneOf('glb', 'gltf', 'step'),
  size: positiveInt,
  addedAt: int,
  data: bytes,
});
export type ModelFile = Infer<typeof modelFileSchema>;

const indexedValue = object({ property: str, name: optional(str), limit: str, min: optional(num), typ: optional(num), max: optional(num), unit: str });
/** What lists, search and filters need, so opening the library never loads whole parts. */
export const componentSummarySchema = object({
  id: str,
  version: positiveInt,
  name: str,
  description: str,
  manufacturer: str,
  partNumber: str,
  categoryId: str,
  subcategory: str,
  tags: list(str),
  source: oneOf('builtin', 'user', 'kicad', 'imported'),
  pinCount: int,
  packages: list(str),
  modelCount: int,
  /** How the figures and pinout are backed, counted by kind of source. */
  trust: object({ total: int, verified: int, weakest: str }),
  values: list(indexedValue),
  pinKey: str,
  updatedAt: int,
});
export type ComponentSummary = Infer<typeof componentSummarySchema>;

export const shapeSummarySchema = object({
  kind: oneOf('symbol', 'footprint'),
  /** Permanent id, without a version. */
  base: str,
  version: positiveInt,
  name: str,
  source: oneOf('builtin', 'user', 'kicad', 'imported'),
  /** Pins or pads. */
  count: int,
  updatedAt: int,
});
export type ShapeSummary = Infer<typeof shapeSummarySchema>;

/** Weakest first, so a part is described by its least certain fact. */
const WEAKEST: readonly Trust[] = ['unknown', 'estimated', 'user', 'third_party', 'claimed_verified', 'manufacturer_unchecked', 'software_read', 'verified'];

/** Every fact in a part that has a source. A figure marked unavailable is an honest gap, not a weak source. */
export function trustSummary(definition: ComponentDefinition): { total: number; verified: number; weakest: Trust } {
  const facts = [
    trustOf(definition.provenance?.pins),
    ...(definition.characteristics ?? []).filter((c) => c.provenance.basis !== 'unknown').map((c) => trustOf(c.provenance)),
    ...(definition.packages ?? []).flatMap((p) => (p.body ? [trustOf(p.body.provenance)] : [])),
  ];
  return {
    total: facts.length,
    verified: facts.filter((t) => t === 'verified').length,
    weakest: WEAKEST.find((t) => facts.includes(t))!,
  };
}

/** The pinout reduced to text, to notice when two parts are wired alike. */
export const pinKeyOf = (definition: ComponentDefinition): string =>
  definition.pins.map((p) => `${p.number}=${p.name.toLowerCase()}`).sort().join('|');

export function summarizeComponent(definition: ComponentDefinition, updatedAt: number): ComponentSummary {
  return {
    id: definition.id,
    version: definition.version,
    name: definition.name,
    description: definition.description,
    manufacturer: definition.manufacturer ?? '',
    partNumber: definition.partNumber ?? '',
    categoryId: definition.categoryId ?? '',
    subcategory: definition.subcategory ?? '',
    tags: definition.tags ?? [],
    source: definition.source,
    pinCount: definition.pins.length,
    packages: (definition.packages ?? []).map((p) => p.name),
    modelCount: (definition.packages ?? []).reduce((n, p) => n + (p.models?.length ?? 0), 0),
    trust: trustSummary(definition),
    values: (definition.characteristics ?? []).map(({ property, name, limit, min, typ, max, unit }) => ({
      property, limit, unit,
      ...(name !== undefined && { name }),
      ...(min !== undefined && { min }),
      ...(typ !== undefined && { typ }),
      ...(max !== undefined && { max }),
    })),
    pinKey: pinKeyOf(definition),
    updatedAt,
  };
}

export const summarizeShape = (kind: 'symbol' | 'footprint', shape: SymbolShape | Footprint, updatedAt: number): ShapeSummary => ({
  kind,
  base: shapeBase(shape.id),
  version: shape.version,
  name: shape.name,
  source: shape.source,
  count: 'pads' in shape ? shape.pads.length : shape.pins.length,
  updatedAt,
});
