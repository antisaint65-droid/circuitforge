import { countCopperLayers } from '../pcb/model';
import type { DesignSlice, ProjectDocument } from './model';

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** A one-line, plain-language summary of each slice, always computed from the project itself. */
export const SLICES: Record<DesignSlice, { label: string; describe: (doc: ProjectDocument) => string }> = {
  definitions: { label: 'Part definitions', describe: (d) => plural(d.definitions.length, 'definition') },
  components: { label: 'Components', describe: (d) => plural(d.components.length, 'component') },
  connectivity: {
    label: 'Connections',
    describe: (d) =>
      `${plural(d.connectivity.nets.length, 'net')}, ${plural(d.connectivity.netClasses.length, 'net class', 'net classes')}`,
  },
  schematic: {
    label: 'Schematic',
    describe: (d) =>
      `${plural(d.schematic.sheets.length, 'sheet')}, ${plural(
        d.schematic.sheets.reduce((n, sheet) => n + sheet.symbols.length, 0),
        'placed symbol',
      )}`,
  },
  pcb: {
    label: 'Board',
    describe: (d) => `${plural(countCopperLayers(d.pcb), 'copper layer')}, ${plural(d.pcb.footprints.length, 'placed footprint')}`,
  },
  simulation: { label: 'Simulations', describe: (d) => plural(d.simulation.setups.length, 'setup') },
  firmware: {
    label: 'Firmware',
    describe: (d) => `${plural(d.firmware.targets.length, 'target')}, ${plural(d.firmware.files.length, 'file')}`,
  },
  mechanical: {
    label: 'Mechanical',
    describe: (d) => `${d.mechanical.enclosure ? '1 enclosure' : 'No enclosure'}, ${plural(d.mechanical.mountingHoles.length, 'mounting hole')}`,
  },
  shapes: {
    label: 'Symbols and footprints',
    describe: (d) => `${plural(d.shapes.symbols.length, 'symbol')}, ${plural(d.shapes.footprints.length, 'footprint')}`,
  },
  guardrails: {
    label: 'Check settings',
    describe: (d) => `${d.guardrails.profile?.name ?? 'No manufacturing profile'}, ${plural(d.guardrails.severities.length, 'changed check')}`,
  },
  designRules: { label: 'Extra design rules', describe: (d) => plural(d.designRules.length, 'rule') },
  faults: { label: 'Test faults', describe: (d) => plural(d.faults.length, 'fault') },
  manufacturing: { label: 'Manufacturing', describe: (d) => plural(d.manufacturing.jobs.length, 'job') },
};
