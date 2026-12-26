import { applyDefinitionUpdate, type PinMap } from '../components/ownership';
import type { ComponentDefinition } from '../components/model';
import type { MergeDiagnostic, MergeResolution } from '../connectivity/netMerge';
import { mergeNets } from '../connectivity/operations';
import type { DesignSlice } from './model';
import type { Transaction, TransactionRequest } from './transaction';

/**
 * Changes that must touch several slices to be correct. A studio that may
 * write `authority` may run the command, even though the command also repairs
 * references in slices that studio cannot otherwise write.
 */
export interface ProjectCommand extends Pick<TransactionRequest, 'label' | 'run'> {
  authority: DesignSlice;
}

/** Merges two nets and moves every wire, label, track, via, zone and probe to the surviving one. */
export function mergeProjectNets(
  into: string,
  from: string,
  resolution: MergeResolution = {},
  onDiagnostics?: (diagnostics: MergeDiagnostic[]) => void,
): ProjectCommand {
  return {
    label: 'Merge nets',
    authority: 'connectivity',
    run(tx) {
      const merged = mergeNets(tx.project.connectivity, into, from, resolution);
      onDiagnostics?.(merged.diagnostics);
      if (!merged.ok) return tx.abort(merged.error, merged.diagnostics.map((d) => d.message));
      if (into === from) return;
      const pointless = tx.project.faults.find((f) => f.netIds.includes(into) && f.netIds.includes(from));
      if (pointless) return tx.abort(`The test fault "${pointless.name}" joins these two nets. Delete it first.`);
      tx.update('connectivity', () => merged.value);
      moveNetReferences(tx, into, from);
    },
  };
}

function moveNetReferences(tx: Transaction, into: string, from: string): void {
  const move = <T extends { netId: string }>(items: T[]): T[] =>
    items.map((item) => (item.netId === from ? { ...item, netId: into } : item));
  tx.update('schematic', (s) => ({
    ...s,
    sheets: s.sheets.map((sheet) => ({
      ...sheet,
      wires: move(sheet.wires),
      labels: move(sheet.labels),
      ...(sheet.junctions && { junctions: move(sheet.junctions) }),
      ...(sheet.powers && { powers: move(sheet.powers) }),
    })),
  }));
  tx.update('pcb', (p) => ({ ...p, tracks: move(p.tracks), vias: move(p.vias), zones: move(p.zones) }));
  tx.update('simulation', (s) => ({ ...s, setups: s.setups.map((setup) => ({ ...setup, probes: move(setup.probes) })) }));
  const rename = (id: string) => (id === from ? into : id);
  tx.update('faults', (faults) => faults.map((f) => (f.netIds.includes(from) ? { ...f, netIds: f.netIds.map(rename) } : f)));
  tx.update('designRules', (rules) =>
    rules.map((r) => (r.scope === 'net' && r.targetId === from ? { ...r, targetId: into } : r)),
  );
}

/** Moves this project to another published version of a part it uses. Only ever run on request. */
export function updateProjectDefinition(published: ComponentDefinition, pinMap: PinMap = {}): ProjectCommand {
  return {
    label: `Update ${published.name}`,
    authority: 'definitions',
    run(tx) {
      const updated = applyDefinitionUpdate(tx.project, published, pinMap);
      if (!updated.ok) return tx.abort(updated.error);
      const { definitions, connectivity, movePin } = updated.value;
      tx.update('definitions', () => definitions);
      tx.update('connectivity', () => connectivity);
      tx.update('firmware', (f) => ({ ...f, pinMappings: f.pinMappings.map((m) => ({ ...m, pin: movePin(m.pin) })) }));
      tx.update('faults', (faults) => faults.map((f) => (f.pin ? { ...f, pin: movePin(f.pin) } : f)));
    },
  };
}
