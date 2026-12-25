import { create } from 'zustand';

/** What a placeholder studio remembers while the app is open. */
export interface PlaceholderSession {
  view: 'plan' | 'data';
  setView(view: PlaceholderSession['view']): void;
}

/**
 * Each studio creates its own instance in its own state.ts and swaps it for a
 * real store when it is built. Design data never goes in a session store: it
 * belongs to the project.
 */
export const createPlaceholderSession = () =>
  create<PlaceholderSession>()((set) => ({ view: 'plan', setView: (view) => set({ view }) }));
