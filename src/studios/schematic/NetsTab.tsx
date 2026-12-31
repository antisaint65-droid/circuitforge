import type { NetKind } from '@/shared/connectivity/model';
import type { ProjectDocument } from '@/shared/project/model';
import { sheetIndex } from '@/shared/schematic/geometry';
import { notDrawn } from '@/shared/schematic/graph';
import { Button, Section, Select, TextField } from '@/shared/ui/controls';
import { readNumber } from '@/shared/ui/fields';
import type { RunCommand } from '@/shared/ui/runner';

const KINDS: readonly { value: NetKind; label: string }[] = [
  { value: 'unspecified', label: 'Not stated' },
  { value: 'signal', label: 'Signal' },
  { value: 'power', label: 'Power' },
  { value: 'ground', label: 'Ground' },
];

/** The connections themselves, whatever the drawing shows of them. */
export function NetsTab({ project, run, netId, onNet }: { project: ProjectDocument; run: RunCommand; netId: string | null; onNet: (netId: string | null) => void }) {
  const { nets, netClasses, domains } = project.connectivity;
  const net = nets.find((n) => n.id === netId);
  const index = sheetIndex(project);
  const undrawn = new Map(notDrawn(project).nets.map((n) => [n.netId, n.pins]));
  return (
    <div>
      {net && (
        <section aria-label={`Net ${net.name}`} className="mb-6 space-y-3 rounded-md bg-panel p-3">
          <TextField
            label="Net name"
            value={net.name}
            hint={net.autoNamed ? 'The app made this name up.' : undefined}
            validate={(text) => (!text.trim() ? 'A net needs a name.' : nets.some((n) => n.id !== net.id && n.name === text.trim()) ? 'Another net has that name. Draw a wire between them to join them.' : null)}
            onCommit={(name) => run({ type: 'net.update', netId: net.id, name })}
          />
          <Select label="Type" value={net.kind} options={KINDS} onChange={(kind) => run({ type: 'net.update', netId: net.id, kind })} />
          <TextField
            label="Voltage"
            suffix="V"
            inputMode="decimal"
            hint="DC volts. AC has no check yet, so no warning does not mean safe. Leave it empty if it varies or is not known."
            value={net.nominalVoltage === undefined ? '' : String(net.nominalVoltage)}
            validate={(text) => (text.trim() && readNumber(text) === null ? 'Enter a number of volts, or nothing.' : null)}
            onCommit={(text) => run({ type: 'net.update', netId: net.id, nominalVoltage: text.trim() ? readNumber(text) : null })}
          />
          <TextField
            label="Expected current"
            suffix="A"
            inputMode="decimal"
            hint="The most it should carry. Used to check ratings and track widths."
            value={net.maxCurrent === undefined ? '' : String(net.maxCurrent)}
            validate={(text) => (text.trim() && !((readNumber(text) ?? -1) >= 0) ? 'Enter a number of amps, or nothing.' : null)}
            onCommit={(text) => run({ type: 'net.update', netId: net.id, maxCurrent: text.trim() ? readNumber(text) : null })}
          />
          {domains.length > 0 && <Select label="Voltage domain" value={net.domainId ?? ''} options={[{ value: '', label: 'Not stated' }, ...domains.map((d) => ({ value: d.id, label: d.name }))]} onChange={(domainId) => run({ type: 'net.update', netId: net.id, domainId: domainId || null })} />}
          {netClasses.length > 1 && <Select label="Net class" value={net.netClassId} options={netClasses.map((c) => ({ value: c.id, label: c.name }))} onChange={(netClassId) => run({ type: 'net.update', netId: net.id, netClassId })} />}
          <ul className="divide-y divide-line">
            {net.pins.map((p) => {
              const pin = index.definition(p.componentId)?.pins.find((x) => x.id === p.pinId);
              const label = `${index.component(p.componentId)?.reference ?? '?'} pin ${pin?.number ?? '?'}`;
              return (
                <li key={`${p.componentId}/${p.pinId}`} className="flex min-h-12 items-center justify-between gap-3">
                  <span>
                    {label} <span className="text-muted">{pin?.name}</span>
                  </span>
                  <Button look="quiet" label={`Disconnect ${label}`} onClick={() => run({ type: 'pin.disconnect', pin: p })}>
                    Disconnect
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button onClick={() => onNet(null)}>Done</Button>
        </section>
      )}
      <Section title={`${nets.length} net${nets.length === 1 ? '' : 's'}`}>
        {undrawn.size > 0 && <p className="mb-3 text-muted">{undrawn.size === 1 ? 'One net has' : `${undrawn.size} nets have`} connections the drawing does not show yet. They still count as connected.</p>}
        <ul className="divide-y divide-line">
          {nets.map((n) => (
            <li key={n.id}>
              <button type="button" aria-pressed={n.id === netId} onClick={() => onNet(n.id === netId ? null : n.id)} className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left aria-pressed:text-gold">
                <span className="min-w-0 truncate">{n.name}</span>
                <span className="shrink-0 text-sm text-muted">
                  {n.pins.length} pin{n.pins.length === 1 ? '' : 's'}
                  {undrawn.has(n.id) && ' · not all drawn'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
