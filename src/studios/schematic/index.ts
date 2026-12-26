import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'schematic',
  name: 'CircuitForge Schematic Studio',
  shortName: 'Schematic',
  tagline: 'Draw the circuit that every other studio works from.',
  status: 'ready',
  reads: ['definitions', 'components', 'connectivity', 'schematic', 'shapes', 'pcb'],
  writes: ['definitions', 'components', 'connectivity', 'schematic', 'shapes'],
  needsProject: true,
  planned: [],
  load: () => import('./Studio'),
};
