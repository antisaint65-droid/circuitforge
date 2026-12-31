import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'board3d',
  name: 'CircuitForge 3D Studio',
  shortName: '3D Studio',
  tagline: 'Place parts on the board and look inside it in three dimensions.',
  status: 'ready',
  reads: ['definitions', 'components', 'connectivity', 'pcb', 'mechanical', 'shapes', 'designRules', 'manufacturing'],
  writes: ['pcb', 'designRules', 'manufacturing', 'guardrails'],
  commands: ['component.add', 'definition.update', 'mounting_hole.add', 'mounting_hole.update', 'mounting_hole.remove'],
  needsProject: true,
  planned: [],
  load: () => import('./Studio'),
  measure: () => import('./View3D').then((m) => m.measure),
};
