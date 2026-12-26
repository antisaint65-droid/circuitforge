import { beforeEach, describe, expect, it } from 'vitest';
import { type Bench, builtin, openBench } from '../../../tests/fixtures/studio';
import type { EngineeringCommand } from '../engineering/commands';
import { exportProject, importProject } from '../project/exchange';
import { createFromTemplate } from '../project/templates';
import { compareBoard, reverseAnnotation } from './annotation';
import { findCopperConflicts } from './copper';

let bench: Bench;
beforeEach(async () => {
  bench = await openBench('schematic', createFromTemplate('routed-board', { name: 'Blinker' }));
});
const found = () => compareBoard(bench.project());
const part = (reference: string) => bench.project().components.find((c) => c.reference === reference)!;
const pin = (reference: string, number: string) => {
  const { id, definitionId } = part(reference);
  return { componentId: id, pinId: bench.project().definitions.find((d) => d.id === definitionId)!.pins.find((p) => p.number === number)!.id };
};
const net = (name: string) => bench.project().connectivity.nets.find((n) => n.name === name)!;
/** Accepts everything and takes nothing off. */
const update = (more: { place?: string[]; removeCopper?: string[] } = {}) => bench.run({ type: 'board.sync', place: found().ready, accept: found().conflicts.map((c) => c.id), ...more });

describe('updating the board from the schematic', () => {
  it('has nothing to say about a board that matches, and does not guess at an older history', () => {
    expect(found()).toMatchObject({ since: null, settled: true, conflicts: [], ready: [] });
  });
  it('places new parts on free board, with their nets, in one undo step', () => {
    const { id } = bench.run({ type: 'component.add', ...builtin('cf-vishay-crcw0805'), reference: 'R9' });
    bench.run({ type: 'pin.connect', netId: net('GND').id, pin: pin('R9', '1') });
    expect(found()).toMatchObject({ ready: [id], settled: false, parts: { added: [{ reference: 'R9' }] } });
    const before = bench.project();
    update();
    expect(bench.project().pcb.footprints.filter((f) => f.componentId === id)).toHaveLength(1);
    expect(found()).toMatchObject({ settled: true, since: { revision: before.revision } });
    bench.studio.undo();
    expect(bench.project().pcb).toEqual(before.pcb);
  });
  it('lists every kind of change since the last update', () => {
    update();
    bench.run({ type: 'component.update', componentId: part('R1').id, reference: 'R7', value: '22 kΩ' });
    bench.run({ type: 'component.remove', componentId: part('C2').id });
    bench.run({ type: 'net.create', name: 'NEW' });
    bench.run({ type: 'net.update', netId: net('OUT').id, name: 'PULSE' });
    bench.run({ type: 'pin.disconnect', pin: pin('D1', '1') });
    const { parts, nets } = found();
    expect(parts.changed).toMatchObject([{ reference: 'R7', changes: ['was R1', 'value 10 kΩ is now 22 kΩ'] }]);
    expect(parts.removed.map((p) => p.reference)).toEqual(['C2']);
    expect(nets.added.map((n) => n.name)).toEqual(['NEW']);
    expect(nets.changed.find((n) => n.name === 'PULSE')!.changes).toEqual(['was OUT']);
    expect(nets.changed.flatMap((n) => n.changes).join()).toMatch(/left by .*D1 pin 1/);
  });
  it('warns about copper that now touches another net, and refuses until it was seen', () => {
    update();
    // R3 pin 1 moves from OUT to +5V, but its track is still there.
    const moved = pin('R3', '1');
    bench.run({ type: 'pin.connect', netId: net('+5V').id, pin: moved, approve: ['move'] });
    const [conflict] = found().conflicts;
    expect(conflict!.message).toMatch(/^Copper of OUT \(\d+ track pieces?.*\) touches R3 pad 1, which is on another net now\.$/);
    expect(bench.refusal({ type: 'board.sync', place: [], accept: [] })).toBe('Look at these first.');
    expect(bench.refusal({ type: 'board.sync', place: [], accept: ['copper/other'] })).toBe('Look at these first.');
    const before = bench.project().pcb;
    update();
    expect(bench.project().pcb.tracks).toEqual(before.tracks);
    // Accepting is not solving: it is still there, and still said.
    expect(found().conflicts).toHaveLength(1);
    update({ removeCopper: [conflict!.id] });
    expect(bench.project().pcb.tracks).toHaveLength(before.tracks.length - conflict!.copper!.tracks.length);
    expect(found().conflicts).toEqual([]);
    expect(bench.refusal({ type: 'board.sync', place: [], accept: [], removeCopper: [conflict!.id] })).toContain('not in the way any more');
  });
  it('says when a part has no footprint, and when a locked one changed under it', () => {
    update();
    const bare = { ...builtin('cf-resistor').definition, id: 'bare', packages: undefined, footprintRef: undefined };
    const { id } = bench.run({ type: 'component.add', definition: bare, reference: 'R20' });
    expect(found().conflicts).toEqual([{ id: `footprint/${id}`, message: 'R20 has no footprint, so it cannot go on the board yet.' }]);
    expect(bench.refusal({ type: 'board.sync', place: [id], accept: [`footprint/${id}`] })).toContain('no footprint');
    update();
    expect(found().conflicts).toEqual([]);
  });
  it('says when a locked part got another footprint', () => {
    update();
    const doc = bench.project();
    const placed = doc.pcb.footprints[0]!;
    const { reference } = doc.components.find((c) => c.id === placed.componentId)!;
    // As if the last update had seen another footprint on it.
    const seen = (locked: boolean) =>
      compareBoard({
        ...doc,
        pcb: {
          ...doc.pcb,
          footprints: doc.pcb.footprints.map((f) => (f === placed ? { ...f, locked } : f)),
          synced: { ...doc.pcb.synced!, parts: doc.pcb.synced!.parts.map((p) => (p.componentId === placed.componentId ? { ...p, footprintRef: 'another' } : p)) },
        },
      });
    expect(seen(false)).toMatchObject({ conflicts: [], parts: { changed: [{ reference }] } });
    expect(seen(true).conflicts).toEqual([{ id: `locked/${placed.componentId}`, message: `${reference} is locked in place, but its footprint changed under it.` }]);
  });
  it('calls copper stray when it touches or reaches nothing, not when it is only close', () => {
    const doc = bench.project();
    const strict = { ...doc, pcb: { ...doc.pcb, designRules: { ...doc.pcb.designRules, minClearance: 5_000_000 } } };
    expect(findCopperConflicts(strict).length).toBeGreaterThan(0);
    expect(compareBoard(strict).conflicts).toEqual([]);
    const out = net('OUT');
    const bare = {
      ...doc,
      pcb: { ...doc.pcb, footprints: [], tracks: doc.pcb.tracks.filter((t) => t.netId === out.id), vias: [], zones: [] },
      connectivity: { ...doc.connectivity, nets: doc.connectivity.nets.map((n) => (n.id === out.id ? { ...n, pins: [] } : n)) },
    };
    const [left] = compareBoard(bare).conflicts.filter((c) => c.copper);
    expect(left!.message).toContain('is left on a net with nothing connected to it');
    expect(left!.copper!.tracks).toEqual(bare.pcb.tracks.map((t) => t.id));
  });
  it('never asks about a part that is not for the board', () => {
    const { id } = bench.run({ type: 'component.add', ...builtin('cf-vishay-crcw0805'), reference: 'R9' });
    expect(found().ready).toEqual([id]);
    bench.run({ type: 'component.update', componentId: id, offBoard: true });
    expect(found()).toMatchObject({ settled: true, ready: [], conflicts: [] });
    expect(bench.refusal({ type: 'board.sync', place: [id], accept: [] })).toContain('not for it');
    const board = (command: EngineeringCommand) => {
      const result = bench.app.execute(command);
      return result.ok ? 'accepted' : result.error.message;
    };
    expect(board({ type: 'placement.add', componentId: id, position: { x: 0, y: 0 } })).toBe('R9 is marked as not for the board.');
    expect(bench.refusal({ type: 'component.update', componentId: part('R1').id, offBoard: true })).toBe('R1 is on the board. Take it off there first.');
    bench.run({ type: 'component.update', componentId: id, offBoard: false });
    expect(part('R9')).not.toHaveProperty('offBoard');
    expect(found().ready).toEqual([id]);
  });
  it('may not be used to edit the board in any other way', () => {
    const placement = bench.project().pcb.footprints[0]!;
    expect(bench.refusal({ type: 'placement.update', placementId: placement.id, rotation: 90 })).toContain('may not run');
  });
  it('survives a backup and coming back from it', () => {
    update();
    const again = importProject(exportProject(bench.project(), 1));
    expect(again.ok && again.value.pcb.synced).toEqual(bench.project().pcb.synced);
  });
  it('does not pretend to work in the other direction', () => {
    expect(reverseAnnotation.propose(bench.project())).toMatchObject({ ok: false });
  });
});
