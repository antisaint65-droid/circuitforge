import { describe, expect, it } from 'vitest';
import { checkStrict, type Schema } from '../core/schema';
import { createFromTemplate } from '../project/templates';
import { validateProject } from '../validation/engine';
import { toDiagnostics } from '../validation/diagnostic';
import { MODEL_SCHEMAS } from './models';

const project = createFromTemplate('led-indicator', { name: 'Sample' }, 1000);
const point = { x: 0, y: 0 };
const stamped = { createdAt: 1, updatedAt: 1 };
const record = { schemaVersion: 1, id: 'rec1', projectId: project.id, projectRevision: 0, ...stamped };
const pad = { id: 'a', number: '1', shape: 'rect', mount: 'smd', position: point, width: 1, height: 1, rotation: 0 };

/** One valid example of every model the engineering core promises. */
const SAMPLES: Record<keyof typeof MODEL_SCHEMAS, Record<string, unknown>> = {
  Project: project,
  ProjectRevision: { schemaVersion: 1, id: 'rev1', projectId: 'p', revision: 1, parentRevision: 0, createdAt: 1, formatVersion: 3, changes: [{ label: 'x', source: 'hub', slices: [] }] },
  Schematic: project.schematic,
  PCB: project.pcb,
  BoardLayer: project.pcb.layers[0]!,
  Component: project.components[0]!,
  Footprint: { id: 'f', version: 1, name: 'F', source: 'user', pads: [pad] },
  Symbol: { id: 's', version: 1, name: 'S', source: 'user', width: 1, height: 1, pins: [{ pinId: 'p1', unit: 1, position: point, side: 'left' }] },
  Pin: project.definitions[0]!.pins[0]!,
  Net: project.connectivity.nets[0]!,
  Trace: { id: 't', netId: 'n', layerId: 'l', width: 1, start: point, end: point },
  Via: { id: 'v', netId: 'n', position: point, diameter: 2, drill: 1 },
  Pad: pad,
  DesignRule: { id: 'r', ...stamped, name: 'R', kind: 'clearance', minimum: 1, scope: 'board', enabled: true },
  GuardrailDiagnostic: toDiagnostics(project, validateProject(project), 1)[0]!,
  SimulationResult: {
    ...record, kind: 'simulation_result', setupId: 's', engineId: 'e', engineVersion: '1', faultIds: [], warnings: [],
    axis: { name: 'time', unit: 's', values: new Float64Array([0, 1]) },
    traces: [{ probeId: 'p', unit: 'V', values: new Float64Array([0, 5]) }],
  },
  Fault: { id: 'f', ...stamped, name: 'F', kind: 'short', netIds: ['a', 'b'], parameters: {}, enabled: true },
  FirmwareImage: { ...record, kind: 'firmware_image', targetId: 't', platform: 'x', toolchainId: 'c', format: 'bin', data: new Uint8Array([1]), sha256: 'ab' },
  ManufacturingJob: { id: 'j', ...stamped, name: 'J', status: 'draft', projectRevision: 0, outputs: ['gerber'], boardQuantity: 5, finish: 'enig' },
  EducationalProgress: { schemaVersion: 1, ...stamped, lessons: { a: { status: 'opened', firstOpenedAt: 1 } } },
};

describe('every engineering model', () => {
  for (const [name, sample] of Object.entries(SAMPLES)) {
    const schema = MODEL_SCHEMAS[name as keyof typeof MODEL_SCHEMAS] as unknown as Schema<unknown>;
    it(`${name} accepts a valid example and rejects damaged ones`, () => {
      expect(checkStrict(schema, sample)).toEqual({ ok: true, value: sample });
      for (const bad of [null, [], 'text', {}, { ...sample, unexpected: 1 }]) expect(checkStrict(schema, bad).ok).toBe(false);
      const [first] = Object.keys(sample);
      expect(checkStrict(schema, { ...sample, [first!]: { wrong: true } }).ok).toBe(false);
    });
  }
  it('has an identity, apart from the parts of a project that have only one', () => {
    const without = Object.entries(SAMPLES).filter(([, sample]) => !('id' in sample)).map(([name]) => name);
    expect(without).toEqual(['Schematic', 'PCB', 'EducationalProgress']);
  });
  it('states its schema version if it is stored on its own', () => {
    for (const name of ['ProjectRevision', 'GuardrailDiagnostic', 'SimulationResult', 'FirmwareImage', 'EducationalProgress'] as const) {
      expect(SAMPLES[name]).toHaveProperty('schemaVersion');
    }
    expect(SAMPLES.Project).toHaveProperty('formatVersion');
  });
});
