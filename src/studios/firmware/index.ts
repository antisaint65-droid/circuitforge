import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'firmware',
  name: 'CircuitForge Firmware Studio',
  shortName: 'Firmware',
  tagline: 'Write the code that runs on your board.',
  status: 'planned',
  reads: ['definitions', 'components', 'connectivity', 'firmware'],
  writes: ['firmware'],
  needsProject: true,
  planned: [
    'Code editor made for a phone',
    'Pin map linked to the schematic',
    'Build and flash through pluggable toolchains',
    'Serial monitor',
  ],
  load: () => import('./Studio'),
};
