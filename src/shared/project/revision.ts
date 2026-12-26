import { type Infer, int, list, nullable, object, optional, positiveInt, str } from '../core/schema';

/** 2 added `detail` and `at` to each change. Entries from version 1 stay readable. */
export const REVISION_SCHEMA_VERSION = 2;
/** Older entries are dropped. This is a log of what happened, not a backup: checkpoints hold the data. */
export const REVISION_LOG_LIMIT = 200;

/** One save of a project: what changed, and who asked. Written in the same transaction as the save. */
export const projectRevisionSchema = object({
  schemaVersion: positiveInt,
  id: str,
  projectId: str,
  revision: int,
  /** Null for the first entry on this device. */
  parentRevision: nullable(int),
  createdAt: int,
  /** The project's format when it was saved. */
  formatVersion: positiveInt,
  /** Quick edits are saved together, so one revision can hold several. */
  changes: list(
    object({
      /** What kind of change: "Add net". */
      label: str,
      /** What exactly: "+5V". */
      detail: optional(str),
      /** A studio id, `hub` or `app`. */
      source: str,
      slices: list(str),
      /** When it was made. The revision's own time is when it was saved. */
      at: optional(int),
    }),
  ),
});
export type ProjectRevision = Infer<typeof projectRevisionSchema>;
export type RevisionChange = ProjectRevision['changes'][number];

/** Zero-padded, so entries sort by number within a project. */
export const revisionKey = (projectId: string, revision: number): string =>
  `${projectId}/${String(revision).padStart(10, '0')}`;
