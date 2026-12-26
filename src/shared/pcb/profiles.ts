import { deepFreeze } from '../core/immutable';
import { type Infer, int, list, object, oneOf, optional, positiveInt, str } from '../core/schema';

/** Everything a board can be held to. Each is the least allowed, in nanometres. */
export const LIMIT_KINDS = ['track_width', 'clearance', 'via_drill', 'via_diameter', 'annular_ring', 'edge_clearance', 'hole_spacing', 'hole_clearance'] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];
export const LIMIT_WORDS: Record<LimitKind, { label: string; meaning: string }> = {
  track_width: { label: 'Track width', meaning: 'The narrowest track.' },
  clearance: { label: 'Copper gap', meaning: 'Between copper of different nets.' },
  via_drill: { label: 'Drilled hole', meaning: 'The smallest hole, in vias and pads.' },
  via_diameter: { label: 'Via size', meaning: 'Across the copper of a via.' },
  annular_ring: { label: 'Copper ring', meaning: 'The copper left around a plated hole.' },
  edge_clearance: { label: 'Gap to board edge', meaning: 'Between copper and the cut edge.' },
  hole_spacing: { label: 'Gap between holes', meaning: 'From the rim of one hole to the next.' },
  hole_clearance: { label: 'Copper to bare hole', meaning: 'Between copper and a hole with no copper in it.' },
};

export const limitsSchema = object({
  track_width: optional(positiveInt),
  clearance: optional(positiveInt),
  via_drill: optional(positiveInt),
  via_diameter: optional(positiveInt),
  annular_ring: optional(positiveInt),
  edge_clearance: optional(positiveInt),
  hole_spacing: optional(positiveInt),
  hole_clearance: optional(positiveInt),
});
export type Limits = Infer<typeof limitsSchema>;

/**
 * What a factory says it can make. The project keeps its own copy, so a check
 * gives the same answer everywhere and says which figures it used.
 */
export const fabProfileSchema = object({
  id: oneOf('oshpark-2', 'oshpark-4', 'custom'),
  name: str,
  limits: limitsSchema,
  /** Numbers of copper layers the service takes. Absent means not stated. */
  copperLayers: optional(list(positiveInt)),
  /** Shorter side first. */
  smallest: optional(object({ width: positiveInt, height: positiveInt })),
  largest: optional(object({ width: positiveInt, height: positiveInt })),
  /** Where the figures were read. Absent on a custom profile: they are the person's own. */
  source: optional(object({ urls: list(str), readAt: int })),
});
export type FabProfile = Infer<typeof fabProfileSchema>;

const mil = (n: number) => Math.round(n * 25_400);
/** The day the pages below were read. Factories change their figures, so the date is always shown with them. */
const READ_AT = Date.UTC(2026, 11, 26);
const RULES_PAGE = 'https://docs.oshpark.com/design-tools/kicad/kicad-design-rules/';
const SIZES = { smallest: { width: mil(250), height: mil(250) }, largest: { width: mil(16_000), height: mil(22_000) } };

/** Published figures only. Nothing is filled in where a page gives none. */
export const FAB_PROFILES: readonly FabProfile[] = deepFreeze([
  {
    id: 'oshpark-2',
    name: 'OSH Park, 2 layers',
    limits: { track_width: mil(6), clearance: mil(6), via_drill: mil(10), via_diameter: mil(20), annular_ring: mil(5), edge_clearance: mil(15), hole_spacing: mil(5), hole_clearance: mil(5) },
    copperLayers: [2],
    ...SIZES,
    source: { urls: ['https://docs.oshpark.com/services/two-layer/', RULES_PAGE], readAt: READ_AT },
  },
  {
    id: 'oshpark-4',
    name: 'OSH Park, 4 layers',
    limits: { track_width: mil(5), clearance: mil(5), via_drill: mil(10), via_diameter: mil(18), annular_ring: mil(4), edge_clearance: mil(15), hole_spacing: mil(5), hole_clearance: mil(5) },
    copperLayers: [4],
    ...SIZES,
    source: { urls: ['https://docs.oshpark.com/services/four-layer', RULES_PAGE], readAt: READ_AT },
  },
]);

/** False when a project's copy of a named profile no longer says what this app read. */
export const isAsPublished = (profile: FabProfile): boolean => {
  const known = FAB_PROFILES.find((p) => p.id === profile.id);
  return known !== undefined && LIMIT_KINDS.every((k) => known.limits[k] === profile.limits[k]);
};
