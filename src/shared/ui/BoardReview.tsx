import { useState } from 'react';
import type { EngineeringApi } from '../engineering/api';
import { compareBoard, type NetChange, type PartChange } from '../pcb/annotation';
import type { ProjectDocument } from '../project/model';
import { Button, Section } from './controls';
import { Toggle } from './fields';
import type { Said } from './runner';
import { timeAgo } from './time';

const LIMIT = 40;
function Changes({ title, sign, items }: { title: string; sign: string; items: readonly (PartChange | NetChange)[] }) {
  if (!items.length) return null;
  return (
    <li className="py-2">
      <p className="text-sm text-muted">
        {title} ({items.length})
      </p>
      <ul>
        {items.slice(0, LIMIT).map((item) => (
          <li key={'componentId' in item ? item.componentId : item.netId} className="break-words">
            <span aria-hidden="true" className="inline-block w-5 text-muted">
              {sign}
            </span>
            {'reference' in item ? item.reference : item.name}
            {item.changes.length > 0 && <span className="text-muted">: {item.changes.join('; ')}</span>}
          </li>
        ))}
        {items.length > LIMIT && <li className="text-muted">and {items.length - LIMIT} more</li>}
      </ul>
    </li>
  );
}

/** What the board has yet to catch up with, looked over before anything is applied. */
export function BoardReview({ project, api, say, onPlaced }: { project: ProjectDocument; api: Pick<EngineeringApi, 'execute'>; say: (said: Said) => void; onPlaced?: (componentId: string) => void }) {
  const found = compareBoard(project);
  const [accepted, setAccepted] = useState<readonly string[]>([]);
  const [strip, setStrip] = useState<readonly string[]>([]);
  const [skipped, setSkipped] = useState<readonly string[]>([]);
  const toggle = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const place = found.ready.filter((id) => !skipped.includes(id));
  const open = found.conflicts.filter((c) => !accepted.includes(c.id));
  const nameOf = (id: string) => project.components.find((c) => c.id === id)?.reference ?? '?';

  const apply = () => {
    const result = api.execute({ type: 'board.sync', place, accept: [...accepted], removeCopper: strip.filter((id) => found.conflicts.some((c) => c.id === id)) });
    if (!result.ok) return say({ problem: [result.error.message, ...result.error.details].join(' ') });
    say({ notices: [`Board updated: ${result.value.detail}.`] });
    setAccepted([]);
    setStrip([]);
    if (place[0]) onPlaced?.(place[0]);
  };
  const { parts, nets } = found;
  return (
    <div data-testid="board-review">
      <p className="text-muted">
        {found.since
          ? `Compared with the last update, ${timeAgo(found.since.at)}.`
          : project.pcb.footprints.length
            ? 'This board has not been updated from here before, so only parts still to be placed can be listed.'
            : 'Nothing is on the board yet.'}{' '}
        The board always uses the connections in the schematic, so nets are never out of step. What needs you is placing parts and dealing with copper that no longer fits.
      </p>
      {found.settled ? (
        <p role="status" className="mt-4 text-lg">
          The board is up to date with the schematic.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          <Changes title="Parts to place" sign="+" items={parts.added} />
          <Changes title="Parts deleted" sign="−" items={parts.removed} />
          <Changes title="Parts changed" sign="~" items={parts.changed} />
          <Changes title="Nets added" sign="+" items={nets.added} />
          <Changes title="Nets gone" sign="−" items={nets.removed} />
          <Changes title="Nets changed" sign="~" items={nets.changed} />
        </ul>
      )}
      {found.conflicts.length > 0 && (
        <Section title="Needs a decision">
          <ul className="divide-y divide-line">
            {found.conflicts.map((c) => (
              <li key={c.id} className="py-2">
                <p className="break-words text-warn">{c.message}</p>
                <Toggle label={c.copper ? 'I have seen this' : 'I have seen this. Go on without it'} checked={accepted.includes(c.id)} onChange={() => setAccepted((list) => toggle(list, c.id))} />
                {c.copper && <Toggle label="Take that copper off the board" checked={strip.includes(c.id)} onChange={() => setStrip((list) => toggle(list, c.id))} />}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {found.ready.length > 1 && (
        <details className="mt-4">
          <summary className="flex min-h-11 cursor-pointer items-center text-muted">Choose which parts to place</summary>
          <ul>
            {found.ready.map((id) => (
              <li key={id}>
                <Toggle label={nameOf(id)} checked={!skipped.includes(id)} onChange={() => setSkipped((list) => toggle(list, id))} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {!found.settled && (
        <div className="mt-4 space-y-2">
          <Button look="primary" disabled={open.length > 0} onClick={apply}>
            {place.length ? `Update board and place ${place.length}` : 'Update board'}
          </Button>
          <p className="text-sm text-muted">
            {open.length ? 'Look at each point above first.' : 'One undo takes the whole update back. New parts go on free board to the front; move them in the 3D Studio.'}
          </p>
        </div>
      )}
    </div>
  );
}
