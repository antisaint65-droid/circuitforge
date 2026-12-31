import { create } from 'zustand';
import { mm } from '@/shared/core/units';
import type { BoardView, LayerLook } from './boardScene';
import type { CameraAsk } from './View3D';

export type BoardTab = 'selected' | 'parts' | 'layers' | 'board' | 'checks';

/**
 * How the person is looking at the board. None of this is design data: closing
 * the app loses it and the project does not change.
 */
export interface BoardLook {
  tab: BoardTab;
  selected: string | null;
  holeId: string | null;
  netId: string | null;
  layers: Readonly<Record<string, LayerLook>>;
  solo: string | null;
  exploded: number;
  substrate: number;
  parts: number;
  airwires: boolean;
  unproven: boolean;
  /** Nanometres. Zero moves freely. */
  grid: number;
  cut: { axis: 'x' | 'y'; at: number } | null;
  camera: CameraAsk;
  wide: boolean;
}
const SOLID: Pick<BoardLook, 'layers' | 'solo' | 'exploded' | 'substrate' | 'parts' | 'cut'> = { layers: {}, solo: null, exploded: 0, substrate: 1, parts: 1, cut: null };
export const DEFAULT_LOOK: BoardLook = { ...SOLID, tab: 'parts', selected: null, holeId: null, netId: null, airwires: true, unproven: false, grid: mm(0.5), camera: { preset: 'isometric' }, wide: false };

const SHEER: Record<string, number> = { mask: 0.1, silkscreen: 0.3 };
const INNER = 0.22;
/** See through the board without taking it apart. */
export function xray(layers: readonly { id: string; kind: string }[]): typeof SOLID {
  const coppers = layers.filter((l) => l.kind === 'copper');
  return {
  ...SOLID,
  layers: Object.fromEntries(
    layers.flatMap((l) => {
      // Planes fill whole layers, so inner copper is faint or it would hide everything under it.
      const opacity = SHEER[l.kind] ?? (l.kind === 'copper' && l !== coppers[0] ? (l === coppers.at(-1) ? 0.45 : INNER) : null);
      return opacity === null ? [] : [[l.id, { visible: true, opacity }]];
    }),
  ),
  substrate: 0.12,
  parts: 0.22,
  };
}
export const solid = (): typeof SOLID => SOLID;
/** Anything other than an ordinary, whole board. */
export const isXray = (look: BoardLook): boolean => look.substrate < 0.6;

interface BoardSession {
  projectId: string | null;
  look: BoardLook;
  /** Another project starts from the ordinary view: its layers and parts are not these. */
  set(projectId: string, change: Partial<BoardLook>): void;
  setLayer(projectId: string, layerId: string, change: Partial<LayerLook>): void;
}
export const useSession = create<BoardSession>()((set) => {
  const lookFor = (s: BoardSession, projectId: string) => (s.projectId === projectId ? s.look : DEFAULT_LOOK);
  return {
    projectId: null,
    look: DEFAULT_LOOK,
    set: (projectId, change) => set((s) => ({ projectId, look: { ...lookFor(s, projectId), ...change } })),
    setLayer: (projectId, layerId, change) =>
      set((s) => {
        const look = lookFor(s, projectId);
        return { projectId, look: { ...look, layers: { ...look.layers, [layerId]: { visible: true, opacity: 1, ...look.layers[layerId], ...change } } } };
      }),
  };
});

export const viewOf = ({ layers, solo, exploded, substrate, parts, airwires, unproven, netId }: BoardLook): BoardView => ({ layers, solo, exploded, substrate, parts, airwires, unproven, netId });
