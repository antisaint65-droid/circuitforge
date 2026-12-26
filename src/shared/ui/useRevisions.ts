import { useEffect, useState } from 'react';
import { useProjects, useServices } from '../services/context';
import type { StudioManifest } from '../studio/contract';
import type { ProjectRevision } from '../engineering/models';

/** The open project's log, newest first. Read again after each save and whenever the project is replaced. */
export function useRevisions(): ProjectRevision[] | null {
  const { engineering } = useServices();
  const projectId = useProjects((s) => s.current?.id);
  const revision = useProjects((s) => s.current?.revision);
  const loadSequence = useProjects((s) => s.loadSequence);
  const [log, setLog] = useState<{ projectId: string | undefined; entries: ProjectRevision[] } | null>(null);
  useEffect(() => {
    let current = true;
    engineering.api.query
      .revisions()
      .then((entries) => {
        if (current) setLog({ projectId, entries });
      })
      .catch(() => {
        if (current) setLog({ projectId, entries: [] });
      });
    return () => {
      current = false;
    };
  }, [engineering, projectId, revision, loadSequence]);
  return log && log.projectId === projectId ? log.entries : null;
}

/** Who made a change, in words. */
export function sourceName(source: string, studios: readonly StudioManifest[]): string {
  if (source === 'hub') return 'Hub';
  if (source === 'app') return 'CircuitForge';
  return studios.find((s) => s.id === source)?.shortName ?? source;
}
