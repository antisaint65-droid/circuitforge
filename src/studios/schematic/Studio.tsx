import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CommandReceipt } from '@/shared/engineering/api';
import type { CommandDiagnostic, EngineeringCommand } from '@/shared/engineering/commands';
import type { JoinAnswers } from '@/shared/engineering/schematicCommands';
import type { Point } from '@/shared/core/geometry';
import type { ProjectDocument } from '@/shared/project/model';
import type { StudioProps } from '@/shared/studio/contract';
import { useFocus } from '@/shared/navigation/focus';
import { routeHref } from '@/shared/navigation/routes';
import { BoardReview } from '@/shared/ui/BoardReview';
import { Button, ConfirmDialog, Dialog, PlainInput } from '@/shared/ui/controls';
import { ChecksPanel } from '@/shared/ui/ChecksPanel';
import { Icon } from '@/shared/ui/Icon';
import { LessonCard } from '@/shared/ui/LessonCard';
import { createRunner, type Said } from '@/shared/ui/runner';
import { ToolButton, UndoButtons } from '@/shared/ui/tools';
import { useChecks } from '@/shared/ui/useChecks';
import { Inspector } from './Inspector';
import { NetsTab } from './NetsTab';
import { PartsTab } from './PartsTab';
import { kindOf, signSpot } from './sheetItems';
import { SheetsTab } from './SheetsTab';
import { type SheetHandle, SheetView, type Tap } from './SheetView';
import { DEFAULT_LOOK, type SchematicLook, type SchematicTab, type Tool, useSession } from './state';

const TABS: readonly { id: SchematicTab; label: string }[] = [
  { id: 'selected', label: 'Inspect' },
  { id: 'parts', label: 'Parts' },
  { id: 'sheets', label: 'Sheets' },
  { id: 'nets', label: 'Nets' },
  { id: 'board', label: 'Board' },
  { id: 'checks', label: 'Checks' },
];
const TOOLS: readonly { id: Tool; label: string; hint: string }[] = [
  { id: 'select', label: 'Select', hint: '' },
  { id: 'wire', label: 'Wire', hint: 'Tap a pin or a wire to start.' },
  { id: 'label', label: 'Label', hint: 'Tap the pin or wire to name.' },
  { id: 'power', label: 'Power', hint: 'Tap the pin or wire to supply.' },
  { id: 'ground', label: 'Ground', hint: 'Tap the pin or wire to ground.' },
  { id: 'open', label: 'No connect', hint: 'Tap a pin that is meant to stay open.' },
];

/** Commands that can meet a question only the person can answer. */
type Joining = Extract<EngineeringCommand, { type: 'wire.add' | 'label.add' | 'power.add' }>;
interface Question {
  command: Joining;
  about: CommandDiagnostic;
}

export default function Studio({ project, api }: StudioProps) {
  return project ? <Schematic key={project.id} project={project} api={api} /> : null;
}

function Schematic({ project, api }: { project: ProjectDocument; api: StudioProps['api'] }) {
  const session = useSession();
  const look = session.projectId === project.id ? session.look : DEFAULT_LOOK;
  const setLook = session.set;
  const set = useCallback((change: Partial<SchematicLook> | ((look: SchematicLook) => Partial<SchematicLook>)) => setLook(project.id, change), [setLook, project.id]);
  const [said, setSaid] = useState<Said>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [naming, setNaming] = useState<{ kind: 'label' | 'power' | 'ground'; tap: Tap } | null>(null);
  const [deleting, setDeleting] = useState<{ ids: string[]; onBoard: string[]; sheets: string[] } | null>(null);
  const run = useMemo(() => createRunner(api, setSaid), [api]);
  const view = useRef<SheetHandle>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const [mark, setMark] = useState<{ at: Point; sheetId: string } | null>(null);
  const report = useChecks(project);

  // A finding asked for a spot, here or from another screen.
  const { wanted, take } = useFocus();
  useEffect(() => {
    const focus = wanted && take(project.id, 'schematic');
    if (focus?.place.view !== 'schematic') return;
    const { sheetId, symbolId, at } = focus.place;
    set({ sheetId, selected: symbolId ? [symbolId] : [], netId: focus.netId, tool: 'select', wire: null, several: false, tab: 'checks' });
    setMark({ at, sheetId });
    drawing.current?.scrollIntoView({ block: 'nearest' });
  }, [wanted, take, project.id, set]);

  const { sheets } = project.schematic;
  const sheet = sheets.find((s) => s.id === look.sheetId) ?? sheets[0]!;
  // Undo, or another tab, can remove what was selected or half drawn.
  const selected = look.selected.filter((id) => kindOf(project, sheet, id));
  const netId = project.connectivity.nets.some((n) => n.id === look.netId) ? look.netId : null;
  const wire = look.wire && (look.wire.from.kind === 'port' || kindOf(project, sheet, look.wire.from.id)) ? look.wire : null;
  const shown = useMemo(() => ({ ...look, selected, netId, wire }), [look, selected.join(), netId, wire]);

  /** Runs a joining command, and turns a question it raises into one the person can answer. */
  const join = (command: Joining): CommandReceipt | null => {
    const result = api.execute(command);
    if (result.ok) {
      setSaid(result.value.notices.length ? { notices: result.value.notices } : null);
      return result.value;
    }
    const { diagnostics, message, details } = result.error;
    const about = diagnostics.find((d) => d.level === 'needs_decision' && d.decision);
    if (about && !diagnostics.some((d) => d.level === 'blocking')) setQuestion({ command, about });
    else setSaid({ problem: [message, ...details].join(' ') });
    return null;
  };
  const goTo = (sheetId: string) => set({ sheetId, selected: [], wire: null });

  const tap = (at: Tap) => {
    setSaid(null);
    setMark(null);
    if (look.tool === 'select') {
      const { thing } = at;
      if (!thing) return look.several ? undefined : set({ selected: [], netId: null });
      const drawnNet = [...sheet.wires, ...sheet.labels, ...(sheet.powers ?? []), ...(sheet.junctions ?? [])].find((i) => i.id === thing.id)?.netId ?? null;
      if (look.several) return set({ selected: selected.includes(thing.id) ? selected.filter((id) => id !== thing.id) : [...selected, thing.id] });
      return set({ selected: [thing.id], netId: drawnNet, tab: 'selected' });
    }
    if (look.tool === 'wire') return tapWire(at);
    if (look.tool === 'open') {
      const target = at.joint?.target;
      if (target?.kind !== 'pin') return setSaid({ problem: 'Tap a pin.' });
      const mark = sheet.noConnects?.find((m) => m.symbolId === target.id && m.pinId === target.pinId);
      run(mark ? { type: 'drawing.remove', sheetId: sheet.id, ids: [mark.id] } : { type: 'no_connect.add', sheetId: sheet.id, symbolId: target.id, pinId: target.pinId! });
      return;
    }
    setNaming({ kind: look.tool, tap: at });
  };
  const tapWire = ({ joint, at }: Tap) => {
    if (!wire) {
      if (!joint) return setSaid({ problem: 'Start on a pin, a wire, a label or a power sign.' });
      return set({ wire: { from: joint.target, at: joint.position, via: [] } });
    }
    if (!joint) return set({ wire: { ...wire, via: [...wire.via, at] } });
    // A second tap on the first end puts the wire down again.
    if (joint.target.kind !== 'wire' && joint.target.id === wire.from.id && joint.target.pinId === (wire.from as { pinId?: string }).pinId) return set({ wire: null });
    join({ type: 'wire.add', sheetId: sheet.id, from: wire.from, to: joint.target, via: [...wire.via] });
    set({ wire: null });
  };
  const placeSign = (name: string, scope: 'local' | 'global' | 'sheet') => {
    if (!naming) return;
    const { kind, tap: at } = naming;
    const base = { sheetId: sheet.id, name, ...(at.joint && { on: at.joint.target }) };
    if (kind === 'label') join({ type: 'label.add', ...base, scope, ...(at.joint ? signSpot(at.joint, 'label') : { position: at.at }) });
    else join({ type: 'power.add', ...base, style: kind, ...(at.joint ? signSpot(at.joint, kind) : { position: at.at }) });
    setNaming(null);
  };

  const move = (by: Point) => {
    const ids = selected.filter((id) => !['wire', 'bus'].includes(kindOf(project, sheet, id)!));
    if (ids.length) run({ type: 'drawing.move', sheetId: sheet.id, ids, by });
  };
  const symbolsOf = (ids: readonly string[]) => sheet.symbols.filter((s) => ids.includes(s.id));
  const erase = (ids: string[]) => {
    const parts = [...new Set(symbolsOf(ids).map((s) => s.componentId))];
    const inner = ids.filter((id) => kindOf(project, sheet, id) === 'block');
    const marks = ids.filter((id) => !inner.includes(id) && !symbolsOf([id]).length);
    const commands: EngineeringCommand[] = [
      ...(marks.length ? [{ type: 'drawing.remove' as const, sheetId: sheet.id, ids: marks }] : []),
      ...parts.map((componentId) => ({ type: 'component.remove' as const, componentId })),
      ...inner.map((sheetId) => ({ type: 'sheet.remove' as const, sheetId })),
    ];
    const done = commands.length === 1 ? run(commands[0]!) : null;
    if (commands.length > 1) {
      const result = api.executeAll(`Delete ${ids.length} things`, commands);
      const notices = result.ok ? result.value.reports.flatMap((r) => r.notices) : [];
      setSaid(result.ok ? (notices.length ? { notices } : null) : { problem: [result.error.message, ...result.error.details].join(' ') });
      if (!result.ok) return;
    } else if (!done) return;
    set({ selected: [], netId: null });
  };
  /** Asks first when more than the drawing is about to change. */
  const askErase = (ids: string[]) => {
    if (!ids.length) return;
    const placed = new Set(project.pcb.footprints.map((p) => p.componentId));
    const onBoard = [...new Set(symbolsOf(ids).filter((s) => placed.has(s.componentId)).map((s) => project.components.find((c) => c.id === s.componentId)?.reference ?? '?'))];
    const named = ids.flatMap((id) => (kindOf(project, sheet, id) === 'block' ? [sheets.find((s) => s.id === id)!.name] : []));
    if (onBoard.length || named.length) setDeleting({ ids, onBoard, sheets: named });
    else erase(ids);
  };
  const turn = () => {
    const [id] = selected;
    if (selected.length !== 1 || !id) return;
    const item = sheet.symbols.find((s) => s.id === id) ?? sheet.powers?.find((p) => p.id === id) ?? sheet.labels.find((l) => l.id === id);
    if (item) run({ type: 'symbol.turn', sheetId: sheet.id, id, rotation: (item.rotation ?? 0) + (sheet.powers?.some((p) => p.id === id) ? 180 : 90) });
  };

  const only = selected.length === 1 ? kindOf(project, sheet, selected[0]!) : null;
  const symbol = only === 'symbol' ? sheet.symbols.find((s) => s.id === selected[0]) : undefined;
  const netName = project.connectivity.nets.find((n) => n.id === netId)?.name;
  const urgent = report ? report.counts.error + report.counts.warning : 0;
  const hint = look.tool === 'wire' && wire ? 'Tap where it ends, or empty paper for a bend.' : TOOLS.find((t) => t.id === look.tool)!.hint;
  const quick = 'min-h-11 min-w-11 rounded-md bg-black/65 px-3 hover:bg-raised disabled:opacity-40';

  return (
    <div className="mx-auto max-w-6xl rail:grid rail:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] rail:items-start">
      <div ref={drawing} className={look.wide ? 'fixed inset-0 z-40 flex flex-col bg-ground pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]' : 'top-0 z-20 bg-ground rail:sticky [@media(min-height:44rem)]:sticky'}>
        <div className={`board relative overflow-hidden bg-ground ${look.wide ? 'min-h-0 flex-1' : 'h-[38dvh] min-h-56 rail:h-[calc(100dvh-10.5rem)] rail:min-h-44'}`}>
          <SheetView ref={view} project={project} sheet={sheet} look={shown} view={look.views[sheet.id]} mark={mark?.sheetId === sheet.id ? mark : null} onView={(v) => set((l) => ({ views: { ...l.views, [sheet.id]: v } }))} onTap={tap} onMove={move} onKey={(key) => (key === 'delete' ? askErase(selected) : key === 'turn' ? turn() : set({ tool: 'select', wire: null, selected: [], netId: null }))} />
          <p aria-live="polite" className="pointer-events-none absolute top-2 left-2 max-w-[55%] rounded bg-black/65 px-2 text-sm empty:hidden">
            {[sheets.length > 1 && sheet.name, hint, netName && `Net ${netName}`, selected.length > 1 && `${selected.length} selected`].filter(Boolean).join(' · ')}
          </p>
          <div className="absolute top-2 right-2 flex gap-1 rounded-md bg-black/55">
            <UndoButtons api={api} />
            <ToolButton pressed={look.wide} label={look.wide ? 'Leave full view' : 'Full view'} onClick={() => set({ wide: !look.wide })}>
              <Icon name={look.wide ? 'close' : 'expand'} />
            </ToolButton>
          </div>
          <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-end justify-between gap-2 *:pointer-events-auto">
            <div className="flex gap-1">
              <button type="button" className={quick} aria-label="Zoom out" onClick={() => view.current?.zoom(1 / 1.4)}>
                −
              </button>
              <button type="button" className={quick} aria-label="Zoom in" onClick={() => view.current?.zoom(1.4)}>
                +
              </button>
              <button type="button" className={quick} onClick={() => view.current?.fit()}>
                Fit
              </button>
            </div>
            {(selected.length > 0 || look.wide) && (
              <div className="flex flex-wrap justify-end gap-1">
                {(symbol || only === 'power' || only === 'label') && (
                  <button type="button" className={quick} aria-label="Turn" onClick={turn}>
                    ⟲
                  </button>
                )}
                {symbol && (
                  <button type="button" className={quick} aria-label="Mirror" onClick={() => run({ type: 'symbol.turn', sheetId: sheet.id, id: symbol.id, mirrored: !symbol.mirrored })}>
                    ⇋
                  </button>
                )}
                {selected.length > 0 && (
                  <button type="button" className={quick} onClick={() => askErase(selected)}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <div role="toolbar" aria-label="Drawing tools" className="flex items-center overflow-x-auto border-b border-line bg-panel px-1">
          {TOOLS.map((tool) => (
            <ToolButton key={tool.id} pressed={look.tool === tool.id} onClick={() => set({ tool: tool.id, wire: null, several: false, ...(tool.id !== 'select' && { selected: [] }) })}>
              <span className="whitespace-nowrap">{tool.label}</span>
            </ToolButton>
          ))}
          <ToolButton pressed={look.several} onClick={() => set({ several: !look.several, tool: 'select', wire: null })}>
            <span className="whitespace-nowrap">Select several</span>
          </ToolButton>
        </div>
      </div>
      <div className="min-w-0 px-4 pb-8">
        <div role="tablist" aria-label="Schematic tools" className="sticky top-0 z-10 -mx-4 flex overflow-x-auto border-b border-line bg-ground px-2 [@media(min-height:44rem)]:top-[calc(max(38dvh,14rem)+2.75rem)] rail:top-0">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`schematic-tab-${tab.id}`}
              aria-selected={look.tab === tab.id}
              aria-controls="schematic-panel"
              onClick={() => set({ tab: tab.id })}
              className="min-h-12 shrink-0 border-b-2 border-transparent px-3 text-muted aria-selected:border-gold aria-selected:text-ink"
            >
              {tab.label}
              {tab.id === 'checks' && urgent > 0 && <span className="ml-1.5 text-warn">{urgent}</span>}
            </button>
          ))}
        </div>
        {said?.problem && (
          <p role="alert" className="mt-4 text-danger">
            {said.problem}
          </p>
        )}
        {said?.notices?.map((note) => (
          <p key={note} role="status" className="mt-4 text-warn">
            {note}
          </p>
        ))}
        <div role="tabpanel" id="schematic-panel" aria-labelledby={`schematic-tab-${look.tab}`} className="pt-4">
          {look.tab === 'selected' && (
            <Inspector
              project={project}
              sheet={sheet}
              selected={selected}
              run={run}
              onErase={askErase}
              onOpenSheet={goTo}
              onNet={(id) => set({ netId: id, tab: 'nets' })}
              onWireFrom={(end, at) => {
                set({ tool: 'wire', wire: { from: end, at, via: [] } });
                view.current?.reveal(at);
              }}
            />
          )}
          {look.tab === 'parts' && (
            <>
              <LessonCard place="schematic" lessonId="studio:schematic" />
              <PartsTab
                api={api}
                project={project}
                sheet={sheet}
                run={run}
                selected={selected}
                middle={() => view.current?.middle() ?? { x: 0, y: 0 }}
                onShow={(sheetId, symbolId, at) => {
                  set({ sheetId, selected: [symbolId], wire: null, tool: 'select' });
                  if (sheetId === sheet.id) requestAnimationFrame(() => view.current?.reveal(at));
                }}
              />
            </>
          )}
          {look.tab === 'sheets' && <SheetsTab project={project} sheet={sheet} run={run} middle={() => view.current?.middle() ?? { x: 0, y: 0 }} onOpen={goTo} />}
          {look.tab === 'nets' && <NetsTab project={project} run={run} netId={netId} onNet={(id) => set({ netId: id })} />}
          {look.tab === 'board' && (
            <>
              <BoardReview project={project} api={api} say={setSaid} />
              <p className="mt-4">
                <a href={routeHref({ page: 'studio', studio: 'board3d', projectId: project.id })} className="inline-flex min-h-11 items-center text-gold underline underline-offset-4">
                  Open the board in the 3D Studio
                </a>
              </p>
            </>
          )}
          {look.tab === 'checks' && (
            <div>
              <p className="mb-4 rounded-md bg-panel p-3 text-warn">These checks go by pin types, stated voltages and ratings on record. They do not simulate the circuit, or tell whether it does what you want.</p>
              <ChecksPanel project={project} place="schematic" />
            </div>
          )}
        </div>
      </div>

      <Dialog title={naming?.kind === 'ground' ? 'Ground sign' : naming?.kind === 'power' ? 'Power sign' : 'Net label'} open={naming !== null} onClose={() => setNaming(null)}>
        {naming && <NameForm project={project} kind={naming.kind} inside={sheet.parentId !== undefined} loose={!naming.tap.joint} onDone={placeSign} />}
      </Dialog>
      <Dialog title="Before joining these" open={question !== null} onClose={() => setQuestion(null)}>
        {question && (
          <Ask
            project={project}
            question={question}
            onAnswer={(answers) => {
              setQuestion(null);
              join({ ...question.command, ...answers });
            }}
            onCancel={() => setQuestion(null)}
          />
        )}
      </Dialog>
      <ConfirmDialog
        title={deleting?.sheets.length ? `Delete sheet ${deleting.sheets.join(', ')}?` : `Delete ${deleting?.onBoard.join(', ')}?`}
        body={[
          deleting?.onBoard.length && `${deleting.onBoard.join(', ')} ${deleting.onBoard.length === 1 ? 'is' : 'are'} on the board. Deleting takes ${deleting.onBoard.length === 1 ? 'it' : 'them'} off the board too, and leaves any tracks behind.`,
          deleting?.sheets.length && 'Parts drawn on the sheet stay in the project, connected as they are, and are listed as not drawn.',
          'You can undo this.',
        ]
          .filter(Boolean)
          .join(' ')}
        confirm="Delete"
        danger
        open={deleting !== null}
        onConfirm={() => deleting && erase(deleting.ids)}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

function NameForm({ project, kind, inside, loose, onDone }: { project: ProjectDocument; kind: 'label' | 'power' | 'ground'; inside: boolean; loose: boolean; onDone: (name: string, scope: 'local' | 'global' | 'sheet') => void }) {
  const known = project.connectivity.nets.filter((n) => (kind === 'label' ? !n.autoNamed : n.kind === kind)).map((n) => n.name);
  const usual = kind === 'power' ? ['+5V', '+3V3', 'VCC'] : kind === 'ground' ? ['GND'] : [];
  const offers = [...new Set([...known, ...usual])].slice(0, 12);
  const [name, setName] = useState(kind === 'label' ? '' : offers[0]!);
  const [port, setPort] = useState(false);
  const joins = known.includes(name.trim());
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onDone(name, port ? 'sheet' : 'local');
      }}
    >
      <PlainInput label="Net name" value={name} onChange={setName} />
      {offers.length > 0 && (
        <div role="group" aria-label="Names in use" className="flex flex-wrap gap-2">
          {offers.map((offer) => (
            <Button key={offer} onClick={() => setName(offer)}>
              {offer}
            </Button>
          ))}
        </div>
      )}
      {inside && kind === 'label' && (
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" checked={port} onChange={(e) => setPort(e.target.checked)} className="size-6 shrink-0 accent-gold" />
          Also show it on this sheet’s block outside
        </label>
      )}
      <p className="text-sm text-muted">
        {joins ? `This joins the existing net ${name.trim()}. The same name is the same net on every sheet.` : 'The same name is the same net on every sheet.'}
        {loose && ' Nothing is joined to it until you draw a wire to it.'}
      </p>
      <div className="flex justify-end">
        <Button type="submit" look="primary" disabled={!name.trim()}>
          Place
        </Button>
      </div>
    </form>
  );
}

type Approval = NonNullable<JoinAnswers['approve']>[number];
/** One question at a time. Answering may raise the next. */
function Ask({ project, question: { command, about }, onAnswer, onCancel }: { project: ProjectDocument; question: Question; onAnswer: (answers: JoinAnswers) => void; onCancel: () => void }) {
  const name = (id: string | undefined) => project.connectivity.nets.find((n) => n.id === id)?.name ?? 'this one';
  const [first, second] = about.netIds ?? [];
  const approve = (decision: Approval) => [...(command.approve ?? []), decision];
  return (
    <div className="space-y-4">
      <p>{about.message}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        {about.decision === 'merge' ? (
          [first, second].map((id) => (
            <Button key={id} look="primary" onClick={() => onAnswer({ approve: approve('merge'), keep: id })}>
              Join as {name(id)}
            </Button>
          ))
        ) : about.decision === 'netClass' || about.decision === 'domain' ? (
          (['into', 'from'] as const).map((side) => (
            <Button key={side} look="primary" onClick={() => onAnswer({ resolution: { ...command.resolution, [about.decision!]: side } })}>
              Keep the settings of {name(side === 'into' ? first : second)}
            </Button>
          ))
        ) : about.decision ? (
          <Button look="danger" onClick={() => onAnswer({ approve: approve(about.decision as Approval) })}>
            Connect anyway
          </Button>
        ) : null}
      </div>
    </div>
  );
}
