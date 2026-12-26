import { useLayoutEffect, useRef, useState } from 'react';
import { routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { useServices } from '@/shared/services/context';
import { Button } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';

const CARD = 92;
const GAP = 14;
const LEAD_IN = 34;
const HALF_CHANNEL = 32;
const LANE = 7;

/** Six lanes leave the project chip and peel off at 45 degrees, outermost first, so none cross. */
function tracePaths(width: number, count: number) {
  const centre = width / 2;
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / 2);
    const side = i % 2 === 0 ? -1 : 1;
    const offset = LANE * (Math.ceil(count / 2) - row) - LANE / 2;
    const y = LEAD_IN + row * (CARD + GAP) + CARD / 2;
    // Stop at the chip's leads, which stand 6px proud of its body.
    const end = HALF_CHANNEL - 5;
    return {
      d: `M${centre + side * offset} 0V${y - (end - offset)}L${centre + side * end} ${y}`,
      x: centre + side * end,
      y,
    };
  });
}

/** The Hub's navigation, drawn as what it is: one project wired to six studios. */
export function StudioBoard({ project, onNew }: { project: ProjectDocument | null; onNew: () => void }) {
  const { studios } = useServices();
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <nav aria-label="Studios" className="board bg-mask px-5 py-6 md:rounded-xl">
      <div className="chip mx-auto max-w-sm p-4">
        {project ? (
          <a href={routeHref({ page: 'project', projectId: project.id })} className="block">
            <span className="block text-sm text-muted">Current project</span>
            <span className="block text-xl font-semibold">{project.name}</span>
            <span className="block text-muted">
              {project.components.length} parts, {project.connectivity.nets.length} nets, revision {project.revision}
            </span>
          </a>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-lg">No project open</span>
            <Button look="primary" onClick={onNew}>
              New project
            </Button>
          </div>
        )}
      </div>
      <div ref={grid} className="relative" style={{ paddingTop: LEAD_IN }}>
        <svg className="absolute inset-0 size-full" aria-hidden="true">
          {width > 0 &&
            tracePaths(width, studios.length).map((trace, i) => (
              <g key={studios[i]?.id}>
                <path d={trace.d} fill="none" stroke="var(--color-trace)" strokeWidth="3" strokeLinejoin="round" />
                <circle cx={trace.x} cy={trace.y} r="4" fill="var(--color-gold)" />
              </g>
            ))}
        </svg>
        <ul className="relative grid grid-cols-2" style={{ columnGap: HALF_CHANNEL * 2, rowGap: GAP }}>
          {studios.map((studio) => (
            <li key={studio.id}>
              <a
                href={routeHref({ page: 'studio', studio: studio.id, projectId: project?.id ?? null })}
                aria-label={studio.status === 'planned' ? `${studio.name}, not built yet` : studio.name}
                className="chip flex flex-col justify-between p-3 hover:bg-raised"
                style={{ height: CARD }}
              >
                <span className="flex items-center justify-between">
                  <Icon name={studio.id} className="size-6 text-gold" />
                  {studio.status === 'planned' && <span className="text-sm text-muted">Planned</span>}
                </span>
                <span className="font-semibold">{studio.shortName}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
