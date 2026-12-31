import type { ComponentDefinition, Pin, Specification } from '../components/model';
import { newId } from '../core/id';
import { deepFreeze } from '../core/immutable';
import type { ProjectDocument } from '../project/model';

/**
 * The circuit as it was at one moment: what an engine is given, and all it is
 * given. No project name, notes, board, firmware, files or sources.
 */
export interface CircuitSnapshot {
  identity: SnapshotIdentity;
  /** Ids of nets. An engine needs no names. */
  nodes: readonly string[];
  components: readonly SnapshotComponent[];
  models: readonly SnapshotModel[];
}
export interface SnapshotComponent {
  id: string;
  /** For messages, such as "R1 has no value". */
  reference: string;
  modelId: string;
  value: string;
  parameters: Readonly<Record<string, string>>;
  /** False for a part that is left off the board. */
  fitted: boolean;
  /** Net id by pin id. A pin that is not listed is not connected. */
  pins: Readonly<Record<string, string>>;
}
export interface SnapshotModel {
  id: string;
  version: number;
  category: ComponentDefinition['category'];
  pins: readonly Pick<Pin, 'id' | 'type' | 'role'>[];
  /** With the basis of each figure, so an estimate stays an estimate. */
  specifications: readonly Pick<Specification, 'name' | 'value' | 'unit' | 'basis' | 'conditions'>[];
}

/**
 * Which circuit a result belongs to. The saved revision is only a hint: an
 * edit changes the circuit before it is saved, and a save changes the revision
 * and not the circuit. So two other marks decide.
 */
export interface SnapshotIdentity {
  projectId: string;
  /** Names this exact design while the app is open. Any edit to the circuit gives another. Undoing it gives the old one back. */
  generation: string;
  /** SHA-256 of everything in the snapshot, for a result that outlives the app. Null where the browser cannot make one. */
  digest: string | null;
  /** For people. Never used to decide. */
  revision: number;
  hadUnsavedChanges: boolean;
}

/** The parts of a project that a circuit is made from. An edit elsewhere, such as moving a part on the board, changes no result. */
type Circuit = Pick<ProjectDocument, 'id' | 'definitions' | 'components' | 'connectivity'>;

const SESSION = newId('ses');
let made = 0;
/** An open project is frozen, and an edit replaces the slices it touches. So the same three objects are the same circuit. */
const generations = new WeakMap<object, WeakMap<object, WeakMap<object, string>>>();
const inside = <V extends object>(map: WeakMap<object, V>, key: object, make: () => V): V => {
  let found = map.get(key);
  if (!found) map.set(key, (found = make()));
  return found;
};

export function generationOf({ definitions, components, connectivity }: Circuit): string {
  const next = () => `${SESSION}:${++made}`;
  // Something that can still be changed in place has no lasting name.
  if (![definitions, components, connectivity].every((slice) => Object.isFrozen(slice))) return next();
  const last = inside(inside(generations, definitions, () => new WeakMap()), components, () => new WeakMap<object, string>());
  let name = last.get(connectivity);
  if (!name) last.set(connectivity, (name = next()));
  return name;
}

type Body = Pick<CircuitSnapshot, 'nodes' | 'components' | 'models'>;
function bodyOf({ definitions, components, connectivity }: Circuit): Body {
  const pinsOf = new Map<string, Record<string, string>>();
  for (const net of connectivity.nets) {
    for (const { componentId, pinId } of net.pins) {
      const pins = pinsOf.get(componentId) ?? {};
      pins[pinId] = net.id;
      pinsOf.set(componentId, pins);
    }
  }
  const used = new Set(components.map((c) => c.definitionId));
  return {
    nodes: connectivity.nets.map((n) => n.id),
    components: components.map((c) => ({ id: c.id, reference: c.reference, modelId: c.definitionId, value: c.value, parameters: { ...c.parameters }, fitted: !c.doNotPopulate, pins: pinsOf.get(c.id) ?? {} })),
    models: definitions
      .filter((d) => used.has(d.id))
      .map((d) => ({
        id: d.id,
        version: d.version,
        category: d.category,
        pins: d.pins.map(({ id, type, role }) => ({ id, type, ...(role && { role }) })),
        specifications: d.specifications.map(({ name, value, unit, basis, conditions }) => ({ name, value, unit, basis, ...(conditions && { conditions }) })),
      })),
  };
}

/** The same text for the same circuit, whatever order its fields were written in. Lists keep their order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
async function digestOf(body: Body): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
  if (!subtle) return null;
  const hash = await subtle.digest('SHA-256', new TextEncoder().encode(canonical(body)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A copy that nothing done to the project afterwards can reach. */
export async function takeSnapshot(project: ProjectDocument, hadUnsavedChanges: boolean): Promise<CircuitSnapshot> {
  // Both before anything is waited for, so they describe the same moment.
  const generation = generationOf(project);
  const body = structuredClone(bodyOf(project));
  const digest = await digestOf(body);
  return deepFreeze({ identity: { projectId: project.id, generation, digest, revision: project.revision, hadUnsavedChanges }, ...body });
}

/** At once, for something made while the app has been open. False means changed, or not certain. */
export const isSameCircuit = (identity: SnapshotIdentity, project: Circuit | null): boolean =>
  project !== null && identity.projectId === project.id && identity.generation === generationOf(project);

/** Also recognises the circuit after a restart, by comparing all of it. */
export async function describesCircuit(identity: Pick<SnapshotIdentity, 'projectId' | 'digest'> & { generation?: string }, project: Circuit): Promise<boolean> {
  if (identity.projectId !== project.id) return false;
  if (identity.generation && identity.generation === generationOf(project)) return true;
  return identity.digest !== null && identity.digest === (await digestOf(bodyOf(project)));
}
