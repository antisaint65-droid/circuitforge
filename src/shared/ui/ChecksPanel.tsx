import { useEffect, useState } from 'react';
import { lessonIdForRule, type LearningPlace } from '../education/engine';
import type { ProjectDocument } from '../project/model';
import { useServices } from '../services/context';
import { COVERAGE_NOTE } from '../validation/engine';
import type { Severity, ValidationReport } from '../validation/model';
import { Icon } from './Icon';
import { LessonCard } from './LessonCard';

const LOOK: Record<Severity, { icon: 'error' | 'warning' | 'info'; color: string; word: string }> = {
  error: { icon: 'error', color: 'text-danger', word: 'Error' },
  warning: { icon: 'warning', color: 'text-warn', word: 'Warning' },
  info: { icon: 'info', color: 'text-note', word: 'Note' },
};
const DOMAIN = { integrity: 'Project data', erc: 'Electrical (ERC)', drc: 'Board (DRC)', safety: 'Safety' } as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Engineering findings. They always render, whatever the learning mode is;
 * only the optional explanation under each one follows it.
 */
export function ChecksPanel({ project, place }: { project: ProjectDocument; place: LearningPlace }) {
  const { validation } = useServices();
  const [report, setReport] = useState<ValidationReport | null>(null);
  useEffect(() => {
    let current = true;
    validation.run(project).then((next) => {
      if (current) setReport(next);
    });
    return () => {
      current = false;
    };
  }, [project, validation]);

  if (!report) return <p className="text-muted">Running checks…</p>;
  const { counts, findings, failedRules } = report;
  return (
    <div data-testid="checks">
      <p role="status" className="text-lg">
        {project.components.length === 0
          ? 'Nothing to check yet. Add parts to the design first.'
          : findings.length === 0
            ? 'No problems found by the current checks.'
            : [plural(counts.error, 'error'), plural(counts.warning, 'warning'), plural(counts.info, 'note')].join(', ')}
      </p>
      {failedRules.length > 0 && (
        <p className="mt-2 text-warn">These checks could not run: {failedRules.join(', ')}.</p>
      )}
      <ul className="mt-3 divide-y divide-line">
        {findings.map((finding, i) => (
          <li key={`${finding.ruleId}-${i}`} className="py-3">
            <div className="flex gap-3">
              <Icon name={LOOK[finding.severity].icon} className={`mt-0.5 size-5 ${LOOK[finding.severity].color}`} />
              <div>
                <p>{finding.message}</p>
                <p className="text-sm text-muted">
                  {LOOK[finding.severity].word} · {DOMAIN[finding.domain]}
                  {finding.assessment === 'heuristic' && ' · Screening estimate'}
                </p>
                <p className="mt-1 text-sm text-muted">{finding.explanation}</p>
              </div>
            </div>
            {/* Repeats of a rule share one explanation. */}
            {findings.findIndex((f) => f.ruleId === finding.ruleId) === i && (
              <div className="mt-2">
                <LessonCard place={place} lessonId={lessonIdForRule(finding.ruleId)} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-muted">{COVERAGE_NOTE}</p>
    </div>
  );
}
