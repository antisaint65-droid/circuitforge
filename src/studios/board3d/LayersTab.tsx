import type { ProjectDocument } from '@/shared/project/model';
import { formatLength, type LengthUnit } from '@/shared/core/units';
import { stackupOf } from '@/shared/pcb/board';
import { Button, Section, Select } from '@/shared/ui/controls';
import { Slider, Toggle } from '@/shared/ui/fields';
import type { LayerLook } from './boardScene';
import type { BoardLook } from './state';

const PLAIN: LayerLook = { visible: true, opacity: 1 };

export function LayersTab(props: { project: ProjectDocument; look: BoardLook; units: LengthUnit; set: (change: Partial<BoardLook>) => void; setLayer: (id: string, change: Partial<LayerLook>) => void }) {
  const { project, look, units, set, setLayer } = props;
  const { pcb, connectivity } = project;
  // Paste and the outline are data for the factory. There is nothing of them to see on a finished board.
  const layers = pcb.layers.filter((l) => l.kind !== 'paste' && l.kind !== 'outline');
  const nameOf = (id: string) => connectivity.nets.find((n) => n.id === id)?.name ?? 'unknown net';
  const contents = (id: string) => {
    const tracks = pcb.tracks.filter((t) => t.layerId === id).length;
    const zones = [...new Set(pcb.zones.filter((z) => z.layerId === id).map((z) => nameOf(z.netId)))];
    return [zones.length && `${zones.join(', ')} pour`, tracks && `${tracks} ${tracks === 1 ? 'track' : 'tracks'}`].filter(Boolean).join(', ');
  };
  return (
    <div>
      <Section title="See inside">
        <div className="space-y-3">
          <Slider label="Pull layers apart" value={look.exploded} onChange={(exploded) => set({ exploded })} />
          <Slider label="Board material" value={look.substrate} onChange={(substrate) => set({ substrate })} ends={['Hidden', 'Solid']} />
          <Slider label="Parts" value={look.parts} onChange={(parts) => set({ parts })} ends={['Hidden', 'Solid']} />
          <Toggle label="Slice through the board" checked={look.cut !== null} onChange={(on) => set({ cut: on ? { axis: 'x', at: 0.5 } : null })} />
          {look.cut && (
            <div className="space-y-2">
              <Slider label="Where to slice" value={look.cut.at} step={0.002} onChange={(at) => set({ cut: { ...look.cut!, at } })} />
              <Button onClick={() => set({ cut: { at: look.cut!.at, axis: look.cut!.axis === 'x' ? 'y' : 'x' } })}>Slice the other way</Button>
            </div>
          )}
          <Toggle label="Show connections still to route" checked={look.airwires} onChange={(airwires) => set({ airwires })} />
          <Toggle label="Show connections not confirmed" checked={look.unproven} onChange={(unproven) => set({ unproven })} />
          <p className="text-sm text-muted">Yellow lines have no copper yet. Dashed blue lines depend on a copper area whose fill is not worked out, so they may be open too.</p>
        </div>
      </Section>
      <Section title="Highlight a net">
        <Select label="Net" value={look.netId ?? ''} onChange={(id) => set({ netId: id || null })} options={[{ value: '', label: 'None' }, ...connectivity.nets.map((n) => ({ value: n.id, label: n.name }))]} />
      </Section>
      <Section title="Layers" action={look.solo ? <Button onClick={() => set({ solo: null })}>Show all</Button> : undefined}>
        <ul className="divide-y divide-line">
          {layers.map((layer) => {
            const { visible, opacity } = look.layers[layer.id] ?? PLAIN;
            const inside = contents(layer.id);
            return (
              <li key={layer.id} className="py-2">
                <div className="flex items-center justify-between gap-3">
                  <Toggle label={layer.name} checked={visible} onChange={(v) => setLayer(layer.id, { visible: v })} />
                  <button type="button" aria-pressed={look.solo === layer.id} aria-label={`Show only ${layer.name}`} onClick={() => set({ solo: look.solo === layer.id ? null : layer.id })} className="min-h-11 rounded-md px-3 text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-gold">
                    Only
                  </button>
                </div>
                {inside && <p className="pl-9 text-sm text-muted">{inside}</p>}
                {visible && <Slider label={`${layer.name} opacity`} hideLabel value={opacity} onChange={(o) => setLayer(layer.id, { opacity: o })} />}
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title="Stackup">
        <StackDrawing project={project} units={units} netId={look.netId} />
      </Section>
    </div>
  );
}

const LAYER = 14;
const GAP = 30;
/** A side view of the layers, not to scale, with each kind of via drawn through what it joins. It needs no 3D. */
export function StackDrawing({ project, units, netId }: { project: ProjectDocument; units: LengthUnit; netId: string | null }) {
  const { pcb } = project;
  const stack = stackupOf(pcb);
  const copper = pcb.layers.filter((l) => l.kind === 'copper');
  const height = copper.length * LAYER + (copper.length - 1) * GAP + 16;
  const sizes = [...Map.groupBy(pcb.vias, (v) => `${v.drill}/${v.diameter}`).values()].slice(0, 3);
  const lit = netId !== null && pcb.vias.some((v) => v.netId === netId);
  return (
    <div className="space-y-2">
      <svg viewBox={`0 0 320 ${height}`} role="img" aria-label={`${copper.length} copper layers, ${formatLength(pcb.thickness, units)} thick. ${pcb.vias.length} vias go through every layer.`} className="board w-full rounded-md bg-ground">
        {copper.map((layer, i) => {
          const y = 8 + i * (LAYER + GAP);
          const between = stack.dielectrics[i];
          return (
            <g key={layer.id}>
              <rect x="0" y={y} width="320" height={LAYER} fill="#c8743c" />
              <text x="8" y={y + 11} fontSize="11" fill="#1a1005" fontWeight="600">{layer.name}</text>
              <text x="312" y={y + 11} fontSize="11" fill="#1a1005" textAnchor="end">{formatLength(stack.copper[i]!, units)}</text>
              {between && (
                <>
                  <rect x="0" y={y + LAYER} width="320" height={GAP} fill={between.kind === 'core' ? '#5d5230' : '#4b4530'} />
                  <text x="8" y={y + LAYER + 19} fontSize="11" fill="#efe7cf">{between.kind === 'core' ? 'Core' : 'Prepreg'}</text>
                  <text x="312" y={y + LAYER + 19} fontSize="11" fill="#efe7cf" textAnchor="end">{formatLength(between.thickness, units)}</text>
                </>
              )}
            </g>
          );
        })}
        {sizes.map((vias, i) => {
          const x = 150 + i * 40;
          return (
            <g key={i}>
              <rect x={x} y="4" width="22" height={height - 8} fill={lit && vias.some((v) => v.netId === netId) ? '#39c5ff' : '#e0a06a'} />
              <rect x={x + 6} y="4" width="10" height={height - 8} fill="#121415" />
            </g>
          );
        })}
      </svg>
      <p className="text-sm text-muted">
        Not to scale. {stack.stated ? 'These are the thicknesses you entered.' : `Only the total of ${formatLength(pcb.thickness, units)} is known. The layer thicknesses are assumed for drawing; enter the real ones under Board.`}
        {pcb.vias.length > 0 && ` ${pcb.vias.length} ${pcb.vias.length === 1 ? 'via goes' : 'vias go'} through every layer; other kinds are not supported yet.`}
      </p>
    </div>
  );
}
