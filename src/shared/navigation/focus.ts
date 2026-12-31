import { create } from 'zustand';
import type { Place } from '../validation/model';

/** "Take me there", from a finding to whichever studio can show it. */
export interface Focus {
  projectId: string;
  place: Place;
  /** Highlighted along with the spot. */
  netId: string | null;
}
interface FocusStore {
  /** Waits here while the studio opens. A studio takes it once. */
  wanted: Focus | null;
  ask(focus: Focus): void;
  /** What this studio was asked to show, if anything. It is gone afterwards. */
  take(projectId: string, view: Place['view']): Focus | null;
}
/** How the person is looking at things, never design data. */
export const useFocus = create<FocusStore>()((set, get) => ({
  wanted: null,
  ask: (wanted) => set({ wanted }),
  take(projectId, view) {
    const { wanted } = get();
    if (!wanted || wanted.projectId !== projectId || wanted.place.view !== view) return null;
    set({ wanted: null });
    return wanted;
  },
}));
