import type { StudioManifest } from '@/shared/studio/contract';

export const manifest: StudioManifest = {
  id: 'testbench',
  name: 'CircuitForge Test Bench',
  shortName: 'Test Bench',
  tagline: 'Simulate the circuit and measure it with virtual instruments.',
  status: 'planned',
  reads: ['definitions', 'components', 'connectivity', 'simulation', 'faults'],
  writes: ['simulation', 'faults'],
  needsProject: true,
  planned: [
    'DC, AC and transient analysis',
    'Virtual oscilloscope and multimeter',
    'Probes attached to real nets',
    'Side-by-side comparison of runs',
  ],
  load: () => import('./Studio'),
};
