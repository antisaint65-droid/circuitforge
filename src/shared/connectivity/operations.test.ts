import { describe, expect, it } from 'vitest';
import { createFromTemplate } from '../project/templates';
import { buildNetlist, connectPin, disconnectPin, findNetOfPin, mergeNets, removeComponentPins } from './operations';

const doc = createFromTemplate('led-indicator', { name: 'LED' });
const c = doc.connectivity;
const ledAnode = { componentId: 'd1', pinId: 'p2' };

describe('connectivity', () => {
  it('moves a pin instead of putting it on two nets', () => {
    const moved = connectPin(c, 'n-5v', ledAnode);
    if (!moved.ok) throw new Error(moved.error);
    expect(findNetOfPin(moved.value, ledAnode)?.id).toBe('n-5v');
    expect(moved.value.nets.filter((n) => n.pins.some((p) => p.componentId === 'd1' && p.pinId === 'p2'))).toHaveLength(1);
  });
  it('does not mutate its input', () => {
    connectPin(c, 'n-5v', ledAnode);
    disconnectPin(c, ledAnode);
    expect(findNetOfPin(c, ledAnode)?.id).toBe('n-led');
  });
  it('refuses unknown nets', () => {
    expect(connectPin(c, 'nope', ledAnode).ok).toBe(false);
    expect(mergeNets(c, 'n-5v', 'nope').ok).toBe(false);
  });
  it('merges nets without losing pins', () => {
    const merged = mergeNets(c, 'n-5v', 'n-led');
    if (!merged.ok) throw new Error(merged.error);
    expect(merged.value.nets.map((n) => n.id)).toEqual(['n-5v', 'n-gnd']);
    expect(merged.value.nets[0]!.pins).toHaveLength(4);
  });
  it('forgets a deleted component', () => {
    expect(removeComponentPins(c, 'r1').nets.flatMap((n) => n.pins).some((p) => p.componentId === 'r1')).toBe(false);
  });
  it('builds a netlist by pad number', () => {
    expect(buildNetlist(c, doc.components, doc.definitions)).toEqual([
      { reference: 'J1', value: '5 V DC', definitionId: 'cf-power-input-2', pads: { '1': '+5V', '2': 'GND' } },
      { reference: 'R1', value: '330 Ω', definitionId: 'cf-resistor', pads: { '1': '+5V', '2': 'LED_A' } },
      { reference: 'D1', value: 'Red', definitionId: 'cf-led', pads: { '1': 'GND', '2': 'LED_A' } },
    ]);
  });
});
