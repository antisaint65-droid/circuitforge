import { STUDIO_IDS, type StudioId } from '../studio/ids';

/**
 * Routes live in the URL hash and use only letters, digits and hyphens. That
 * works on any static host and inside Capacitor with no server rewrites, and
 * the phone's Back button behaves.
 */
export type Route =
  | { page: 'hub' }
  | { page: 'projects' }
  | { page: 'preferences' }
  | { page: 'search' }
  | { page: 'benchmark' }
  | { page: 'project'; projectId: string }
  | { page: 'revisions'; projectId: string }
  | { page: 'rules'; projectId: string }
  /** `item` is a place inside the Component Library, such as `part-cf-led`. */
  | { page: 'studio'; studio: StudioId; projectId: string | null; item?: string };

const isStudio = (value: string | undefined): value is StudioId => (STUDIO_IDS as readonly string[]).includes(value ?? '');

export function parseRoute(hash: string): Route {
  const inLibrary = /^#(?:studio|p-([a-z0-9]+))-library-([a-z0-9-]+)$/.exec(hash);
  if (inLibrary) return { page: 'studio', studio: 'library', projectId: inLibrary[1] ?? null, item: inLibrary[2]! };
  const [head, first, second, ...rest] = hash.replace(/^#/, '').split('-');
  if (rest.length === 0) {
    if (head === 'projects' && !first) return { page: 'projects' };
    if (head === 'preferences' && !first) return { page: 'preferences' };
    if (head === 'benchmark' && !first) return { page: 'benchmark' };
    if (head === 'search' && !first) return { page: 'search' };
    if (head === 'studio' && isStudio(first) && !second) return { page: 'studio', studio: first, projectId: null };
    if (head === 'p' && first && !second) return { page: 'project', projectId: first };
    if (head === 'p' && first && second === 'revisions') return { page: 'revisions', projectId: first };
    if (head === 'p' && first && second === 'rules') return { page: 'rules', projectId: first };
    if (head === 'p' && first && isStudio(second)) return { page: 'studio', studio: second, projectId: first };
  }
  return { page: 'hub' };
}

export function routeHref(route: Route): string {
  switch (route.page) {
    case 'hub':
      return '#hub';
    case 'projects':
    case 'preferences':
    case 'search':
    case 'benchmark':
      return `#${route.page}`;
    case 'project':
      return `#p-${route.projectId}`;
    case 'revisions':
      return `#p-${route.projectId}-revisions`;
    case 'rules':
      return `#p-${route.projectId}-rules`;
    case 'studio':
      return `${route.projectId ? `#p-${route.projectId}-${route.studio}` : `#studio-${route.studio}`}${route.item ? `-${route.item}` : ''}`;
  }
}

export function navigate(route: Route): void {
  window.location.hash = routeHref(route);
}
