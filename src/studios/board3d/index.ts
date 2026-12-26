import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'board3d',
  name: 'CircuitForge 3D Studio',
  shortName: '3D Studio',
  tagline: 'Lay out the board and see it in three dimensions.',
  status: 'planned',
  reads: ['definitions', 'components', 'connectivity', 'pcb', 'mechanical', 'shapes', 'designRules', 'manufacturing'],
  writes: ['pcb', 'designRules', 'manufacturing'],
  commands: ['component.add', 'definition.update', 'mounting_hole.add', 'mounting_hole.update', 'mounting_hole.remove'],
  needsProject: true,
  planned: [
    'Footprint placement on a real 3D board',
    'Track, via and copper-zone routing',
    'Live design-rule checks while you route',
    'Layer stack-up view',
    'Fabrication output: Gerber and drill files',
  ],
  load: () => import('./Studio'),
};
