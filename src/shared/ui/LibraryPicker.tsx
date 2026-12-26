import { useDeferredValue, useEffect, useState } from 'react';
import type { PartBundle } from '../engineering/commands';
import type { LibraryReader } from '../library/library';
import { Button, PlainInput } from './controls';
import { Problem } from './fields';

const SHOWN = 8;
/** Finds a part in the library and hands over everything a project needs of it. */
export function LibraryPicker({ library, where, problem, onPick }: { library: LibraryReader; where: string; problem?: string | null; onPick: (bundle: PartBundle) => void }) {
  const [started, setStarted] = useState(false);
  const [query, setQuery] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const wanted = useDeferredValue(query);
  useEffect(() => {
    let here = true;
    library.start().then(
      () => here && setStarted(true),
      () => here && setFailed('The Library could not be opened.'),
    );
    return () => {
      here = false;
    };
  }, [library]);
  const matches = started ? library.search(wanted).matches : [];
  const pick = async (id: string) => {
    const bundle = await library.bundle(id);
    setFailed(bundle ? null : 'That part is no longer in the Library.');
    if (bundle) onPick({ definition: bundle.definition, symbols: bundle.symbols, footprints: bundle.footprints });
  };
  return (
    <>
      <PlainInput label="Find a part" value={query} onChange={setQuery} placeholder="Name, number or value" />
      <Problem>{failed ?? problem}</Problem>
      <ul className="mt-2 divide-y divide-line">
        {matches.slice(0, SHOWN).map((m) => (
          <li key={m.id} className="flex min-h-12 items-center justify-between gap-3 py-2">
            <span className="min-w-0">
              {m.name}
              <span className="block truncate text-sm text-muted">{[m.manufacturer, m.packages.join(', ')].filter(Boolean).join(' · ') || m.description}</span>
            </span>
            <Button onClick={() => void pick(m.id)} label={`Add ${m.name} ${where}`}>
              Add
            </Button>
          </li>
        ))}
      </ul>
      {started && matches.length === 0 && <p className="mt-2 text-muted">No part matches.</p>}
      {matches.length > SHOWN && <p className="mt-2 text-sm text-muted">{matches.length - SHOWN} more match. Type more to narrow them down.</p>}
    </>
  );
}
