import { describe, expect, it } from 'vitest';
import { type Judged, match, type Violation } from '../kicad/match';

/** The comparison with KiCad is only worth something if it cannot be satisfied by the wrong finding. */
const known = new Set(['track1', 'track2', 'pad1', 'pad2', 'via1']);
const ours = (ids: string[], measured: number | null = null): Judged => ({ rule: 'copper-clearance', message: ids.join(' '), ids, measured });
const theirs = (ids: string[], actual?: string): Violation => ({ type: 'clearance', description: `Clearance violation${actual ? ` (clearance 0.2000 mm; actual ${actual} mm)` : ''}`, items: ids.map((uuid) => ({ uuid, description: uuid })) });
const sizes = (m: ReturnType<typeof match>) => [m.agreed.length, m.figures.length, m.onlyHere.length, m.onlyKicad.length];

describe('holding findings against KiCad’s', () => {
  it('takes the same pair in either order', () => {
    expect(sizes(match([ours(['track1', 'pad1'], 0.1)], [theirs(['pad1', 'track1'], '0.1000')], known))).toEqual([1, 0, 0, 0]);
  });
  it('does not take two faults of one track for the same fault', () => {
    expect(sizes(match([ours(['track1', 'pad1'])], [theirs(['track1', 'pad2'])], known))).toEqual([0, 0, 1, 1]);
    expect(sizes(match([ours(['track1', 'pad1'])], [theirs(['track1', 'pad1']), theirs(['track1', 'pad2'])], known))).toEqual([1, 0, 0, 1]);
  });
  it('does not take a fault of one object for a fault between two', () => {
    expect(sizes(match([ours(['via1'])], [theirs(['via1', 'pad1'])], known))).toEqual([0, 0, 1, 1]);
  });
  it('uses each of KiCad’s findings once', () => {
    expect(sizes(match([ours(['track1', 'pad1']), ours(['track1', 'pad1'])], [theirs(['track1', 'pad1'])], known))).toEqual([1, 0, 1, 0]);
  });
  it('notices when the figures differ', () => {
    expect(sizes(match([ours(['track1', 'pad1'], 0.1)], [theirs(['track1', 'pad1'], '0.1500')], known))).toEqual([0, 1, 0, 0]);
    expect(sizes(match([ours(['track1', 'pad1'], 0.1)], [theirs(['track1', 'pad1'], '0.1500'), theirs(['track1', 'pad1'], '0.1004')], known))).toEqual([1, 0, 0, 0]);
  });
  it('never matches on an id that nobody can name', () => {
    expect(sizes(match([ours(['mystery'])], [theirs(['mystery'])], known))).toEqual([0, 0, 1, 1]);
    expect(sizes(match([ours([])], [theirs(['edge'])], known))).toEqual([0, 0, 1, 1]);
    // The board's edge has an id only KiCad knows. The track beside it is still named.
    expect(sizes(match([ours(['track1'])], [theirs(['edge', 'track1'])], known))).toEqual([1, 0, 0, 0]);
  });
});
