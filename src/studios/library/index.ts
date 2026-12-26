import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'library',
  name: 'CircuitForge Component Library',
  shortName: 'Library',
  tagline: 'Find parts, or make your own, with symbol, footprint and 3D model together.',
  status: 'ready',
  reads: ['definitions', 'components', 'connectivity', 'shapes'],
  writes: ['definitions', 'shapes'],
  editsLibrary: true,
  needsProject: false,
  planned: [],
  load: () => import('./Studio'),
};
