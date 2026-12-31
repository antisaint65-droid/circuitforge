import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mm } from '../core/units';
import { createProjectDocument } from '../project/model';
import { importProject } from '../project/exchange';
import { createFromTemplate } from '../project/templates';
import { validateProject } from '../validation/engine';
import { cutOutline, isInside, isRectangle, outlineProblem, rectangleOutline, stackupOf, stackupThickness } from './board';
import { COPPER_LAYER_COUNTS, countCopperLayers, setCopperLayerCount } from './model';
import { routingOf } from './ratsnest';

const board = rectangleOutline(mm(40), mm(30));
const area = (points: { x: number; y: number }[]) => Math.abs(points.reduce((n, a, i) => n + a.x * points[(i + 1) % points.length]!.y - points[(i + 1) % points.length]!.x * a.y, 0) / 2) / mm(1) ** 2;

describe('the board edge', () => {
  it('refuses shapes that cannot be cut', () => {
    expect(outlineProblem(board)).toBeNull();
    expect(outlineProblem(board.slice(0, 2))).toMatch('three corners');
    expect(outlineProblem([board[0]!, board[2]!, board[1]!, board[3]!])).toMatch('crosses itself');
    expect(outlineProblem(rectangleOutline(mm(0.5), mm(9)))).toMatch('at least 1 mm');
    expect(outlineProblem(rectangleOutline(mm(1001), mm(9)))).toMatch('at most 1000 mm');
  });
  it('knows an upright rectangle from another shape', () => {
    expect(isRectangle(board)).toBe(true);
    expect(isRectangle([...board].reverse())).toBe(true);
    expect(isRectangle([{ x: 0, y: 0 }, { x: 9, y: 1 }, { x: 9, y: 9 }, { x: 0, y: 9 }])).toBe(false);
    expect(isRectangle([board[0]!, board[2]!, board[1]!, board[3]!])).toBe(false);
  });
  it('rounds and chamfers by the stated size', () => {
    // A square corner loses r² - πr²/4 when rounded, and s²/2 when chamfered.
    expect(area(cutOutline({ outline: board, corners: { style: 'rounded', size: mm(3) } }, 64))).toBeCloseTo(1200 - 4 * (9 - (Math.PI * 9) / 4), 2);
    expect(area(cutOutline({ outline: board, corners: { style: 'chamfered', size: mm(2) } }))).toBeCloseTo(1200 - 4 * 2, 6);
    expect(cutOutline({ outline: board })).toEqual(board);
  });
  it('keeps corners from running into each other', () => {
    const all = cutOutline({ outline: board, corners: { style: 'rounded', size: mm(500) } }, 32);
    expect(all.every((p) => p.x >= -1 && p.y >= -1 && p.x <= mm(40) + 1 && p.y <= mm(30) + 1)).toBe(true);
    expect(outlineProblem(cutOutline({ outline: board, corners: { style: 'chamfered', size: mm(500) } }))).toBeNull();
  });
  it('rounds inward corners the right way', () => {
    const notched = [[0, 0], [40, 0], [40, 30], [20, 30], [20, 15], [0, 15]].map(([x, y]) => ({ x: mm(x!), y: mm(y!) }));
    // Five outward corners remove material and one inward corner adds the same amount.
    expect(area(cutOutline({ outline: notched, corners: { style: 'rounded', size: mm(2) } }, 64))).toBeCloseTo(900 - 4 * (4 - Math.PI), 2);
    expect(isInside({ x: mm(10), y: mm(20) }, notched)).toBe(false);
    expect(isInside({ x: mm(30), y: mm(20) }, notched)).toBe(true);
  });
});

describe('the stackup', () => {
  const pcb = createProjectDocument({ name: 'x' }).pcb;
  it('is marked as assumed until someone states it, and always adds up', () => {
    for (const count of COPPER_LAYER_COUNTS) {
      const next = setCopperLayerCount(pcb, count);
      if (!next.ok) throw new Error(next.error);
      const stack = stackupOf(next.value);
      expect([stack.stated, stack.copper.length, stack.dielectrics.length, stackupThickness(stack)]).toEqual([false, count, count - 1, pcb.thickness]);
    }
  });
  it('is dropped when the layer count or thickness no longer fits it', () => {
    const stackup = { copper: [mm(0.035), mm(0.035)], dielectrics: [{ kind: 'core' as const, thickness: mm(0.93) }] };
    const stated = { ...pcb, stackup, thickness: mm(1) };
    expect(stackupOf(stated).stated).toBe(true);
    // The Hub can change either one without knowing about stackups.
    expect(stackupOf({ ...stated, thickness: mm(1.6) }).stated).toBe(false);
    const four = setCopperLayerCount(stated, 4);
    expect(four.ok && 'stackup' in four.value).toBe(false);
  });
});

describe('what is left to route', () => {
  const example = createFromTemplate('routed-board', { name: 'x' });
  it('is nothing on the routed example, which also passes every check', () => {
    expect(routingOf(example).open).toEqual([]);
    const { counts, failedRules, findings } = validateProject(example);
    expect([counts.error, counts.warning, failedRules, [...new Set(findings.map((f) => f.ruleId))]]).toEqual([0, 0, [], ['copper-not-checked', 'rating-not-available', 'joined-by-area']]);
  });
  it('says which connections rest on a copper area alone, because its fill is not worked out', () => {
    const { unproven } = routingOf(example);
    expect(new Set(unproven.map((w) => w.netId))).toEqual(new Set(['n-5v', 'n-gnd']));
    // Without the areas these are exactly the connections that are open.
    const noPlane = routingOf({ ...example, pcb: { ...example.pcb, zones: [] } });
    expect([noPlane.open.length, noPlane.unproven]).toEqual([unproven.length, []]);
    const said = validateProject(example).findings.filter((f) => ['joined-by-area', 'not-routed'].includes(f.ruleId));
    expect(said).toMatchObject([{ ruleId: 'joined-by-area', assessment: 'unverified', message: expect.stringContaining('not confirmed') }]);
  });
  it('is one line fewer than the pads of each net when there is no copper', () => {
    const bare = { ...example, pcb: { ...example.pcb, tracks: [], vias: [], zones: [] } };
    expect(routingOf(bare).open).toHaveLength(24 - 7);
  });
  it('comes back when a part moves away from its tracks, or a plane is gone', () => {
    const moved = { ...example, pcb: { ...example.pcb, footprints: example.pcb.footprints.map((f) => (f.componentId === 'r3' ? { ...f, position: { x: mm(11), y: mm(5) } } : f)) } };
    expect(new Set(routingOf(moved).open.map((w) => w.netId))).toEqual(new Set(['n-out', 'n-led']));
    const noPlane = { ...example, pcb: { ...example.pcb, zones: [] } };
    expect(new Set(routingOf(noPlane).open.map((w) => w.netId))).toEqual(new Set(['n-5v', 'n-gnd']));
  });
  it('does not take a plane of another net for a connection', () => {
    const groundOnly = { ...example, pcb: { ...example.pcb, zones: example.pcb.zones.filter((z) => z.netId === 'n-gnd') } };
    expect(new Set(routingOf(groundOnly).open.map((w) => w.netId))).toEqual(new Set(['n-5v']));
  });
  it('does not join copper on different layers', () => {
    const noVias = { ...example, pcb: { ...example.pcb, vias: [] } };
    expect(routingOf(noVias).open.some((w) => w.netId === 'n-timing')).toBe(true);
  });
});

describe('a project saved by 0.5.0', () => {
  const text = readFileSync('tests/fixtures/format4-project.cforge.json', 'utf8');
  it('opens with nothing changed but the format number', () => {
    const raw = JSON.parse(text).project;
    expect(raw.formatVersion).toBe(4);
    const opened = importProject(text);
    expect(opened).toEqual({ ok: true, value: { ...raw, formatVersion: 7, guardrails: { severities: [] } } });
    expect(opened.ok && [countCopperLayers(opened.value.pcb), stackupOf(opened.value.pcb).stated]).toEqual([4, false]);
  });
  it('is refused, not guessed at, when a field is damaged', () => {
    const file = JSON.parse(text);
    file.project.pcb.corners = { style: 'wavy', size: 1 };
    expect(importProject(JSON.stringify(file)).ok).toBe(false);
  });
});
