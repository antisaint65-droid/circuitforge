import { type Limit } from '../components/characteristics';
import { parseQuantity } from '../core/quantity';
import { type Category, categoryFamily } from './categories';
import type { ComponentSummary } from './model';

export interface LibraryFilters {
  categoryId?: string;
  sources?: readonly ComponentSummary['source'][];
  manufacturer?: string;
  tag?: string;
  package?: string;
  verifiedOnly?: boolean;
  has3dModel?: boolean;
  /** Only these ids, for favourites and recent parts. */
  ids?: readonly string[];
  /** One property and one kind of limit. A recommended voltage never answers for an absolute maximum. */
  value?: { property: string; limit: Limit; atLeast?: number; atMost?: number };
}

export interface LibraryResults {
  matches: ComponentSummary[];
  /** Parts left out only because they do not state the property asked about. */
  notStated: number;
}

const UNITS = ['V', 'A', 'W', 'Ω', 'F', 'H', 'Hz', 's'];
const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) <= Math.abs(b) * 1e-6;

/** A word such as "100n" or "16V" also finds a stated figure of that size. */
function matchesValue(word: string, part: ComponentSummary): boolean {
  if (!/\d/.test(word) || !/[^\d.]/.test(word)) return false;
  return UNITS.some((unit) => {
    const wanted = parseQuantity(word, unit);
    return wanted !== null && wanted !== 0 && part.values.some((v) => v.unit === unit && (near(v.min, wanted) || near(v.typ, wanted) || near(v.max, wanted)));
  });
}

/** Higher is better, 0 is no match. Every word must be found somewhere. */
export function rankPart(words: readonly string[], part: ComponentSummary, categoryName: string): number {
  if (!words.length) return 1;
  const number = part.partNumber.toLowerCase();
  const name = part.name.toLowerCase();
  const rest = [part.description, part.manufacturer, categoryName, part.subcategory, ...part.tags, ...part.packages].join(' ').toLowerCase();
  let total = 0;
  for (const typed of words) {
    const word = typed.toLowerCase();
    const rank =
      number === word || name === word ? 8
      : number.startsWith(word) ? 6
      : name.startsWith(word) ? 5
      : number.includes(word) || name.includes(word) ? 3
      : rest.includes(word) ? 1
      : matchesValue(typed, part) ? 2
      : 0;
    if (!rank) return 0;
    total += rank;
  }
  return total;
}

/** True when some value inside the asked range is also inside the stated one. */
function overlaps(v: ComponentSummary['values'][number], atLeast = -Infinity, atMost = Infinity): boolean {
  const high = v.max ?? v.typ ?? v.min;
  const low = v.min ?? v.typ ?? v.max;
  return high !== undefined && low !== undefined && high >= atLeast && low <= atMost;
}

export function searchLibrary(
  parts: readonly ComponentSummary[],
  query: string,
  filters: LibraryFilters,
  categories: readonly Category[],
): LibraryResults {
  // Case is kept, because 10M and 10m are different figures.
  const words = query.split(/\s+/).filter(Boolean);
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const family = filters.categoryId === undefined ? null : categoryFamily(filters.categoryId, categories);
  const ids = filters.ids && new Set(filters.ids);
  let notStated = 0;
  const found: { part: ComponentSummary; rank: number }[] = [];
  for (const part of parts) {
    if (ids && !ids.has(part.id)) continue;
    if (family && !family.has(part.categoryId)) continue;
    if (filters.sources?.length && !filters.sources.includes(part.source)) continue;
    if (filters.manufacturer && part.manufacturer !== filters.manufacturer) continue;
    if (filters.tag && !part.tags.includes(filters.tag)) continue;
    if (filters.package && !part.packages.includes(filters.package)) continue;
    if (filters.verifiedOnly && (part.trust.total === 0 || part.trust.verified < part.trust.total)) continue;
    if (filters.has3dModel && part.modelCount === 0) continue;
    const rank = rankPart(words, part, names.get(part.categoryId) ?? '');
    if (!rank) continue;
    if (filters.value) {
      const { property, limit, atLeast, atMost } = filters.value;
      const stated = part.values.filter((v) => v.property === property && v.limit === limit && (v.min ?? v.typ ?? v.max) !== undefined);
      if (!stated.length) {
        notStated++;
        continue;
      }
      if (!stated.some((v) => overlaps(v, atLeast, atMost))) continue;
    }
    found.push({ part, rank });
  }
  const order = ids ? new Map([...ids].map((id, i) => [id, i])) : null;
  found.sort((a, b) =>
    words.length || !order
      ? b.rank - a.rank || a.part.name.localeCompare(b.part.name, undefined, { numeric: true })
      : order.get(a.part.id)! - order.get(b.part.id)!,
  );
  return { matches: found.map((f) => f.part), notStated };
}
