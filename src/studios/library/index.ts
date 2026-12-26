import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'library',
  name: 'CircuitForge Component Library',
  shortName: 'Library',
  tagline: 'Find parts, or make your own, with symbol, footprint and 3D model together.',
  status: 'planned',
  reads: ['definitions', 'components', 'shapes'],
  writes: ['definitions', 'shapes'],
  needsProject: false,
  planned: [
    'Search and filter by value and package',
    'Symbol, footprint and pin editor',
    'KiCad library import',
    'Datasheet links and lifecycle status',
  ],
  load: () => import('./Studio'),
};
