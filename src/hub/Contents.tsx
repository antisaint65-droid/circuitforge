import { type ReactNode, useState } from 'react';
import { findPin } from '@/shared/connectivity/connection';
import type { ProjectDocument } from '@/shared/project/model';
import { Section } from '@/shared/ui/controls';

const SHOWN = 100;

/** What is in the design, read only. Editing belongs to the studios. */
export function Contents({ project }: { project: ProjectDocument }) {
  const { components, definitions, connectivity } = project;
  const partName = new Map(definitions.map((d) => [d.id, d.name]));
  return (
    <Section title="Parts and nets">
      <div className="grid gap-2 sm:grid-cols-2">
        <Group title={`Parts (${components.length})`} empty="No parts yet." items={components}>
          {(part) => (
            <li key={part.id} className="flex justify-between gap-3 py-2">
              <span className="font-semibold">{part.reference}</span>
              <span className="text-right text-muted">
                {[partName.get(part.definitionId) ?? 'Missing part', part.value].filter(Boolean).join(', ')}
              </span>
            </li>
          )}
        </Group>
        <Group title={`Nets (${connectivity.nets.length})`} empty="No nets yet." items={connectivity.nets}>
          {(net) => (
            <li key={net.id} className="py-2">
              <span className="font-semibold">{net.name}</span>
              <span className="block text-sm text-muted">
                {net.pins.map((pin) => findPin(project, pin)?.label ?? 'missing pin').join(', ') || 'Connects nothing'}
              </span>
            </li>
          )}
        </Group>
      </div>
    </Section>
  );
}

function Group<T>(props: { title: string; empty: string; items: readonly T[]; children: (item: T) => ReactNode }) {
  // A closed list costs nothing. On a large project, filling it took longer than the edit that caused it.
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="self-start rounded-lg border border-line bg-panel">
      <summary className="flex min-h-12 items-center px-4 font-semibold">{props.title}</summary>
      {open && (
        <ul className="divide-y divide-line px-4 pb-2">
          {props.items.slice(0, SHOWN).map(props.children)}
          {props.items.length === 0 && <li className="py-2 text-muted">{props.empty}</li>}
          {props.items.length > SHOWN && <li className="py-2 text-muted">And {props.items.length - SHOWN} more.</li>}
        </ul>
      )}
    </details>
  );
}
