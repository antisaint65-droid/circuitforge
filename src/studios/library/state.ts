import { create } from 'zustand';
import type { ImportPlan } from '@/shared/library/library';
import type { LibraryFilters } from '@/shared/library/search';

export type Shelf = 'all' | 'favorites' | 'recent' | 'mine';
export const MOST_COMPARED = 4;

interface LibrarySession {
  query: string;
  shelf: Shelf;
  filters: LibraryFilters;
  /** Rows drawn so far. Long lists grow on request instead of all at once. */
  shown: number;
  compared: readonly string[];
  /** Read and checked, waiting for a yes or no. Too large to read again for a Back button. */
  plan: ImportPlan | null;
  set(change: Partial<Omit<LibrarySession, 'set' | 'toggleCompared'>>): void;
  toggleCompared(id: string): void;
}
export const PAGE = 40;

/** What this studio remembers while the app is open. Parts live in the library, never here. */
export const useSession = create<LibrarySession>()((set) => ({
  query: '',
  shelf: 'all',
  filters: {},
  shown: PAGE,
  compared: [],
  plan: null,
  set: (change) => set('query' in change || 'filters' in change || 'shelf' in change ? { shown: PAGE, ...change } : change),
  toggleCompared: (id) => set((s) => ({ compared: s.compared.includes(id) ? s.compared.filter((c) => c !== id) : s.compared.length < MOST_COMPARED ? [...s.compared, id] : s.compared })),
}));
