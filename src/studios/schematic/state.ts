import { create } from 'zustand';
import type { Point } from '@/shared/core/geometry';
import type { WireTarget } from '@/shared/engineering/schematicCommands';

export type SchematicTab = 'selected' | 'parts' | 'sheets' | 'nets' | 'board' | 'checks';
export type Tool = 'select' | 'wire' | 'label' | 'power' | 'ground' | 'open';
/** Which part of a sheet is on screen: its corner in millimetres, and pixels to a millimetre. */
export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

/** How the person is looking at the drawing. None of it is design data. */
export interface SchematicLook {
  tab: SchematicTab;
  sheetId: string | null;
  tool: Tool;
  selected: readonly string[];
  /** Tapping adds to the selection instead of replacing it. */
  several: boolean;
  netId: string | null;
  /** A wire with one end placed. */
  wire: { from: WireTarget; at: Point; via: readonly Point[] } | null;
  views: Readonly<Record<string, Viewport>>;
  wide: boolean;
}
export const DEFAULT_LOOK: SchematicLook = { tab: 'parts', sheetId: null, tool: 'select', selected: [], several: false, netId: null, wire: null, views: {}, wide: false };

interface Session {
  projectId: string | null;
  look: SchematicLook;
  /** Another project starts afresh: its sheets and parts are not these. */
  set(projectId: string, change: Partial<SchematicLook> | ((look: SchematicLook) => Partial<SchematicLook>)): void;
}
export const useSession = create<Session>()((set) => ({
  projectId: null,
  look: DEFAULT_LOOK,
  set: (projectId, change) =>
    set((s) => {
      const look = s.projectId === projectId ? s.look : DEFAULT_LOOK;
      return { projectId, look: { ...look, ...(typeof change === 'function' ? change(look) : change) } };
    }),
}));
