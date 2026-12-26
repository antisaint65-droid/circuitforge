import { useState } from 'react';
import type { Point } from '@/shared/core/geometry';
import { mm } from '@/shared/core/units';
import type { ProjectDocument } from '@/shared/project/model';
import type { SchematicSheet } from '@/shared/schematic/model';
import { Button, ConfirmDialog, PlainInput, Section, TextField } from '@/shared/ui/controls';
import type { RunCommand } from '@/shared/ui/runner';
import { boxesOn, freeSpot, wiresBoxes } from './sheetItems';

/** Sheets in reading order, each followed by the ones inside it. */
export function sheetTree(sheets: readonly SchematicSheet[], parentId?: string, depth = 0): { sheet: SchematicSheet; depth: number }[] {
  return sheets.filter((s) => s.parentId === parentId).flatMap((sheet) => [{ sheet, depth }, ...sheetTree(sheets, sheet.id, depth + 1)]);
}

export function SheetsTab({ project, sheet, run, middle, onOpen }: { project: ProjectDocument; sheet: SchematicSheet; run: RunCommand; middle: () => Point; onOpen: (sheetId: string) => void }) {
  const { sheets } = project.schematic;
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState(false);
  const add = (inside: boolean) => {
    const block = { minX: 0, minY: -mm(2.54), maxX: mm(25.4), maxY: mm(12.7) };
    const done = run({ type: 'sheet.add', name, ...(inside && { parentId: sheet.id, position: freeSpot([...boxesOn(project, sheet).map((b) => b.box), ...wiresBoxes(sheet)], block, middle()) }) });
    if (!done) return;
    setName('');
    if (!inside && done.createdId) onOpen(done.createdId);
  };
  return (
    <div>
      <ul className="space-y-2">
        {sheetTree(sheets).map(({ sheet: s, depth }) => (
          <li key={s.id} style={{ paddingLeft: `${Math.min(depth, 4) * 1.25}rem` }}>
            <button type="button" aria-current={s.id === sheet.id || undefined} onClick={() => onOpen(s.id)} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-md bg-raised px-3 text-left hover:bg-line aria-[current]:bg-line aria-[current]:text-gold">
              <span className="min-w-0 truncate">{s.name}</span>
              <span className="shrink-0 text-sm text-muted">{s.symbols.length} symbols</span>
            </button>
          </li>
        ))}
      </ul>
      <Section title={sheet.name}>
        <div className="space-y-3">
          <TextField
            label="Sheet name"
            value={sheet.name}
            validate={(text) => (!text.trim() ? 'A sheet needs a name.' : sheets.some((s) => s.id !== sheet.id && s.name === text.trim()) ? 'Another sheet has that name.' : null)}
            onCommit={(next) => run({ type: 'sheet.update', sheetId: sheet.id, name: next })}
          />
          <Button disabled={sheets.length === 1} onClick={() => setRemoving(true)}>
            Delete sheet
          </Button>
        </div>
      </Section>
      <Section title="Add a sheet">
        <div className="space-y-3">
          <PlainInput label="New sheet name" value={name} onChange={setName} placeholder="Power supply" />
          <div className="flex flex-wrap gap-2">
            <Button look="primary" disabled={!name.trim()} onClick={() => add(true)}>
              Add inside {sheet.name}
            </Button>
            <Button disabled={!name.trim()} onClick={() => add(false)}>
              Add beside it
            </Button>
          </div>
          <p className="text-sm text-muted">A sheet inside another shows as a block there, with the connections you give it. Nets with the same name are one net on every sheet either way.</p>
        </div>
      </Section>
      <ConfirmDialog
        title={`Delete sheet ${sheet.name}?`}
        body="Parts drawn on it stay in the project, connected as they are, and are listed as not drawn. You can undo this."
        confirm="Delete"
        danger
        open={removing}
        onConfirm={() => run({ type: 'sheet.remove', sheetId: sheet.id })}
        onClose={() => setRemoving(false)}
      />
    </div>
  );
}
