import { deepFreeze } from '../core/immutable';
import type { ComponentDefinition, Pin, PinType } from './model';

const pin = (number: string, name: string, type: PinType): Pin => ({
  id: `p${number}`,
  number,
  name,
  type,
  required: true,
});

/**
 * A seed catalogue: just enough real parts to exercise the shared models.
 * The Component Library studio will replace this with a searchable store.
 * Frozen, because projects take copies and nothing may edit the original.
 */
export const BUILTIN_COMPONENTS: readonly ComponentDefinition[] = deepFreeze([
  {
    id: 'cf-resistor',
    version: 1,
    name: 'Resistor',
    description: 'Two-terminal resistor',
    category: 'passive',
    referencePrefix: 'R',
    pins: [pin('1', '1', 'passive'), pin('2', '2', 'passive')],
    source: 'builtin',
    specifications: [],
    footprintRef: 'Resistor_SMD:R_0805_2012Metric',
    simulationModel: { kind: 'primitive', ref: 'R' },
  },
  {
    id: 'cf-capacitor',
    version: 1,
    name: 'Capacitor',
    description: 'Non-polarised capacitor',
    category: 'passive',
    referencePrefix: 'C',
    pins: [pin('1', '1', 'passive'), pin('2', '2', 'passive')],
    source: 'builtin',
    specifications: [],
    footprintRef: 'Capacitor_SMD:C_0805_2012Metric',
    simulationModel: { kind: 'primitive', ref: 'C' },
  },
  {
    id: 'cf-led',
    version: 1,
    name: 'LED',
    description: 'Light-emitting diode',
    category: 'semiconductor',
    referencePrefix: 'D',
    pins: [pin('1', 'K', 'passive'), pin('2', 'A', 'passive')],
    source: 'builtin',
    specifications: [],
    footprintRef: 'LED_SMD:LED_0805_2012Metric',
    simulationModel: { kind: 'primitive', ref: 'D' },
  },
  {
    id: 'cf-power-input-2',
    // 2: pins state which is power and which is ground.
    version: 2,
    name: 'Power input, 2-pin',
    description: 'Two-pin header that brings supply power onto the board',
    category: 'connector',
    referencePrefix: 'J',
    pins: [
      { ...pin('1', 'V+', 'power_out'), role: 'power' },
      { ...pin('2', 'GND', 'power_out'), role: 'ground' },
    ],
    source: 'builtin',
    specifications: [],
    footprintRef: 'Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical',
  },
]);
