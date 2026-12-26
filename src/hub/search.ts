import { type Route, routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument, ProjectSummary } from '@/shared/project/model';
import type { PROJECT_TEMPLATES } from '@/shared/project/templates';
import type { StudioManifest } from '@/shared/studio/contract';
import type { SettingEntry } from './settingsIndex';

export type SearchGroup = 'Projects' | 'Parts in this project' | 'Nets in this project' | 'Studios' | 'Settings' | 'Templates' | 'Library parts';

export interface SearchResult {
  key: string;
  group: SearchGroup;
  title: string;
  detail: string;
  /** Where it goes. Templates have none: they open the New project form. */
  href: string | null;
  templateId?: string;
}

export interface SearchSources {
  summaries: readonly ProjectSummary[];
  project: ProjectDocument | null;
  studios: readonly StudioManifest[];
  settings: readonly SettingEntry[];
  templates: typeof PROJECT_TEMPLATES;
  /** The component library: built-in parts and the person's own. */
  catalog: readonly { id: string; name: string; description: string; manufacturer?: string; partNumber?: string }[];
}

const PER_GROUP = 20;

/** Higher is better, 0 is no match. Every word typed must appear somewhere. */
export function score(query: string, title: string, detail: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const name = title.toLowerCase();
  const all = `${name} ${detail.toLowerCase()}`;
  if (!words.length || !words.every((word) => all.includes(word))) return 0;
  const first = words[0]!;
  if (name === words.join(' ')) return 4;
  if (name.startsWith(first)) return 3;
  return name.includes(first) ? 2 : 1;
}

/** Looks only at data that is really there. Parts and nets come from the open project alone. */
export function search(query: string, sources: SearchSources): { group: SearchGroup; results: SearchResult[]; more: number }[] {
  const to = (route: Route) => routeHref(route);
  const { project } = sources;
  const groups: [SearchGroup, () => SearchResult[]][] = [
    ['Projects', () => sources.summaries.map((p) => ({ key: p.id, group: 'Projects', title: p.name, detail: p.description || `${p.componentCount} parts`, href: to({ page: 'project', projectId: p.id }) }))],
    [
      'Parts in this project',
      () => {
        if (!project) return [];
        const names = new Map(project.definitions.map((d) => [d.id, d.name]));
        return project.components.map((c) => ({ key: c.id, group: 'Parts in this project', title: c.reference, detail: [names.get(c.definitionId), c.value].filter(Boolean).join(', '), href: to({ page: 'project', projectId: project.id }) }));
      },
    ],
    [
      'Nets in this project',
      () =>
        (project?.connectivity.nets ?? []).map((n) => ({ key: n.id, group: 'Nets in this project', title: n.name, detail: [n.kind === 'unspecified' ? '' : n.kind, n.nominalVoltage === undefined ? '' : `${n.nominalVoltage} V`, `${n.pins.length} pins`].filter(Boolean).join(', '), href: to({ page: 'project', projectId: project!.id }) })),
    ],
    ['Studios', () => sources.studios.map((s) => ({ key: s.id, group: 'Studios', title: s.name, detail: s.status === 'planned' ? `Not built yet. ${s.tagline}` : s.tagline, href: to({ page: 'studio', studio: s.id, projectId: project?.id ?? null }) }))],
    ['Settings', () => sources.settings.map((s) => ({ key: s.id, group: 'Settings', title: s.title, detail: s.detail, href: to({ page: 'preferences' }) }))],
    ['Templates', () => sources.templates.map((t) => ({ key: t.id, group: 'Templates', title: t.name, detail: t.description, href: null, templateId: t.id }))],
    ['Library parts', () => sources.catalog.map((d) => ({ key: d.id, group: 'Library parts', title: d.name, detail: [d.manufacturer, d.partNumber === d.name ? '' : d.partNumber, d.description].filter(Boolean).join(', '), href: to({ page: 'studio', studio: 'library', projectId: project?.id ?? null, item: `part-${d.id}` }) }))],
  ];
  return groups.flatMap(([group, list]) => {
    const found = list()
      .map((result) => ({ result, rank: score(query, result.title, result.detail) }))
      .filter((r) => r.rank > 0)
      .sort((a, b) => b.rank - a.rank);
    return found.length ? [{ group, results: found.slice(0, PER_GROUP).map((r) => r.result), more: Math.max(0, found.length - PER_GROUP) }] : [];
  });
}
