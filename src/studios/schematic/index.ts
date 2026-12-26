import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'schematic',
  name: 'CircuitForge Schematic Studio',
  shortName: 'Schematic',
  tagline: 'Draw the circuit that every other studio works from.',
  status: 'planned',
  reads: ['definitions', 'components', 'connectivity', 'schematic', 'shapes'],
  writes: ['definitions', 'components', 'connectivity', 'schematic', 'shapes'],
  needsProject: true,
  planned: [
    'Touch-first symbol placement and wiring',
    'Multiple sheets with shared nets',
    'Net names and net classes',
    'Live electrical checks (ERC)',
    'KiCad schematic import and export',
  ],
  load: () => import('./Studio'),
};
