import { useDeferredValue, useEffect, useState } from 'react';
import type { EngineeringApi } from '@/shared/engineering/api';
import { routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { Button, PlainInput, Section } from '@/shared/ui/controls';
import type { RunCommand } from './edits';
import { Problem } from './fields';
import { findRoom, roomOf, waitingParts } from './place';

/** Everything to do with which parts are on the board. */
export function PartsTab({ api, project, run, selected, onSelect }: { api: EngineeringApi; project: ProjectDocument; run: RunCommand; selected: string | null; onSelect: (componentId: string) => void }) {
  const waiting = waitingParts(project);
  const ready = waiting.filter((w) => w.footprint && w.definition);
  const [problem, setProblem] = useState<string | null>(null);

  const place = (parts: typeof ready) => {
    const spots = findRoom(project, parts.map((w) => roomOf(w.definition!, w.footprint!, w.component.packageId)));
    const commands = parts.map((w, i) => ({ type: 'placement.add' as const, componentId: w.component.id, position: spots[i]! }));
    const result = commands.length === 1 ? api.execute(commands[0]!) : api.executeAll(`Place ${commands.length} parts on board`, commands);
    setProblem(result.ok ? null : result.error.message);
    if (result.ok) onSelect(parts[0]!.component.id);
  };
  const upgrade = async (definitionId: string) => {
    const bundle = await api.library.bundle(definitionId);
    if (!bundle) return setProblem('The Library does not have this part.');
    run({ type: 'definition.update', definition: bundle.definition, symbols: bundle.symbols, footprints: bundle.footprints });
  };
  return (
    <div>
      {waiting.length > 0 && (
        <Section title="Not on the board yet" action={ready.length > 1 ? <Button look="primary" onClick={() => place(ready)}>Place all {ready.length}</Button> : undefined}>
          <ul className="divide-y divide-line">
            {waiting.map((w) => (
              <li key={w.component.id} className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                <span>
                  {w.component.reference} <span className="text-muted">{w.component.value || w.definition?.name}</span>
                </span>
                {w.footprint ? (
                  <Button onClick={() => place([w as (typeof ready)[number]])} label={`Place ${w.component.reference}`}>
                    Place
                  </Button>
                ) : (
                  <NoFootprint api={api} project={project} definitionId={w.component.definitionId} version={w.definition?.version ?? 0} name={w.definition?.name ?? 'part'} onUse={upgrade} />
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Problem>{problem}</Problem>
      <Section title="On the board">
        {project.pcb.footprints.length === 0 ? (
          <p className="text-muted">Nothing is placed yet.</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2">
            {project.pcb.footprints.map((f) => {
              const component = project.components.find((c) => c.id === f.componentId);
              return (
                <li key={f.id}>
                  <button type="button" aria-pressed={selected === f.componentId} onClick={() => onSelect(f.componentId)} className="min-h-12 w-full rounded-md bg-raised px-3 py-1 text-left hover:bg-line aria-pressed:bg-line aria-pressed:text-gold">
                    <span className="block font-semibold">{component?.reference ?? '?'}</span>
                    <span className="block truncate text-sm text-muted">{component?.value || (f.side === 'back' ? 'Back' : 'Front')}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <AddFromLibrary api={api} project={project} run={run} onAdded={onSelect} />
    </div>
  );
}

/** Older copies of the generic parts were saved before they had footprints. Offers the library's version when that helps. */
function NoFootprint(props: { api: EngineeringApi; project: ProjectDocument; definitionId: string; version: number; name: string; onUse: (definitionId: string) => Promise<void> }) {
  const { api, project, definitionId, version, name } = props;
  const [newer, setNewer] = useState<number | null>(null);
  useEffect(() => {
    let wanted = true;
    setNewer(null);
    void api.library
      .start()
      .then(() => api.library.bundle(definitionId))
      .then((b) => {
        if (wanted && b && b.definition.version > version && b.footprints.length) setNewer(b.definition.version);
      })
      .catch(() => undefined);
    return () => {
      wanted = false;
    };
  }, [api, definitionId, version]);
  return newer !== null ? (
    <Button onClick={() => void props.onUse(definitionId)} label={`Use ${name} version ${newer}, which has a footprint`}>
      Use version with footprint
    </Button>
  ) : (
    <span className="text-sm text-warn">
      No footprint.{' '}
      <a href={routeHref({ page: 'studio', studio: 'library', projectId: project.id, item: `part-${definitionId}` })} className="underline underline-offset-4">
        Open in Library
      </a>
    </span>
  );
}

const SHOWN = 8;
function AddFromLibrary({ api, project, run, onAdded }: { api: EngineeringApi; project: ProjectDocument; run: RunCommand; onAdded: (componentId: string) => void }) {
  const [started, setStarted] = useState(false);
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const wanted = useDeferredValue(query);
  useEffect(() => {
    let here = true;
    api.library.start().then(
      () => here && setStarted(true),
      () => here && setProblem('The Library could not be opened.'),
    );
    return () => {
      here = false;
    };
  }, [api]);
  const matches = started ? api.library.search(wanted).matches : [];
  const add = async (id: string) => {
    const bundle = await api.library.bundle(id);
    if (!bundle) return setProblem('That part is no longer in the Library.');
    const { definition, symbols, footprints } = bundle;
    const kept = project.definitions.find((d) => d.id === id);
    // A project keeps its own version of a part, so its own footprint decides the room needed.
    const owner = kept ?? definition;
    const wants = owner.packages?.length ? owner.packages[0]!.footprintRef : owner.footprintRef;
    const footprint = [...project.shapes.footprints, ...footprints].find((f) => f.id === wants);
    if (!footprint) return setProblem(kept && !kept.packages ? `This project has an older ${kept.name} without a footprint. Update it first, under Not on the board yet or in the Library.` : `${owner.name} has no footprint, so it cannot go on the board yet.`);
    setProblem(null);
    const [position] = findRoom(project, [roomOf(owner, footprint)]);
    const done = run({ type: 'component.add', definition, symbols, footprints, place: { position: position! } });
    if (done?.createdId) onAdded(done.createdId);
  };
  return (
    <Section title="Add from Library">
      <PlainInput label="Find a part" value={query} onChange={setQuery} placeholder="Name, number or value" />
      <Problem>{problem}</Problem>
      <ul className="mt-2 divide-y divide-line">
        {matches.slice(0, SHOWN).map((m) => (
          <li key={m.id} className="flex min-h-12 items-center justify-between gap-3 py-2">
            <span className="min-w-0">
              {m.name}
              <span className="block truncate text-sm text-muted">{[m.manufacturer, m.packages.join(', ')].filter(Boolean).join(' · ') || m.description}</span>
            </span>
            <Button onClick={() => void add(m.id)} label={`Add ${m.name} to the board`}>
              Add
            </Button>
          </li>
        ))}
      </ul>
      {started && matches.length === 0 && <p className="mt-2 text-muted">No part matches.</p>}
      {matches.length > SHOWN && <p className="mt-2 text-sm text-muted">{matches.length - SHOWN} more match. Type more to narrow them down.</p>}
    </Section>
  );
}
