import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'mechanical',
  name: 'CircuitForge Mechanical Studio',
  shortName: 'Mechanical',
  tagline: 'Fit the board into an enclosure that goes together.',
  status: 'planned',
  reads: ['definitions', 'components', 'pcb', 'mechanical'],
  writes: ['mechanical'],
  needsProject: true,
  planned: [
    'Parametric enclosures sized from the board',
    'Mounting holes and standoffs',
    'Connector cut-outs',
    'Collision checks for tall parts',
    'STEP and STL export',
  ],
  load: () => import('./Studio'),
};
