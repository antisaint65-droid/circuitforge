import type { ProjectState, ProjectStore } from '../project/store';

export interface EngineeringEvents {
  /** `replaced` means the same project was swapped underneath: a restore, or loading another tab's version. */
  'project.opened': { projectId: string; revision: number; reason: 'opened' | 'replaced' };
  'project.closed': { projectId: string };
  /** One per edit, undo or redo. `slices` says what to look at again. */
  'project.changed': {
    projectId: string;
    label: string;
    detail?: string;
    /** The studio id, `hub` or `app`. Compare with your own id to skip your own changes. */
    source: string;
    origin: 'edit' | 'undo' | 'redo';
    slices: readonly string[];
    editSequence: number;
  };
  /** Several quick changes may share one save. */
  'project.saved': { projectId: string; revision: number };
  'project.save_failed': { projectId: string; reason: 'conflict' | 'failed'; message: string };
}
export type EngineeringEventType = keyof EngineeringEvents;
export type EngineeringEvent = { [T in EngineeringEventType]: { type: T } & EngineeringEvents[T] }[EngineeringEventType];

export interface EventStream {
  on<T extends EngineeringEventType>(type: T, listener: (event: { type: T } & EngineeringEvents[T]) => void): () => void;
  /** Every event, in order. */
  onAny(listener: (event: EngineeringEvent) => void): () => void;
}

function eventsBetween(next: ProjectState, previous: ProjectState): EngineeringEvent[] {
  const events: EngineeringEvent[] = [];
  const now = next.current;
  const before = previous.current;
  if (next.loadSequence !== previous.loadSequence) {
    if (before && before.id !== now?.id) events.push({ type: 'project.closed', projectId: before.id });
    if (now) {
      events.push({
        type: 'project.opened',
        projectId: now.id,
        revision: now.revision,
        reason: before?.id === now.id ? 'replaced' : 'opened',
      });
    }
    return events;
  }
  if (!now) return events;
  if (next.lastChange && next.lastChange.editSequence !== previous.lastChange?.editSequence) {
    const { label, detail, source, origin, slices, editSequence } = next.lastChange;
    events.push({ type: 'project.changed', projectId: now.id, label, ...(detail && { detail }), source, origin, slices, editSequence });
  }
  if (before && now.revision !== before.revision) {
    events.push({ type: 'project.saved', projectId: now.id, revision: now.revision });
  }
  if (next.saveState !== previous.saveState && (next.saveState === 'conflict' || next.saveState === 'failed')) {
    events.push({
      type: 'project.save_failed',
      projectId: now.id,
      reason: next.saveState,
      message: next.saveProblem ?? 'This project was changed in another tab.',
    });
  }
  return events;
}

/**
 * Turns store updates into events. Listeners run after the change is in place,
 * one event at a time: a command sent from inside a listener is applied at
 * once, and its event waits until everyone has seen the current one.
 */
export function createEventStream(store: ProjectStore): EventStream {
  const listeners = new Set<(event: EngineeringEvent) => void>();
  const queue: EngineeringEvent[] = [];
  let delivering = false;

  store.subscribe((next, previous) => {
    queue.push(...eventsBetween(next, previous));
    if (delivering) return;
    delivering = true;
    try {
      for (let event = queue.shift(); event; event = queue.shift()) {
        for (const listener of [...listeners]) {
          try {
            listener(event);
          } catch (error) {
            // One studio's bug must not stop the others. It still reaches the console.
            queueMicrotask(() => {
              throw error;
            });
          }
        }
      }
    } finally {
      delivering = false;
    }
  });

  const onAny = (listener: (event: EngineeringEvent) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    onAny,
    on: (type, listener) =>
      onAny((event) => {
        if (event.type === type) listener(event as Parameters<typeof listener>[0]);
      }),
  };
}
