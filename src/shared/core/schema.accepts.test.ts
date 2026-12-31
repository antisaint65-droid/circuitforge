import { describe, expect, it } from 'vitest';
import { PAIRS } from '../../../tests/fixtures/circuits';
import { scaleBoard } from '../benchmark/board';
import { projectDocumentSchema } from '../project/model';
import { checkStrict, list, num, object, optional, record, strictProblems, str } from './schema';

let seed = 3;
const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
/** Breaks, or harmlessly changes, one thing somewhere inside. */
function disturb(root: unknown): void {
  let at = root as Record<string, unknown>;
  for (let depth = 0; depth < 12; depth++) {
    const keys = Object.keys(at);
    if (!keys.length) break;
    const key = pick(keys);
    const inside = at[key];
    if (typeof inside === 'object' && inside !== null && random() < 0.85) {
      at = inside as Record<string, unknown>;
      continue;
    }
    const what = random();
    if (what < 0.2) delete at[key];
    else at[key] = pick<unknown>([undefined, null, 'text', '', 1.5, -1, 0, NaN, Infinity, true, [], {}, [1], { id: 'x' }, new Date(0), 7n, inside]);
    return;
  }
  at[pick(['extra', 'id', '__proto__x', 'zz'])] = pick<unknown>([1, 'a', undefined, {}]);
}

describe('the fast check', () => {
  it('gives the same verdict as the full one, on thousands of damaged projects', () => {
    let refused = 0;
    const base = [...PAIRS.slice(0, 40).map((p) => p.good), scaleBoard(2)];
    for (let i = 0; i < 6000; i++) {
      const doc = structuredClone(pick(base));
      for (let n = 0; n <= random() * 2; n++) disturb(doc);
      const full = checkStrict(projectDocumentSchema, doc);
      expect(projectDocumentSchema.accepts(doc)).toBe(full.ok);
      expect(strictProblems(projectDocumentSchema, doc)).toEqual(full.ok ? [] : full.error);
      if (!full.ok) refused++;
    }
    expect(refused).toBeGreaterThan(3000);
    expect(refused).toBeLessThan(5990);
  });
  it('agrees on odd shapes', () => {
    const shape = object({ a: str, b: optional(num), c: list(num), d: record(str) });
    const holes: number[] = [];
    holes[2] = 1;
    const fine = { a: '', c: [], d: {} };
    for (const input of [fine, { ...fine, b: undefined }, { ...fine, extra: undefined }, { ...fine, c: holes }, { ...fine, d: JSON.parse('{"__proto__": 5}') }, { ...fine, d: [] }, Object.create(fine), [], null, 'x', undefined, { ...fine, toString: 1 }]) {
      expect(shape.accepts(input)).toBe(checkStrict(shape, input).ok);
    }
  });
});
