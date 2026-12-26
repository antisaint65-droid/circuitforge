import type { ProjectRevision } from '../engineering/models';
import { useServices } from '../services/context';
import { timeAgo } from './time';
import { sourceName } from './useRevisions';

/** The changes in some revisions, newest first. Every line comes from the revision log. */
export function ChangeList({ revisions, limit }: { revisions: readonly ProjectRevision[]; limit?: number }) {
  const { studios } = useServices();
  const changes = revisions.flatMap((revision) => revision.changes.toReversed().map((change, i) => ({ revision, change, i })));
  return (
    <ol className="divide-y divide-line">
      {changes.slice(0, limit).map(({ revision, change, i }) => {
        // Entries logged before each change had its own time fall back to when they were saved.
        const at = change.at ?? revision.createdAt;
        return (
          <li key={`${revision.id}-${i}`} className="py-2">
            <span className="block">
              {change.label}
              {change.detail && <span className="text-muted">: {change.detail}</span>}
            </span>
            <span className="block text-sm text-muted">
              {sourceName(change.source, studios)} · <time dateTime={new Date(at).toISOString()}>{timeAgo(at)}</time>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
