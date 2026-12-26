import { routeHref } from '@/shared/navigation/routes';
import type { ProjectSummary } from '@/shared/project/model';
import { timeAgo } from '@/shared/ui/time';

export function ProjectRow({ project }: { project: ProjectSummary }) {
  return (
    <a
      href={routeHref({ page: 'project', projectId: project.id })}
      className="flex min-h-16 items-center justify-between gap-4 rounded-md px-3 py-2 hover:bg-panel"
    >
      <span className="min-w-0">
        <span className="block font-semibold">{project.name}</span>
        <span className="block text-sm text-muted">
          {project.componentCount} parts, {project.netCount} nets
        </span>
      </span>
      <span className="shrink-0 text-sm text-muted">{timeAgo(project.updatedAt)}</span>
    </a>
  );
}
