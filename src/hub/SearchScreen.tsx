import { useDeferredValue, useEffect, useId, useMemo, useState } from 'react';
import { create } from 'zustand';
import { PROJECT_TEMPLATES, type TemplateId } from '@/shared/project/templates';
import { useProjects, useServices } from '@/shared/services/context';
import { Icon } from '@/shared/ui/Icon';
import { NewProjectDialog } from './NewProjectDialog';
import { search, type SearchResult } from './search';
import { SETTINGS_INDEX } from './settingsIndex';

/** Kept while the app is open, so Back from a result returns to the same list. */
const useQuery = create<{ query: string; setQuery(query: string): void }>()((set) => ({
  query: '',
  setQuery: (query) => set({ query }),
}));

export function SearchScreen() {
  const { studios, library } = useServices();
  const catalog = library.store((s) => s.components);
  useEffect(() => void library.start(), [library]);
  const { query, setQuery } = useQuery();
  const summaries = useProjects((s) => s.summaries);
  const project = useProjects((s) => s.current);
  const [template, setTemplate] = useState<TemplateId | null>(null);
  const id = useId();
  // Typing stays quick on a large project; the results may lag a moment behind.
  const wanted = useDeferredValue(query.trim());
  const groups = useMemo(
    () => search(wanted, { summaries, project, studios, settings: SETTINGS_INDEX, templates: PROJECT_TEMPLATES, catalog }),
    [wanted, summaries, project, studios, catalog],
  );
  const total = groups.reduce((n, g) => n + g.results.length + g.more, 0);

  const row = 'flex min-h-14 w-full items-center justify-between gap-4 px-4 py-2 text-left hover:bg-raised';
  const body = (result: SearchResult) => (
    <>
      <span className="min-w-0">
        <span className="block font-semibold">{result.title}</span>
        <span className="block text-sm text-muted">{result.detail}</span>
      </span>
      <Icon name={result.templateId ? 'add' : 'next'} className="size-5 text-muted" />
    </>
  );
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-3xl font-semibold">Search</h1>
      <label htmlFor={id} className="mt-4 mb-1 block text-sm text-muted">
        Projects, parts, nets, studios, settings and templates
      </label>
      <input
        id={id}
        type="search"
        value={query}
        autoComplete="off"
        onChange={(e) => setQuery(e.target.value)}
        className="min-h-12 w-full rounded-md border border-line bg-panel px-3 text-base text-ink"
      />
      <p role="status" className="mt-3 text-muted">
        {!wanted
          ? project
            ? `Parts and nets are searched in ${project.name}, the project that is open.`
            : 'Open a project to search its parts and nets too.'
          : total === 0
            ? `Nothing matches "${wanted}".`
            : `${total} ${total === 1 ? 'result' : 'results'}`}
      </p>
      {groups.map(({ group, results, more }) => (
        <section key={group} className="mt-6">
          <h2 className="mb-2 font-semibold">{group}</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
            {results.map((result) => (
              <li key={result.key}>
                {result.href ? (
                  <a href={result.href} className={row}>
                    {body(result)}
                  </a>
                ) : (
                  <button type="button" onClick={() => setTemplate(result.templateId as TemplateId)} className={row}>
                    {body(result)}
                  </button>
                )}
              </li>
            ))}
            {more > 0 && <li className="px-4 py-3 text-muted">And {more} more. Type more to narrow it down.</li>}
          </ul>
        </section>
      ))}
      <NewProjectDialog open={template !== null} template={template ?? undefined} onClose={() => setTemplate(null)} />
    </div>
  );
}
