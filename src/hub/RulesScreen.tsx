import { useMemo, useState } from 'react';
import { formatLength, type LengthUnit, mm } from '@/shared/core/units';
import type { ElectricalDomain } from '@/shared/connectivity/model';
import { routeHref } from '@/shared/navigation/routes';
import { limitFor } from '@/shared/pcb/designRules';
import { FAB_PROFILES, type FabProfile, isAsPublished, LIMIT_KINDS, LIMIT_WORDS, type LimitKind, type Limits } from '@/shared/pcb/profiles';
import type { ProjectDocument } from '@/shared/project/model';
import { useServices, useSettings } from '@/shared/services/context';
import { Button, PlainInput, Section, Select, TextField } from '@/shared/ui/controls';
import { LengthField, Problem, readNumber, Toggle } from '@/shared/ui/fields';
import { createRunner, type RunCommand, type Said } from '@/shared/ui/runner';
import type { SeverityChoice } from '@/shared/validation/guardrails';
import { isLocked, type ProjectRule } from '@/shared/validation/model';
import { CORE_RULES } from '@/shared/validation/rules';

/** What the checks hold this project to. It is saved in the project, and has nothing to do with learning settings. */
export function RulesScreen({ project }: { project: ProjectDocument }) {
  const { engineering } = useServices();
  const appUnits = useSettings((s) => s.settings.units);
  const units: LengthUnit = project.settings.units ?? appUnits;
  const [said, setSaid] = useState<Said>(null);
  const run = useMemo(() => createRunner(engineering.api, setSaid), [engineering]);
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-3xl font-semibold">Rules and limits</h1>
      <p className="mt-2 text-muted">
        These belong to {project.name} and travel with it. Findings are on the{' '}
        <a href={routeHref({ page: 'project', projectId: project.id })} className="text-gold underline underline-offset-4">
          project page
        </a>{' '}
        and in each studio. Learning settings never change them.
      </p>
      <div role="status" className="mt-2 text-warn empty:hidden">
        {said?.notices?.join(' ')}
      </div>
      <Problem>{said?.problem}</Problem>
      <Profile project={project} run={run} units={units} />
      <InForce project={project} units={units} />
      <OwnRules project={project} run={run} units={units} />
      <Domains project={project} run={run} />
      <Severities project={project} run={run} />
    </div>
  );
}

function Profile({ project, run, units }: { project: ProjectDocument; run: RunCommand; units: LengthUnit }) {
  const { profile } = project.guardrails;
  const [custom, setCustom] = useState(false);
  const chosen = custom ? 'custom' : (profile?.id ?? 'none');
  const pick = (id: FabProfile['id'] | 'none') => {
    // A profile of one's own is empty until a figure is entered, so there is nothing to save yet.
    setCustom(id === 'custom' && profile?.id !== 'custom');
    if (id !== 'custom') run({ type: 'guardrails.profile', profile: id === 'none' ? null : id });
  };
  const own: Pick<FabProfile, 'name' | 'limits'> = profile?.id === 'custom' ? profile : { name: 'My factory', limits: {} };
  const save = (change: Partial<typeof own>) => {
    const next = { name: change.name ?? own.name, limits: { ...own.limits, ...change.limits } };
    const limits = Object.fromEntries(Object.entries(next.limits).filter(([, v]) => v !== undefined)) as Limits;
    if (run({ type: 'guardrails.profile', profile: { name: next.name, limits } })) setCustom(false);
  };
  return (
    <Section title="Manufacturing profile">
      <Select
        label="Profile"
        value={chosen}
        options={[{ value: 'none', label: 'None' }, ...FAB_PROFILES.map((p) => ({ value: p.id, label: p.name })), { value: 'custom', label: 'My own figures' }]}
        onChange={pick}
      />
      {chosen === 'none' && <p className="mt-2 text-muted">Without one, only the board’s own limits apply. Copper rings and hole spacing are then checked for clear faults only.</p>}
      {profile?.source && chosen !== 'custom' && (
        <div data-testid="profile-source" className="mt-2 text-sm text-muted">
          <p>
            Read from OSH Park’s own pages on {new Date(profile.source.readAt).toLocaleDateString(undefined, { timeZone: 'UTC', dateStyle: 'long' })}. They can change, so check before you order.{' '}
            {profile.source.urls.filter((u) => u.startsWith('https://')).map((u, i) => (
              <a key={u} href={u} target="_blank" rel="noreferrer noopener" className="mr-3 underline underline-offset-4">
                Page {i + 1}
              </a>
            ))}
          </p>
          {!isAsPublished(profile) && <p className="mt-1 text-warn">The figures in this project differ from the ones this app read. Choose the profile again to replace them.</p>}
        </div>
      )}
      {chosen === 'custom' && (
        <div className="mt-3 grid gap-4 rounded-md bg-panel p-3 sm:grid-cols-2">
          <TextField label="Profile name" value={own.name} validate={(t) => (t.trim() ? null : 'A profile needs a name.')} onCommit={(name) => (profile?.id === 'custom' ? save({ name }) : undefined)} />
          {LIMIT_KINDS.map((kind) => (
            <OptionalLength key={kind} label={LIMIT_WORDS[kind].label} hint={LIMIT_WORDS[kind].meaning} value={own.limits[kind]} unit={units} onCommit={(v) => save({ limits: { [kind]: v } })} />
          ))}
        </div>
      )}
    </Section>
  );
}

function OptionalLength({ label, hint, value, unit, onCommit }: { label: string; hint: string; value: number | undefined; unit: LengthUnit; onCommit: (nm: number | undefined) => void }) {
  const scale = unit === 'mm' ? 1e6 : 25_400;
  return (
    <TextField
      label={label}
      hint={hint}
      suffix={unit}
      inputMode="decimal"
      value={value === undefined ? '' : String(Number((value / scale).toFixed(4)))}
      validate={(text) => (text.trim() && !((readNumber(text) ?? 0) > 0) ? `Enter a number above zero in ${unit}, or nothing.` : null)}
      onCommit={(text) => onCommit(text.trim() ? Math.round(readNumber(text)! * scale) : undefined)}
    />
  );
}

/** What an ordinary net is held to, and who asks for it. */
function InForce({ project, units }: { project: ProjectDocument; units: LengthUnit }) {
  const netClass = project.connectivity.netClasses[0];
  return (
    <Section title="Limits in force">
      <p className="text-muted">The strictest one applies. These are for net class {netClass?.name ?? 'none'}; rules for one net or layer can ask for more.</p>
      <table className="mt-2 w-full text-left">
        <thead className="text-sm text-muted">
          <tr>
            <th className="py-1 font-normal">Limit</th>
            <th className="py-1 font-normal">At least</th>
            <th className="py-1 font-normal">Set by</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {LIMIT_KINDS.map((kind) => {
            const limit = limitFor(project, kind, { netId: null, netClass, layerIds: [] });
            return (
              <tr key={kind}>
                <th scope="row" className="py-2 pr-2 font-normal">
                  {LIMIT_WORDS[kind].label}
                </th>
                <td className="py-2 pr-2">{limit ? formatLength(limit.minimum, units) : 'Not set'}</td>
                <td className="py-2 text-sm text-muted">{limit ? (limit.setBy ?? 'Board or net class') : 'Nobody'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}

function OwnRules({ project, run, units }: { project: ProjectDocument; run: RunCommand; units: LengthUnit }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<LimitKind>('track_width');
  const [minimum, setMinimum] = useState(mm(0.25));
  const [target, setTarget] = useState('board');
  const { nets, netClasses } = project.connectivity;
  // Rings, holes and spacing between holes are not tied to one layer or class in a way that would mean anything.
  const targets = [
    { value: 'board', label: 'Whole board' },
    ...netClasses.map((c) => ({ value: `net_class/${c.id}`, label: `Net class ${c.name}` })),
    ...nets.map((n) => ({ value: `net/${n.id}`, label: `Net ${n.name}` })),
    ...project.pcb.layers.filter((l) => l.kind === 'copper').map((l) => ({ value: `layer/${l.id}`, label: l.name })),
  ];
  const whole = kind === 'hole_spacing';
  const known = new Map(targets.map((t) => [t.value, t.label]));
  const add = () => {
    const [scope, ...id] = (whole ? 'board' : target).split('/');
    const made = run({ type: 'design_rule.create', name: name.trim() || LIMIT_WORDS[kind].label, kind, minimum, scope: scope as 'board', ...(id.length && { targetId: id.join('/') }) });
    if (made) setName('');
  };
  return (
    <Section title="Your own rules">
      <p className="text-muted">A rule can ask for more than the other limits, never for less.</p>
      <ul className="mt-2 divide-y divide-line">
        {project.designRules.map((rule) => (
          <li key={rule.id} className="space-y-2 py-3">
            <p>
              <span className="font-semibold">{rule.name}</span>{' '}
              <span className="text-muted">
                {LIMIT_WORDS[rule.kind].label}, {known.get(rule.scope === 'board' ? 'board' : `${rule.scope}/${rule.targetId}`)?.toLowerCase() ?? 'something that is gone'}
              </span>
            </p>
            <LengthField label={`Least for ${rule.name}`} value={rule.minimum} unit={units} min={1} onCommit={(v) => run({ type: 'design_rule.update', ruleId: rule.id, minimum: v })} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Toggle label="In use" checked={rule.enabled} onChange={(enabled) => run({ type: 'design_rule.update', ruleId: rule.id, enabled })} />
              <Button look="quiet" label={`Delete ${rule.name}`} onClick={() => run({ type: 'design_rule.remove', ruleId: rule.id })}>
                Delete
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 space-y-3 rounded-md bg-panel p-3">
        <PlainInput label="Rule name" value={name} placeholder={LIMIT_WORDS[kind].label} onChange={setName} />
        <Select label="Limit" value={kind} options={LIMIT_KINDS.map((k) => ({ value: k, label: LIMIT_WORDS[k].label }))} onChange={setKind} />
        <p className="text-sm text-muted">{LIMIT_WORDS[kind].meaning}</p>
        {!whole && <Select label="Applies to" value={target} options={targets} onChange={setTarget} />}
        <LengthField label="At least" value={minimum} unit={units} min={1} onCommit={setMinimum} />
        <Button onClick={add}>Add rule</Button>
      </div>
    </Section>
  );
}

const optionalVolts = (text: string) => (text.trim() && readNumber(text) === null ? 'Enter a number of volts, or nothing.' : null);

function Domains({ project, run }: { project: ProjectDocument; run: RunCommand }) {
  const { domains, nets } = project.connectivity;
  const [name, setName] = useState('');
  return (
    <Section title="Voltage domains">
      <p className="text-muted">Group nets that share a supply. Put a net in one from the Nets tab in the Schematic Studio.</p>
      <ul className="mt-2 divide-y divide-line">
        {domains.map((d) => (
          <Domain key={d.id} domain={d} nets={nets.filter((n) => n.domainId === d.id).map((n) => n.name)} run={run} />
        ))}
      </ul>
      <div className="mt-3 space-y-3 rounded-md bg-panel p-3">
        <PlainInput label="Domain name" value={name} placeholder="3.3 V logic" onChange={setName} />
        <Button
          disabled={!name.trim()}
          onClick={() => {
            if (run({ type: 'domain.create', name, isolated: false })) setName('');
          }}
        >
          Add domain
        </Button>
      </div>
    </Section>
  );
}

function Domain({ domain, nets, run }: { domain: ElectricalDomain; nets: string[]; run: RunCommand }) {
  const { voltageRange: range } = domain;
  const [low, setLow] = useState<number | null>(range?.min ?? null);
  const change = (min: number | null, max: number | null) => {
    setLow(min);
    // Both ends are needed before there is anything to check against.
    if (min !== null && max !== null) run({ type: 'domain.update', domainId: domain.id, voltageRange: { min, max } });
    else if (range) run({ type: 'domain.update', domainId: domain.id, voltageRange: null });
  };
  return (
    <li className="space-y-3 py-3">
      <TextField label="Name" value={domain.name} validate={(t) => (t.trim() ? null : 'A domain needs a name.')} onCommit={(name) => run({ type: 'domain.update', domainId: domain.id, name })} />
      <TextField label="Supply voltage" hint="DC volts. AC is not checked." suffix="V" inputMode="decimal" value={domain.nominalVoltage === undefined ? '' : String(domain.nominalVoltage)} validate={optionalVolts} onCommit={(t) => run({ type: 'domain.update', domainId: domain.id, nominalVoltage: t.trim() ? readNumber(t) : null })} />
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Lowest allowed" suffix="V" inputMode="decimal" value={low === null ? '' : String(low)} validate={optionalVolts} onCommit={(t) => change(t.trim() ? readNumber(t) : null, range?.max ?? null)} />
        <TextField label="Highest allowed" suffix="V" inputMode="decimal" hint={low === null ? 'Enter the lowest first.' : undefined} value={range ? String(range.max) : ''} validate={(t) => optionalVolts(t) ?? (t.trim() && low === null ? 'Enter the lowest first.' : null)} onCommit={(t) => change(low, t.trim() ? readNumber(t) : null)} />
      </div>
      <Toggle label="Isolated from the others" checked={domain.isolated} onChange={(isolated) => run({ type: 'domain.update', domainId: domain.id, isolated })} />
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 text-sm text-muted">{nets.length ? `Nets: ${nets.slice(0, 8).join(', ')}${nets.length > 8 ? ` and ${nets.length - 8} more` : ''}` : 'No nets in it yet'}</span>
        <Button look="quiet" label={`Delete ${domain.name}`} onClick={() => run({ type: 'domain.remove', domainId: domain.id })}>
          Delete
        </Button>
      </div>
    </li>
  );
}

const GROUPS = [
  { domain: 'erc', title: 'Electrical (ERC)' },
  { domain: 'drc', title: 'Board (DRC)' },
  { domain: 'safety', title: 'Safety' },
  { domain: 'integrity', title: 'Project data' },
] as const;
const WORDS: Record<SeverityChoice, string> = { error: 'Error', warning: 'Warning', info: 'Note', muted: 'Muted' };

function Severities({ project, run }: { project: ProjectDocument; run: RunCommand }) {
  const chosen = new Map(project.guardrails.severities.map((s) => [s.ruleId, s.severity]));
  return (
    <Section title="How each check is reported">
      <p className="text-muted">Muted checks still run, and every list of findings says how many they hide. Checks that guard against damage or harm are always on.</p>
      {GROUPS.map(({ domain, title }) => {
        const rules = CORE_RULES.filter((r) => r.domain === domain);
        const changed = rules.filter((r) => !isLocked(r) && chosen.has(r.id)).length;
        return (
          <details key={domain} className="mt-3 rounded-md bg-panel px-3">
            <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">
              {title} <span className="font-normal text-muted">{changed ? `${changed} changed` : rules.length}</span>
            </summary>
            <ul className="divide-y divide-line pb-2">
              {rules.map((rule) => (
                <li key={rule.id} className="py-2">
                  <RuleRow rule={rule} chosen={isLocked(rule) ? undefined : chosen.get(rule.id)} run={run} />
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </Section>
  );
}

function RuleRow({ rule, chosen, run }: { rule: ProjectRule; chosen: SeverityChoice | undefined; run: RunCommand }) {
  if (isLocked(rule)) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-4">
        <span>{rule.title}</span>
        <span className="shrink-0 text-sm text-muted">{WORDS[rule.severity]}, always on</span>
      </div>
    );
  }
  return (
    <Select
      label={rule.title}
      value={chosen ?? rule.severity}
      options={(Object.keys(WORDS) as SeverityChoice[]).map((value) => ({ value, label: value === rule.severity ? `${WORDS[value]} (usual)` : WORDS[value] }))}
      onChange={(severity) => run({ type: 'guardrails.severity', ruleId: rule.id, severity })}
    />
  );
}
