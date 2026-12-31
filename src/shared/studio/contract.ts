import type { ComponentType } from 'react';
import type { EngineeringApi } from '../engineering/api';
import type { CommandType } from '../engineering/commands';
import type { ProjectCommand } from '../project/commands';
import { SLICES } from '../project/describe';
import { DESIGN_SLICES, type DesignSlice, type ProjectDocument } from '../project/model';
import type { EditResult } from '../project/store';
import type { TransactionRequest } from '../project/transaction';
import { err } from '../core/result';
import type { StudioId } from './ids';

/**
 * Everything the app knows about a studio. The app loads studios through this
 * and studios never import each other; a boundary test enforces both.
 */
export interface StudioManifest {
  id: StudioId;
  name: string;
  /** Short name for the studio switcher and Hub board. */
  shortName: string;
  tagline: string;
  /** 'planned' studios show a labelled placeholder. */
  status: 'planned' | 'preview' | 'ready';
  reads: readonly DesignSlice[];
  /** Writes to any other slice are rejected by the gateway. */
  writes: readonly DesignSlice[];
  /**
   * Single commands this studio may run although it may not write their slice. Placing a part needs
   * the part to exist, but does not need a free hand over every part.
   */
  commands?: readonly CommandType[];
  /** True for the one studio that may change the component library. */
  editsLibrary?: boolean;
  /** False when the studio is useful without an open project. */
  needsProject: boolean;
  planned: readonly string[];
  load: () => Promise<{ default: ComponentType<StudioProps> }>;
  /** Draws a made-up project for the performance test. Only for a studio whose drawing is heavy. */
  measure?: () => Promise<DrawingTest>;
}

/** Draws `project` in `box` from all sides, at most `frames` times and for about `mostMs`, and removes everything again. */
export type DrawingTest = (box: HTMLElement, project: ProjectDocument, options: { frames: number; mostMs: number; pixelRatio: number; quality: 'full' | 'reduced'; signal: AbortSignal }) => Promise<{ buildMs: number; frameMs: number[] }>;

export interface StudioProps {
  manifest: StudioManifest;
  /**
   * Updates when the design, name or project settings change, not when a save only
   * raises the revision. For the current revision ask `api.query.project()`.
   */
  project: ProjectDocument | null;
  /** What the address names inside this studio, such as `part-cf-led`. Only the Component Library uses it. */
  item?: string;
  /** The engineering API, limited to what this studio may change. Use this first. */
  api: EngineeringApi;
  /** Direct slice access, for data that has no command yet. */
  gateway: StudioGateway;
}

/** A studio's only way to change a project. Every method applies whole or not at all, and says why if not. */
export interface StudioGateway {
  update<K extends DesignSlice>(slice: K, change: (value: ProjectDocument[K]) => ProjectDocument[K]): void;
  /** Changes several of this studio's slices as one step. */
  transact(request: Omit<TransactionRequest, 'writes'>): EditResult;
  /** Runs a shared command, if this studio may write its `authority` slice. */
  execute(command: ProjectCommand): EditResult;
}

export function createStudioGateway(
  manifest: Pick<StudioManifest, 'id' | 'writes'>,
  edit: (change: (doc: ProjectDocument) => ProjectDocument, label?: string, detail?: string, source?: string) => void,
  transact: (request: TransactionRequest) => EditResult = () =>
    err({ code: 'no_project', message: 'Open a project first.', details: [] }),
): StudioGateway {
  return {
    transact: (request) => transact({ ...request, source: manifest.id, writes: manifest.writes }),
    execute(command) {
      if (manifest.writes.includes(command.authority)) return transact({ label: command.label, source: manifest.id, run: command.run });
      return err({
        code: 'not_permitted',
        message: `Studio "${manifest.id}" may not run "${command.label}".`,
        details: [`It has not declared write access to "${command.authority}".`],
      });
    },
    update(slice, change) {
      if (!manifest.writes.includes(slice)) {
        throw new Error(`Studio "${manifest.id}" has not declared write access to "${slice}"`);
      }
      edit((doc) => ({ ...doc, [slice]: change(doc[slice]) }), 'Edit', SLICES[slice].label, manifest.id);
    },
  };
}

const SHOWN = ['id', 'name', 'description', 'settings', ...DESIGN_SLICES] as const;
/** A save changes only the revision and its time. That is no reason to redraw a whole studio. */
export const sameForStudio = (a: ProjectDocument | null, b: ProjectDocument | null): boolean =>
  a === b || (a !== null && b !== null && SHOWN.every((key) => a[key] === b[key]));
