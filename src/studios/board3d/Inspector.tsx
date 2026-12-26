import { characteristicName, describeRange, type Limit, LIMIT_WORDS, LIMITS } from '@/shared/components/characteristics';
import { formatLength, type LengthUnit } from '@/shared/core/units';
import type { EngineeringApi } from '@/shared/engineering/api';
import type { Component, ComponentDefinition } from '@/shared/engineering/models';
import type { ProjectDocument } from '@/shared/project/model';
import { routeHref } from '@/shared/navigation/routes';
import { Button, Section, TextField } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { useChecks } from '@/shared/ui/useChecks';
import type { Finding } from '@/shared/validation/model';
import type { PlacementEdit } from './edits';
import { LengthField, readNumber, Row, Source } from '@/shared/ui/fields';
import type { ModelState } from './models';
import { describePackage, generatedNote } from '@/shared/pcb/packageShape';

const LOOK = { error: 'text-danger', warning: 'text-warn', info: 'text-note' } as const;

/** Findings that name this part, one of its pads, or its footprint. */
export function findingsFor(findings: readonly Finding[], componentId: string, placementId: string | undefined, definitionId: string): Finding[] {
  return findings.filter((f) => f.subjects.some((s) => (s.kind === 'component' && s.id === componentId) || (s.kind === 'definition' && s.id === definitionId) || (placementId !== undefined && (s.id === placementId || s.id.startsWith(`${placementId}/`)))));
}

export function Inspector(props: {
  api: EngineeringApi;
  project: ProjectDocument;
  componentId: string;
  units: LengthUnit;
  edit: PlacementEdit;
  model: ModelState | undefined;
  netId: string | null;
  onNet: (netId: string | null) => void;
}) {
  const { api, project, componentId, units, edit, model } = props;
  const report = useChecks(project);
  const component = project.components.find((c) => c.id === componentId);
  const definition = project.definitions.find((d) => d.id === component?.definitionId);
  if (!component || !definition) return <p className="text-muted">That part is no longer in the project.</p>;
  const part = api.query.partView(componentId);
  const placement = project.pcb.footprints.find((f) => f.componentId === componentId);
  const found = report && findingsFor(report.findings, componentId, placement?.id, definition.id);
  return (
    <div className="space-y-2">
      <h2 className="text-xl font-semibold">
        {component.reference}
        <span className="ml-2 font-normal text-muted">{component.value || definition.name}</span>
      </h2>
      {placement ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <LengthField label="X" value={placement.position.x} unit={units} onCommit={(x) => edit.update(placement, { position: { ...placement.position, x } })} />
            <LengthField label="Y (down)" value={placement.position.y} unit={units} onCommit={(y) => edit.update(placement, { position: { ...placement.position, y } })} />
            <TextField
              label="Rotation"
              value={String(Number(placement.rotation.toFixed(3)))}
              suffix="°"
              validate={(text) => (readNumber(text) === null ? 'Enter a number of degrees.' : null)}
              onCommit={(text) => edit.update(placement, { rotation: readNumber(text)! })}
            />
            <div>
              <span className="mb-1 block text-sm text-muted">Layer</span>
              <span className="flex min-h-11 items-center">{placement.side === 'front' ? 'Front copper' : 'Back copper'}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => edit.update(placement, { locked: !placement.locked })}>{placement.locked ? 'Unlock' : 'Lock in place'}</Button>
            <Button disabled={placement.locked} onClick={() => edit.remove(placement)}>
              Take off board
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-muted">{component.offBoard ? 'This part is marked as not for the board. The Schematic Studio can change that.' : 'This part is not on the board yet. Place it from Parts.'}</p>
      )}

      <Section title="3D view">
        <ModelNote definition={definition} component={component} project={project} model={model} />
      </Section>

      <Section title="Checks">
        {!found ? (
          <p className="text-muted">Running checks…</p>
        ) : found.length === 0 ? (
          <p>No current check found a problem with this part.</p>
        ) : (
          <ul className="space-y-3">
            {found.map((f, i) => (
              <li key={i} className="flex gap-3">
                <Icon name={f.severity} className={`mt-0.5 size-5 ${LOOK[f.severity]}`} />
                <span>{f.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Pins and nets">
        <ul className="divide-y divide-line">
          {definition.pins.map((pin) => {
            const net = api.query.netOfPin({ componentId, pinId: pin.id });
            const pads = part?.padsOfPin[pin.id] ?? [pin.number];
            return (
              <li key={pin.id} className="flex min-h-11 items-center justify-between gap-3 py-1">
                <span>
                  <span className="text-muted">{pads.join(', ') || 'No pad'}</span> {pin.name}
                </span>
                {net ? (
                  <button type="button" aria-pressed={props.netId === net.id} onClick={() => props.onNet(props.netId === net.id ? null : net.id)} className="min-h-11 rounded px-2 text-right text-gold underline underline-offset-4 aria-pressed:bg-raised">
                    {net.name}
                  </button>
                ) : (
                  <span className="text-muted">Not connected</span>
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      <Section title="Part">
        <dl className="divide-y divide-line">
          <Row label="Part number">{[definition.manufacturer, definition.partNumber].filter(Boolean).join(' ') || 'Not available'}</Row>
          <Row label="Package">{part?.package?.name ?? 'Not available'}</Row>
          <Row label="Body size">
            {part?.package?.body ? (
              <>
                {formatLength(part.package.body.length, units)} × {formatLength(part.package.body.width, units)}
                {part.package.body.height ? ` × ${formatLength(part.package.body.height, units)} high` : ', height not available'}
                <Source of={part.package.body.provenance} />
              </>
            ) : (
              'Not available'
            )}
          </Row>
          <Row label="Footprint">
            {part?.footprint ? (
              <>
                {part.footprint.name}
                <Source of={part.footprint.provenance} />
              </>
            ) : (
              'Not available'
            )}
          </Row>
        </dl>
        <a href={routeHref({ page: 'studio', studio: 'library', projectId: project.id, item: `part-${definition.id}` })} className="inline-flex min-h-11 items-center text-gold underline underline-offset-4">
          Open in Library
        </a>
      </Section>

      {/* Never merged: a working range and a damage limit are different promises. */}
      {(['recommended', 'absolute_maximum'] as const).map((limit) => (
        <Ratings key={limit} limit={limit} definition={definition} packageId={part?.package?.id} always />
      ))}
      {LIMITS.filter((l) => l !== 'recommended' && l !== 'absolute_maximum').map((limit) => (
        <Ratings key={limit} limit={limit} definition={definition} packageId={part?.package?.id} />
      ))}
    </div>
  );
}

function Ratings({ limit, definition, packageId, always }: { limit: Limit; definition: ComponentDefinition; packageId: string | undefined; always?: boolean }) {
  const rows = (definition.characteristics ?? []).filter((c) => c.limit === limit && (c.packageId === undefined || c.packageId === packageId));
  if (!rows.length && !always) return null;
  return (
    <Section title={LIMIT_WORDS[limit].label}>
      <p className="mb-2 text-sm text-muted">{LIMIT_WORDS[limit].meaning}</p>
      {rows.length ? (
        <dl className="divide-y divide-line">
          {rows.map((c, i) => (
            <Row key={i} label={characteristicName(c)}>
              {describeRange(c)}
              {c.conditions && <span className="block text-sm text-muted">{c.conditions}</span>}
              <Source of={c.provenance} />
            </Row>
          ))}
        </dl>
      ) : (
        <p>Not available</p>
      )}
    </Section>
  );
}

function ModelNote({ project, component, definition, model }: { project: ProjectDocument; component: Component; definition: ComponentDefinition; model: ModelState | undefined }) {
  const chosen = component.packageId === undefined ? definition.packages?.[0] : definition.packages?.find((p) => p.id === component.packageId);
  const footprint = project.shapes.footprints.find((f) => f.id === (definition.packages?.length ? chosen?.footprintRef : definition.footprintRef));
  const attached = chosen?.models?.find((m) => m.format !== 'step') ?? chosen?.models?.[0];
  if (!footprint) return <p>Nothing is drawn, because this part has no footprint.</p>;
  if (component.doNotPopulate) return <p>Marked do not fit, so only its pads are drawn.</p>;
  const generated = generatedNote(describePackage(definition, chosen, footprint));
  if (attached && model?.kind === 'shown') {
    return (
      <div data-testid="model-source">
        <p>Library 3D model: {attached.name}</p>
        <p className="text-sm text-muted">{attached.accuracy === 'exact' ? 'Stated to be exact.' : attached.accuracy === 'approximate' ? 'Stated to be approximate.' : 'Nobody has said how accurate it is.'}</p>
        <Source of={attached.provenance} />
      </div>
    );
  }
  return (
    <div data-testid="model-source">
      <p>{generated}</p>
      {attached && model?.kind === 'loading' && <p className="text-sm text-muted">Opening the library model…</p>}
      {attached && model?.kind === 'not_shown' && <p className="text-sm text-warn">The library model is not shown. {model.reason}</p>}
    </div>
  );
}
