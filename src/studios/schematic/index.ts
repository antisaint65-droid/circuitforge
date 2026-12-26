import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'schematic',
  name: 'CircuitForge Schematic Studio',
  shortName: 'Schematic',
  tagline: 'Draw the circuit that every other studio works from.',
  status: 'ready',
  reads: ['definitions', 'components', 'connectivity', 'schematic', 'shapes', 'pcb'],
  writes: ['definitions', 'components', 'connectivity', 'schematic', 'shapes'],
  /** Placing parts and noting what changed. Any other board edit belongs to the 3D Studio. */
  commands: ['board.sync'],
  needsProject: true,
  planned: [],
  load: () => import('./Studio'),
};
