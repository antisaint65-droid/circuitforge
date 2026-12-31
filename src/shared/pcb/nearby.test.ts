import { describe, expect, it } from 'vitest';
import { scaleBoard } from '../../../tests/fixtures/scale';
import type { Box } from './board';
import { nearPairs } from './nearby';
import { routingOf } from './ratsnest';

let seed = 5;
const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
const boxes = (n: number, spread: number, size: () => [number, number]): Box[] =>
  Array.from({ length: n }, () => {
    const [x, y, [w, h]] = [random() * spread, random() * spread, size()];
    return { minX: x, minY: y, maxX: x + w, maxY: y + h };
  });

describe('finding neighbours', () => {
  it('misses nothing and invents nothing, whatever the shapes', () => {
    const sizes: (() => [number, number])[] = [() => [5, 5], () => [random() * 900, 1], () => [1, random() * 900], () => [0, 0], () => (random() < 0.1 ? [900, 900] : [3, 3])];
    for (const size of sizes) {
      for (const reach of [0, 7]) {
        const items = boxes(220, 1000, size);
        const key = (a: Box, b: Box) => [items.indexOf(a), items.indexOf(b)].sort((x, y) => x - y).join('-');
        const all = items.flatMap((a, i) => items.slice(i + 1).filter((b) => a.maxX + reach >= b.minX && b.maxX + reach >= a.minX && a.maxY + reach >= b.minY && b.maxY + reach >= a.minY).map((b) => key(a, b)));
        const found: string[] = [];
        nearPairs(items, (b) => b, reach, (a, b) => {
          expect(a.minX).toBeLessThanOrEqual(b.minX);
          found.push(key(a, b));
        });
        expect(found.sort()).toEqual(all.sort());
      }
    }
  });
  it('looks at each item about as often on a large board as on a small one', () => {
    const looks = (n: number) => {
      let count = 0;
      const across = Math.sqrt(n);
      const items = Array.from({ length: n }, (_, i): Box => {
        const [x, y] = [(i % across) * 10, Math.floor(i / across) * 10];
        return { minX: x, maxX: x + 8, minY: y, maxY: y + 8 };
      }).map((b) => ({ ...b, get maxX() { count++; return b.maxX; } }));
      count = 0;
      nearPairs(items, (b) => b, 1, () => {});
      return count / n;
    };
    // Sixteen times as many items, no more than twice the looks at each. Comparing everything would be 16 times.
    expect(looks(6400)).toBeLessThan(2 * looks(400));
  });
});

describe('what is left to route on a larger board', () => {
  it('is counted net by net, with the shortest lines', () => {
    const { open, unproven } = routingOf(scaleBoard(25, { routed: false, pour: false }));
    // 24 links for each supply net, and four signals between each pair of neighbours in five rows.
    expect([open.length, unproven.length]).toEqual([24 + 24 + 4 * 4 * 5, 0]);
    const longest = Math.max(...open.map((w) => Math.hypot(w.from.x - w.to.x, w.from.y - w.to.y)));
    expect(longest).toBeLessThanOrEqual(10_000_001);
  });
  it('depends on the copper areas for the supplies, and on nothing for the signals', () => {
    const { open, unproven } = routingOf(scaleBoard(25));
    expect(open).toEqual([]);
    expect([...new Set(unproven.map((w) => w.netId))].sort()).toEqual(['GND', 'VCC']);
    expect(unproven).toHaveLength(48);
  });
});
