import { useMemo, useState } from 'react';
import { lessonIdForRule, type LearningPlace } from '../education/engine';
import { useFocus } from '../navigation/focus';
import { navigate, routeHref } from '../navigation/routes';
import type { ProjectDocument } from '../project/model';
import { COVERAGE_NOTE } from '../validation/engine';
import { type Assessment, ASSESSMENT_WORDS, type Finding, type Place, type Severity } from '../validation/model';
import { Button } from './controls';
import { Icon } from './Icon';
import { LessonCard } from './LessonCard';
import { useChecks } from './useChecks';

const LOOK: Record<Severity, { icon: 'error' | 'warning' | 'info'; color: string; word: string }> = {
  error: { icon: 'error', color: 'text-danger', word: 'Error' },
  warning: { icon: 'warning', color: 'text-warn', word: 'Warning' },
  info: { icon: 'info', color: 'text-note', word: 'Note' },
};
const DOMAIN = { integrity: 'Project data', erc: 'Electrical (ERC)', drc: 'Board (DRC)', safety: 'Safety' } as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Shown at once before asking, so one repeated fault cannot bury the rest. */
const FIRST = 3;
const MORE = 50;

/**
 * Engineering findings. They always render, whatever the learning mode is;
 * only the optional lesson under each one follows it.
 */
export function ChecksPanel({ project, place }: { project: ProjectDocument; place: LearningPlace }) {
  const report = useChecks(project);
  const groups = useMemo(() => [...Map.groupBy(report?.findings ?? [], (f) => `${f.ruleId}/${f.severity}/${f.assessment}`).values()], [report]);
  if (!report) return <p className="text-muted">Running checks…</p>;
  const { counts, findings, failedRules, muted = [], partial, stopped } = report;
  const lessons = new Set<string>();
  const hidden = muted.reduce((n, m) => n + m.count, 0);
  return (
    <div data-testid="checks">
      <p role="status" className="text-lg">
        {project.components.length === 0 && findings.length === 0
          ? 'Nothing to check yet. Add parts to the design first.'
          : findings.length === 0
            ? stopped || failedRules.length > 0
              ? 'Not everything was checked.'
              : partial
                ? 'Checking…'
                : 'No problems found by the current checks.'
            : [plural(counts.error, 'error'), plural(counts.warning, 'warning'), plural(counts.info, 'note')].join(', ')}
      </p>
      {stopped && <p className="mt-2 text-warn">The checks took too long and were stopped. What is missing from this list was not judged. They start again when you change the design or open it again.</p>}
      {partial && !stopped && <p className="mt-1 text-sm text-muted">Still checking the board. This list may change.</p>}
      {failedRules.length > 0 && <p className="mt-2 text-warn">{stopped ? `${failedRules.length} checks did not finish` : 'These checks could not run'}: {failedRules.join(', ')}.</p>}
      {muted.length > 0 && (
        <p data-testid="muted" className="mt-2 text-warn">
          {plural(muted.length, 'check')} muted in this project, hiding {plural(hidden, 'finding')}: {muted.map((m) => `${m.title} (${m.count})`).join(', ')}.
        </p>
      )}
      <p className="mt-1">
        <a href={routeHref({ page: 'rules', projectId: project.id })} className="inline-flex min-h-11 items-center text-gold underline underline-offset-4">
          Rules and limits
        </a>
      </p>
      <ul className="mt-2 divide-y divide-line">
        {groups.map((group) => {
          const [first] = group;
          const lesson = !lessons.has(first!.ruleId);
          lessons.add(first!.ruleId);
          return <Group key={`${first!.ruleId}/${first!.severity}/${first!.assessment}`} project={project} group={group} place={place} lesson={lesson} />;
        })}
      </ul>
      <dl className="mt-3 space-y-1 text-sm text-muted">
        {(Object.keys(ASSESSMENT_WORDS) as Assessment[])
          .filter((a) => findings.some((f) => f.assessment === a))
          .map((a) => (
            <div key={a}>
              <dt className="inline font-semibold">{ASSESSMENT_WORDS[a].label}:</dt> <dd className="inline">{ASSESSMENT_WORDS[a].meaning}</dd>
            </div>
          ))}
      </dl>
      <p className="mt-3 text-sm text-muted">{COVERAGE_NOTE}</p>
    </div>
  );
}

function Group({ project, group, place, lesson }: { project: ProjectDocument; group: Finding[]; place: LearningPlace; lesson: boolean }) {
  const [shown, setShown] = useState(FIRST);
  const first = group[0]!;
  const look = LOOK[first.severity];
  const left = group.length - shown;
  return (
    <li data-rule={first.ruleId} className="py-4">
      <div className="flex gap-3">
        <Icon name={look.icon} className={`mt-1 size-5 shrink-0 ${look.color}`} />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">
            {first.title ?? first.ruleId}
            {group.length > 1 && <span className="ml-2 font-normal text-muted">{group.length}</span>}
          </h3>
          <p className="text-sm text-muted">
            {look.word} · {DOMAIN[first.domain]} · {ASSESSMENT_WORDS[first.assessment].label}
          </p>
          <ul className="mt-2 space-y-3">
            {group.slice(0, shown).map((finding, i) => (
              <li key={`${finding.message}-${i}`}>
                <p data-finding>{finding.message}</p>
                <Touches finding={finding} />
                <Go project={project} finding={finding} />
              </li>
            ))}
          </ul>
          {left > 0 && (
            <Button className="mt-2" onClick={() => setShown(shown + MORE)}>
              {left > MORE ? `Show ${MORE} more of ${left}` : `Show ${left} more`}
            </Button>
          )}
          <dl className="mt-3 space-y-1 text-sm">
            {first.why && (
              <div>
                <dt className="inline text-muted">Why it matters:</dt> <dd className="inline">{first.why}</dd>
              </div>
            )}
            {first.remedy && (
              <div>
                <dt className="inline text-muted">What to do:</dt> <dd className="inline">{first.remedy}</dd>
              </div>
            )}
          </dl>
          <p className="mt-1 text-sm text-muted">{first.explanation}</p>
        </div>
      </div>
      {/* Repeats of a rule share one lesson. */}
      {lesson && (
        <div className="mt-2">
          <LessonCard place={place} lessonId={lessonIdForRule(first.ruleId)} />
        </div>
      )}
    </li>
  );
}

const some = (labels: string[]) => (labels.length > 6 ? `${labels.slice(0, 6).join(', ')} and ${labels.length - 6} more` : labels.join(', '));
function Touches({ finding: { affects, places = [] } }: { finding: Finding }) {
  const layer = places.flatMap((p) => (p.view === 'board' && p.layer ? [p.layer] : []))[0];
  const words = [affects?.components.length && `Parts: ${some(affects.components.map((c) => c.label))}`, affects?.nets.length && `Nets: ${some(affects.nets.map((n) => n.label))}`, layer].filter(Boolean);
  return words.length ? <p className="text-sm text-muted">{words.join(' · ')}</p> : null;
}

const whereOf = (p: Place) => (p.view === 'schematic' ? 'Show on sheet' : 'Show on board');
const exactly = (p: Place) => (p.view === 'schematic' ? `Show on sheet ${p.sheet}` : `Show on board${p.layer ? `, ${p.layer.toLowerCase()}` : ''}`);
function Go({ project, finding }: { project: ProjectDocument; finding: Finding }) {
  const ask = useFocus((s) => s.ask);
  if (!finding.places?.length) return null;
  const home: Place['view'] = finding.domain === 'drc' ? 'board' : 'schematic';
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      {[...finding.places].sort((a, b) => Number(b.view === home) - Number(a.view === home)).map((place) => (
        <Button
          key={place.view}
          className="px-3"
          label={`${exactly(place)}: ${finding.message}`}
          onClick={() => {
            ask({ projectId: project.id, place, netId: finding.affects?.nets[0]?.id ?? null });
            navigate({ page: 'studio', studio: place.view === 'schematic' ? 'schematic' : 'board3d', projectId: project.id });
          }}
        >
          {whereOf(place)}
        </Button>
      ))}
    </div>
  );
}
