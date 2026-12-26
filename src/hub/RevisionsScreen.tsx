import { routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { REVISION_LOG_LIMIT } from '@/shared/project/revision';
import { ChangeList } from '@/shared/ui/ChangeList';
import { useRevisions } from '@/shared/ui/useRevisions';

export function RevisionsScreen({ project }: { project: ProjectDocument }) {
  const revisions = useRevisions();
  const oldest = revisions?.at(-1);
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-3xl font-semibold">Revisions</h1>
      <p className="mt-2 text-muted">
        What each save changed. To go back to an earlier version, restore a checkpoint from the{' '}
        <a href={routeHref({ page: 'project', projectId: project.id })} className="text-gold underline underline-offset-4">
          project page
        </a>
        .
      </p>
      {!revisions && <p className="mt-6 text-muted">Reading the log…</p>}
      <ol className="mt-6 space-y-3">
        {revisions?.map((revision) => (
          <li key={revision.id} className="rounded-lg border border-line bg-panel px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <h2 className="font-semibold">Revision {revision.revision}</h2>
              <time dateTime={new Date(revision.createdAt).toISOString()} className="text-sm text-muted">
                {new Date(revision.createdAt).toLocaleString()}
              </time>
            </div>
            <ChangeList revisions={[revision]} />
          </li>
        ))}
      </ol>
      {revisions && (revisions.length === 0 || (oldest && oldest.parentRevision !== null)) && (
        <p className="mt-6 text-muted">
          Earlier saves are not listed. The log began with version 0.3 and keeps the last {REVISION_LOG_LIMIT} saves.
        </p>
      )}
    </div>
  );
}
