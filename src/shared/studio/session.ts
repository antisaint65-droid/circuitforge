import { create } from 'zustand';

/** What a placeholder studio remembers while the app is open. */
export interface PlaceholderSession {
  /** Null until the person picks one. */
  view: 'plan' | 'data' | null;
  setView(view: 'plan' | 'data'): void;
}

/**
 * Each studio creates its own instance in its own state.ts and swaps it for a
 * real store when it is built. Design data never goes in a session store: it
 * belongs to the project.
 */
export const createPlaceholderSession = () =>
  create<PlaceholderSession>()((set) => ({ view: null, setView: (view) => set({ view }) }));
