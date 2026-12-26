import { useState } from 'react';
import type { Point } from '@/shared/core/geometry';
import { mm } from '@/shared/core/units';
import type { EngineeringApi } from '@/shared/engineering/api';
import type { EngineeringCommand, PartBundle } from '@/shared/engineering/commands';
import type { Box } from '@/shared/pcb/board';
import type { ProjectDocument } from '@/shared/project/model';
import { sheetIndex, symbolFor, unitCount } from '@/shared/schematic/geometry';
import { notDrawn } from '@/shared/schematic/graph';
import type { SchematicSheet } from '@/shared/schematic/model';
import type { SymbolShape } from '@/shared/shapes/model';
import { Button, Section } from '@/shared/ui/controls';
import { symbolBox } from '@/shared/ui/drawings';
import { Problem } from '@/shared/ui/fields';
import { LibraryPicker } from '@/shared/ui/LibraryPicker';
import type { RunCommand } from '@/shared/ui/runner';
import { boxesOn, freeSpot, wiresBoxes } from './sheetItems';

const sizeOf = (shape: SymbolShape, unit = 1): Box => {
  const b = symbolBox(shape, unit, 1.5);
  return { minX: mm(b.x), minY: mm(b.y), maxX: mm(b.x + b.w), maxY: mm(b.y + b.h) };
};

export function PartsTab(props: {
  api: EngineeringApi;
  project: ProjectDocument;
  sheet: SchematicSheet;
  run: RunCommand;
  selected: readonly string[];
  middle: () => Point;
  onShow: (sheetId: string, symbolId: string, at: Point) => void;
}) {
  const { api, project, sheet, run, selected, middle, onShow } = props;
  const [problem, setProblem] = useState<string | null>(null);
  const index = sheetIndex(project);
  const { parts } = notDrawn(project);
  const waiting = parts.flatMap((id) => index.component(id) ?? []);
  // A part with several sections is only partly drawn until each has a place.
  const sections = project.components.flatMap((c) => {
    const shape = index.shape(c.id);
    const drawn = project.schematic.sheets.flatMap((s) => s.symbols.filter((x) => x.componentId === c.id).map((x) => x.unit));
    const units = shape ? unitCount(shape) : 1;
    return units > 1 && drawn.length && drawn.length < units ? [{ component: c, left: units - drawn.length }] : [];
  });

  /** Shows what was just drawn. The project prop is still the old one here, so it asks for the new. */
  const show = (componentId: string) => {
    const now = api.query.project();
    const symbol = now?.schematic.sheets.find((s) => s.id === sheet.id)?.symbols.filter((s) => s.componentId === componentId).at(-1);
    if (symbol) onShow(sheet.id, symbol.id, symbol.position);
  };
  const taken = () => [...boxesOn(project, sheet).map((b) => b.box), ...wiresBoxes(sheet)];
  const draw = (ids: readonly string[]) => {
    const busy = taken();
    const from = middle();
    const commands = ids.map((componentId): EngineeringCommand => {
      const size = sizeOf(index.shape(componentId)!);
      const position = freeSpot(busy, size, from);
      busy.push({ minX: position.x + size.minX, maxX: position.x + size.maxX, minY: position.y + size.minY, maxY: position.y + size.maxY });
      return { type: 'symbol.place', componentId, sheetId: sheet.id, position };
    });
    const result = commands.length === 1 ? api.execute(commands[0]!) : api.executeAll(`Draw ${commands.length} parts`, commands);
    setProblem(result.ok ? null : result.error.message);
    if (result.ok) show(ids[0]!);
  };
  const add = (bundle: PartBundle) => {
    const kept = project.definitions.find((d) => d.id === bundle.definition.id);
    const shape = kept ? symbolFor(project, kept) : symbolFor({ shapes: { symbols: bundle.symbols ?? [], footprints: [] } }, bundle.definition);
    const done = run({ type: 'component.add', ...bundle, draw: { sheetId: sheet.id, position: freeSpot(taken(), sizeOf(shape), middle()) } });
    if (done?.createdId) show(done.createdId);
  };

  return (
    <div>
      {waiting.length > 0 && (
        <Section
          title="Not drawn yet"
          action={
            waiting.length > 1 ? (
              <Button look="primary" onClick={() => draw(waiting.map((c) => c.id))}>
                Draw all {waiting.length}
              </Button>
            ) : undefined
          }
        >
          <ul className="divide-y divide-line">
            {waiting.map((c) => (
              <li key={c.id} className="flex min-h-12 items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  {c.reference} <span className="text-muted">{c.value || index.definition(c.id)?.name}</span>
                </span>
                <Button label={`Draw ${c.reference}`} onClick={() => draw([c.id])}>
                  Draw
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-muted">Their connections are already in the project. Drawing them changes nothing electrical.</p>
        </Section>
      )}
      {sections.length > 0 && (
        <Section title="Sections still to draw">
          <ul className="divide-y divide-line">
            {sections.map(({ component, left }) => (
              <li key={component.id} className="flex min-h-12 items-center justify-between gap-3 py-2">
                <span>
                  {component.reference} <span className="text-muted">{left} left</span>
                </span>
                <Button label={`Draw next section of ${component.reference}`} onClick={() => draw([component.id])}>
                  Draw next
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Problem>{problem}</Problem>
      <Section title="On the drawing">
        {project.schematic.sheets.every((s) => s.symbols.length === 0) ? (
          <p className="text-muted">Nothing is drawn yet.</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2">
            {project.schematic.sheets.flatMap((s) =>
              s.symbols.map((placed) => {
                const component = index.component(placed.componentId);
                return (
                  <li key={placed.id}>
                    <button type="button" aria-pressed={selected.includes(placed.id)} onClick={() => onShow(s.id, placed.id, placed.position)} className="min-h-12 w-full rounded-md bg-raised px-3 py-1 text-left hover:bg-line aria-pressed:bg-line aria-pressed:text-gold">
                      <span className="block font-semibold">
                        {component?.reference ?? '?'}
                        {placed.unit > 1 && ` · ${placed.unit}`}
                      </span>
                      <span className="block truncate text-sm text-muted">{s.id === sheet.id ? component?.value || index.definition(placed.componentId)?.name : s.name}</span>
                    </button>
                  </li>
                );
              }),
            )}
          </ul>
        )}
      </Section>
      <Section title="Add from Library">
        <LibraryPicker library={api.library} where="to the sheet" onPick={add} />
      </Section>
    </div>
  );
}
