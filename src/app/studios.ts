import type { StudioManifest } from '@/shared/studio/contract';
import { manifest as board3d } from '@/studios/board3d';
import { manifest as firmware } from '@/studios/firmware';
import { manifest as library } from '@/studios/library';
import { manifest as mechanical } from '@/studios/mechanical';
import { manifest as schematic } from '@/studios/schematic';
import { manifest as testbench } from '@/studios/testbench';

/** The only place that knows which studios exist. */
export const STUDIOS: readonly StudioManifest[] = [schematic, board3d, testbench, firmware, library, mechanical];
