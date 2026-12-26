import { useState } from 'react';
import { formatLength, type LengthUnit, mm } from '@/shared/core/units';
import { boxOf, isRectangle, rectangleOutline, stackupOf, stackupThickness } from '@/shared/pcb/board';
import { type Appearance, COPPER_LAYER_COUNTS, type CopperLayerCount, type Corners, countCopperLayers, DEFAULT_APPEARANCE, MASK_COLORS, type Stackup } from '@/shared/pcb/model';
import type { ProjectDocument } from '@/shared/project/model';
import { Button, Choice, Section, Select } from '@/shared/ui/controls';
import type { RunCommand } from '@/shared/ui/runner';
import { LengthField } from '@/shared/ui/fields';
import { firstOutline } from '@/shared/pcb/place';

const COLOR_NAMES: Record<Appearance['mask'], string> = { green: 'Green', black: 'Black', blue: 'Blue', red: 'Red', white: 'White' };

export function BoardTab({ project, run, units, holeId, onHole }: { project: ProjectDocument; run: RunCommand; units: LengthUnit; holeId: string | null; onHole: (id: string | null) => void }) {
  const { pcb } = project;
  const box = boxOf(pcb.outline);
  const look = pcb.appearance ?? DEFAULT_APPEARANCE;
  const paint = (appearance: Partial<Appearance>) => run({ type: 'board.update', appearance });
  const resize = (width: number, height: number) => box && run({ type: 'board.update', outline: rectangleOutline(width, height, { x: box.minX, y: box.minY }) });
  const corners: Corners = pcb.corners ?? { style: 'rounded', size: mm(2) };
  return (
    <div>
      <Section title="Shape">
        {!box ? (
          <div className="space-y-3">
            <p>This project has no board outline yet.</p>
            <Button look="primary" onClick={() => run({ type: 'board.update', outline: firstOutline(project) })}>
              Draw a board
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {isRectangle(pcb.outline) ? (
              <div className="grid grid-cols-2 gap-3">
                <LengthField label="Board width" unit={units} min={mm(1)} value={box.maxX - box.minX} onCommit={(w) => resize(w, box.maxY - box.minY)} />
                <LengthField label="Board height" unit={units} min={mm(1)} value={box.maxY - box.minY} onCommit={(h) => resize(box.maxX - box.minX, h)} />
              </div>
            ) : (
              <div className="space-y-2">
                <p>
                  A custom outline with {pcb.outline.length} corners, {formatLength(box.maxX - box.minX, units)} by {formatLength(box.maxY - box.minY, units)}.
                </p>
                <Button onClick={() => resize(box.maxX - box.minX, box.maxY - box.minY)}>Make it a rectangle</Button>
              </div>
            )}
            <Choice
              label="Corners"
              value={pcb.corners?.style ?? 'square'}
              options={[{ value: 'square', label: 'Square' }, { value: 'rounded', label: 'Rounded' }, { value: 'chamfered', label: 'Chamfer' }]}
              onChange={(style) => run({ type: 'board.update', corners: style === 'square' ? null : { ...corners, style } })}
            />
            {pcb.corners && <LengthField label={pcb.corners.style === 'rounded' ? 'Corner radius' : 'Chamfer size'} unit={units} min={mm(0.1)} value={pcb.corners.size} onCommit={(size) => run({ type: 'board.update', corners: { ...corners, size } })} />}
          </div>
        )}
      </Section>
      <Section title="Look">
        <div className="space-y-4">
          <Select label="Solder mask" value={look.mask} options={MASK_COLORS.map((value) => ({ value, label: COLOR_NAMES[value] }))} onChange={(mask) => paint({ mask })} />
          <Choice label="Mask surface" value={look.gloss} options={[{ value: 'glossy', label: 'Glossy' }, { value: 'matte', label: 'Matte' }]} onChange={(gloss) => paint({ gloss })} />
          <Select label="Pad finish" value={look.finish} options={[{ value: 'enig', label: 'Gold (ENIG)' }, { value: 'hasl', label: 'Tin-lead (HASL)' }, { value: 'lead_free_hasl', label: 'Lead-free HASL' }]} onChange={(finish) => paint({ finish })} />
          <p className="text-sm text-muted">This sets how the board is drawn. A manufacturing job states its own finish.</p>
        </div>
      </Section>
      <Section title="Layers and thickness">
        <Layers project={project} run={run} units={units} />
      </Section>
      <Holes project={project} run={run} units={units} holeId={holeId} onHole={onHole} />
    </div>
  );
}

function Layers({ project, run, units }: { project: ProjectDocument; run: RunCommand; units: LengthUnit }) {
  const { pcb } = project;
  const [open, setOpen] = useState(false);
  const { stated, ...stack } = stackupOf(pcb);
  const change = (next: Stackup) => run({ type: 'board.update', stackup: next });
  return (
    <div className="space-y-4">
      <Select
        label="Copper layers"
        value={String(countCopperLayers(pcb))}
        options={COPPER_LAYER_COUNTS.map((n) => ({ value: String(n), label: String(n) }))}
        onChange={(n) => run({ type: 'board.update', copperLayers: Number(n) as CopperLayerCount })}
      />
      <LengthField label="Finished thickness" unit={units} min={mm(0.2)} value={pcb.thickness} onCommit={(thickness) => run({ type: 'board.update', thickness })} />
      <p className="text-sm text-muted">{stated ? `Each layer's thickness is entered. Together they make ${formatLength(stackupThickness(stack), units)}.` : 'The thickness of each layer is not entered, so the drawing assumes an even split.'}</p>
      {!open ? (
        <Button onClick={() => setOpen(true)}>{stated ? 'Edit each layer' : 'Enter each layer'}</Button>
      ) : (
        <div className="space-y-3">
          {stack.copper.map((copper, i) => (
            <div key={i} className="space-y-3">
              <LengthField label={`Copper ${i + 1}`} unit={units} min={1000} value={copper} onCommit={(nm) => change({ ...stack, copper: stack.copper.map((c, k) => (k === i ? nm : c)) })} />
              {stack.dielectrics[i] && (
                <div className="grid grid-cols-2 items-start gap-3">
                  <LengthField label={`Insulator ${i + 1}`} unit={units} min={10_000} value={stack.dielectrics[i].thickness} onCommit={(thickness) => change({ ...stack, dielectrics: stack.dielectrics.map((d, k) => (k === i ? { ...d, thickness } : d)) })} />
                  <Choice label={`Kind ${i + 1}`} value={stack.dielectrics[i].kind} options={[{ value: 'core', label: 'Core' }, { value: 'prepreg', label: 'Prepreg' }]} onChange={(kind) => change({ ...stack, dielectrics: stack.dielectrics.map((d, k) => (k === i ? { ...d, kind } : d)) })} />
                </div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {stated && <Button onClick={() => run({ type: 'board.update', stackup: null })}>Clear these</Button>}
            <Button onClick={() => setOpen(false)}>Done</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Holes({ project, run, units, holeId, onHole }: { project: ProjectDocument; run: RunCommand; units: LengthUnit; holeId: string | null; onHole: (id: string | null) => void }) {
  const holes = project.mechanical.mountingHoles;
  const box = boxOf(project.pcb.outline);
  const add = () => {
    const position = box ? { x: Math.round((box.minX + box.maxX) / 2), y: Math.round((box.minY + box.maxY) / 2) } : { x: 0, y: 0 };
    // The first one free, starting near the corners, where holes usually go.
    const inset = mm(4);
    const usual = box ? [[box.minX + inset, box.minY + inset], [box.maxX - inset, box.minY + inset], [box.minX + inset, box.maxY - inset], [box.maxX - inset, box.maxY - inset]].map(([x, y]) => ({ x: x!, y: y! })) : [];
    const free = usual.find((p) => !holes.some((h) => Math.hypot(h.position.x - p.x, h.position.y - p.y) < h.diameter)) ?? position;
    const done = run({ type: 'mounting_hole.add', position: free, diameter: mm(3.2) });
    if (done) onHole(done.createdId);
  };
  return (
    <Section title="Mounting holes" action={<Button onClick={add}>Add hole</Button>}>
      {holes.length === 0 && <p className="text-muted">None yet.</p>}
      <ul className="divide-y divide-line">
        {holes.map((h, i) => (
          <li key={h.id} className="py-2">
            <button type="button" aria-expanded={holeId === h.id} onClick={() => onHole(holeId === h.id ? null : h.id)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left">
              <span>Hole {i + 1}</span>
              <span className="text-muted">{formatLength(h.diameter, units)}</span>
            </button>
            {holeId === h.id && (
              <div className="space-y-3 pb-2">
                <div className="grid grid-cols-2 gap-3">
                  <LengthField label="Hole X" unit={units} value={h.position.x} onCommit={(x) => run({ type: 'mounting_hole.update', holeId: h.id, position: { ...h.position, x } })} />
                  <LengthField label="Hole Y (down)" unit={units} value={h.position.y} onCommit={(y) => run({ type: 'mounting_hole.update', holeId: h.id, position: { ...h.position, y } })} />
                  <LengthField label="Diameter" unit={units} min={mm(0.5)} value={h.diameter} onCommit={(diameter) => run({ type: 'mounting_hole.update', holeId: h.id, diameter })} />
                </div>
                <Button onClick={() => run({ type: 'mounting_hole.remove', holeId: h.id }) && onHole(null)}>Delete hole</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
