/** Stable ids: they appear in routes and in saved settings, so never rename one. */
export const STUDIO_IDS = ['board3d', 'schematic', 'testbench', 'firmware', 'library', 'mechanical'] as const;
export type StudioId = (typeof STUDIO_IDS)[number];
