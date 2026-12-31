import type { Box } from './board';

/**
 * Calls `visit` for each pair whose boxes come within `reach` of each other,
 * without comparing everything with everything. The item that starts further
 * left comes first, so the order never depends on how the search is done.
 *
 * It sweeps from left to right and keeps what is still open in horizontal
 * strips, so two things far apart up and down never meet.
 */
export function nearPairs<T>(items: readonly T[], boxOf: (item: T) => Box, reach: number, visit: (a: T, b: T) => void): void {
  if (items.length < 2) return;
  const rows = items.map((item) => ({ item, box: boxOf(item), seen: -1 })).sort((a, b) => a.box.minX - b.box.minX);
  let [low, high] = [Infinity, -Infinity];
  for (const { box } of rows) {
    low = Math.min(low, box.minY);
    high = Math.max(high, box.maxY);
  }
  const strips = Math.min(1024, Math.ceil(Math.sqrt(rows.length)));
  const height = Math.max(1, (high - low + reach) / strips);
  const stripOf = (y: number) => Math.min(strips - 1, Math.max(0, Math.floor((y - low) / height)));
  const open: number[][] = Array.from({ length: strips }, () => []);
  rows.forEach((b, at) => {
    const near: number[] = [];
    for (let s = stripOf(b.box.minY - reach); s <= stripOf(b.box.maxY + reach); s++) {
      const strip = open[s]!;
      let kept = 0;
      for (const i of strip) {
        const a = rows[i]!;
        // Sorted by left edge, so anything that ends too far to the left is finished with.
        if (a.box.maxX + reach < b.box.minX) continue;
        strip[kept++] = i;
        if (a.seen === at || a.box.minY - reach > b.box.maxY || b.box.minY - reach > a.box.maxY) continue;
        a.seen = at;
        near.push(i);
      }
      strip.length = kept;
    }
    for (const i of near.sort((x, y) => x - y)) visit(rows[i]!.item, b.item);
    for (let s = stripOf(b.box.minY); s <= stripOf(b.box.maxY); s++) open[s]!.push(at);
  });
}
