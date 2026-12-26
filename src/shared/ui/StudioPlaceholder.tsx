import { SLICES } from '../project/describe';
import { useSettings } from '../services/context';
import type { StudioProps } from '../studio/contract';
import type { PlaceholderSession } from '../studio/session';
import { Choice } from './controls';
import { LessonCard } from './LessonCard';

export function StudioPlaceholder({ manifest, project, session }: StudioProps & { session: PlaceholderSession }) {
  const opensOn = useSettings((s) => s.settings.studios?.[manifest.id]?.opensOn) ?? 'plan';
  // A choice made here lasts while the app is open; until then the setting decides.
  const view = session.view ?? opensOn;
  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-6">
      <div className="rounded-lg border border-dashed border-gold p-4">
        <p className="font-semibold text-gold">Placeholder: this studio is not built yet</p>
        <p className="mt-1">{manifest.tagline}</p>
      </div>
      <LessonCard place={manifest.id} lessonId={`studio:${manifest.id}`} />
      <Choice
        label="Show"
        hideLabel
        value={view}
        onChange={session.setView}
        options={[
          { value: 'plan', label: 'Planned tools' },
          { value: 'data', label: 'Project data' },
        ]}
      />
      {view === 'plan' ? (
        <ul className="divide-y divide-line">
          {manifest.planned.map((item) => (
            <li key={item} className="py-3">
              {item}
            </li>
          ))}
        </ul>
      ) : project ? (
        <dl className="divide-y divide-line">
          {[...new Set([...manifest.writes, ...manifest.reads])].map((slice) => (
            <div key={slice} className="flex justify-between gap-4 py-3">
              <dt>
                {SLICES[slice].label}
                <span className="block text-sm text-muted">
                  {manifest.writes.includes(slice) ? 'This studio will edit it' : 'Read only here'}
                </span>
              </dt>
              <dd className="text-right text-muted">{SLICES[slice].describe(project)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted">Open a project to see the data this studio will work with.</p>
      )}
    </div>
  );
}
