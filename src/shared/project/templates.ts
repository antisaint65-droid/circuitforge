import { BUILTIN_COMPONENTS } from '../components/catalog';
import type { ComponentInstance } from '../components/model';
import { createProjectDocument, type ProjectDocument } from './model';

export type TemplateId = 'blank' | 'led-indicator';

export const PROJECT_TEMPLATES: readonly { id: TemplateId; name: string; description: string }[] = [
  { id: 'blank', name: 'Blank project', description: 'Empty design with a 2-layer, 1.6 mm board setup.' },
  {
    id: 'led-indicator',
    name: 'LED indicator example',
    description: '5 V input, resistor and LED, already connected.',
  },
];

export function createFromTemplate(
  template: TemplateId,
  input: { name: string; description?: string },
  now = Date.now(),
): ProjectDocument {
  const doc = createProjectDocument(input, now);
  if (template === 'blank') return doc;

  const part = (id: string, definitionId: string, reference: string, value: string): ComponentInstance => ({
    id,
    definitionId,
    reference,
    value,
    parameters: {},
    doNotPopulate: false,
  });
  const used = ['cf-power-input-2', 'cf-resistor', 'cf-led'];
  return {
    ...doc,
    definitions: structuredClone(BUILTIN_COMPONENTS.filter((d) => used.includes(d.id))),
    components: [
      part('j1', 'cf-power-input-2', 'J1', '5 V DC'),
      part('r1', 'cf-resistor', 'R1', '330 Ω'),
      part('d1', 'cf-led', 'D1', 'Red'),
    ],
    connectivity: {
      ...doc.connectivity,
      nets: [
        {
          id: 'n-5v',
          kind: 'power',
          name: '+5V',
          netClassId: 'default',
          nominalVoltage: 5,
          pins: [
            { componentId: 'j1', pinId: 'p1' },
            { componentId: 'r1', pinId: 'p1' },
          ],
        },
        {
          id: 'n-led',
          kind: 'signal',
          name: 'LED_A',
          netClassId: 'default',
          pins: [
            { componentId: 'r1', pinId: 'p2' },
            { componentId: 'd1', pinId: 'p2' },
          ],
        },
        {
          id: 'n-gnd',
          kind: 'ground',
          name: 'GND',
          netClassId: 'default',
          nominalVoltage: 0,
          pins: [
            { componentId: 'd1', pinId: 'p1' },
            { componentId: 'j1', pinId: 'p2' },
          ],
        },
      ],
    },
  };
}
