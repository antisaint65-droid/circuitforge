/**
 * Pairs this app's findings with KiCad's. Two findings are the same only when
 * they are about the same fault on the same objects: the same track and the
 * same pad, say, and not merely two faults that share a track. Where both give
 * a figure, the figures must agree as well.
 */
export interface Judged {
  rule: string;
  message: string;
  /** KiCad's ids for the same things in the exported board. One for a fault of one object, two for a fault between two. */
  ids: string[];
  /** Millimetres, when the message states what was measured. */
  measured: number | null;
}
export interface Violation {
  type: string;
  description: string;
  items: { description: string; uuid: string }[];
}

/** KiCad's name for each of these checks. */
export const sameTypes = (version: number): Record<string, readonly string[]> => ({
  'track-too-narrow': ['track_width'],
  'via-too-small': ['via_diameter'],
  'annular-ring': ['annular_width'],
  // KiCad 8 has another name for it. Two holes on one spot have a name of their own.
  'holes-too-close': [version < 9 ? 'hole_near_hole' : 'hole_to_hole', 'holes_co_located'],
  'copper-near-edge': ['copper_edge_clearance'],
  'copper-near-hole': ['hole_clearance'],
  'copper-short': ['shorting_items', 'tracks_crossing'],
  'copper-clearance': ['clearance'],
  'parts-overlap': ['courtyards_overlap'],
});

export const actualOf = (v: Violation): number | null => {
  const found = /actual (-?[\d.]+) mm/.exec(v.description);
  return found ? Number(found[1]) : null;
};
/** Both round, this app to a hundredth or finer. */
const agree = (a: number | null, b: number | null) => a === null || b === null || Math.abs(a - b) <= 0.011;
const keyOf = (ids: readonly string[]) => [...new Set(ids)].sort().join(' ');

export interface Matched {
  /** Pairs about the same fault on the same objects, with figures that agree. */
  agreed: [Judged, Violation][];
  /** The same fault on the same objects, with different figures. */
  figures: [Judged, Violation][];
  onlyHere: Judged[];
  onlyKicad: Violation[];
  /** What KiCad said again about a pair it had already reported, such as once for each layer. */
  repeats: number;
}
/** `known` are the ids this app can name. Others in KiCad's items, such as the board's edge, say nothing about which object is meant. */
export function match(ours: readonly Judged[], theirs: readonly Violation[], known: ReadonlySet<string>): Matched {
  const result: Matched = { agreed: [], figures: [], onlyHere: [], onlyKicad: [], repeats: 0 };
  const said = Map.groupBy(theirs, (v) => keyOf(v.items.map((i) => i.uuid).filter((id) => known.has(id))));
  for (const [key, list] of said) if (key) result.repeats += list.length - 1;
  const used = new Set<string>();
  for (const f of ours) {
    const key = keyOf(f.ids);
    const list = used.has(key) ? undefined : said.get(key);
    // An id that could not be translated must never look like a match.
    if (!list || !key || f.ids.some((id) => !known.has(id))) {
      result.onlyHere.push(f);
      continue;
    }
    // Used once: a second finding here about the same pair needs a second reason.
    used.add(key);
    const close = list.find((v) => agree(f.measured, actualOf(v)));
    if (close) result.agreed.push([f, close]);
    else result.figures.push([f, list[0]!]);
  }
  for (const [key, list] of said) if (!key || !used.has(key)) result.onlyKicad.push(...list);
  return result;
}
