import { routeHref } from '@/shared/navigation/routes';
import type { ProjectSummary } from '@/shared/project/model';

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const STEPS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
] as const;

export function timeAgo(then: number, now = Date.now()): string {
  const elapsed = then - now;
  if (Math.abs(elapsed) > 30 * 86_400_000) return new Date(then).toLocaleDateString();
  for (const [unit, size] of STEPS) {
    if (Math.abs(elapsed) >= size) return RELATIVE.format(Math.round(elapsed / size), unit);
  }
  return 'just now';
}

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
