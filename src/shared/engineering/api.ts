import { findPin, findUnconnectedPins, type UnconnectedPin } from '../connectivity/connection';
import type { PinRef } from '../connectivity/model';
import { buildNetlist, findNetOfPin, type NetlistEntry } from '../connectivity/operations';
import { firmwarePins, footprintRefOf, packageOf, padNumbersOf } from '../components/packages';
import { newId } from '../core/id';
import { err, ok, type Result } from '../core/result';
import type { ComponentLibrary, LibraryReader } from '../library/library';
import type { DesignSlice } from '../project/model';
import type { ProjectRepository } from '../project/repository';
import type { ProjectStore } from '../project/store';
import type { EditableKey, ProjectStamp, TransactionFailure } from '../project/transaction';
import { NO_PROJECT } from '../project/transaction';
import type { RecordRepository } from '../records/repository';
import { toDiagnostics } from '../validation/diagnostic';
import type { ValidationService } from '../validation/service';
import { COMMANDS, type CommandDiagnostic, type CommandPayloads, type CommandReport, type CommandType, type EngineeringCommand } from './commands';
import { createEventStream, type EventStream } from './events';
import type { Component, ComponentDefinition, Footprint, GuardrailDiagnostic, Net, PartModel, PartPackage, PartSymbol, Pin, Project, ProjectRevision } from './models';

/**
 * The engineering API: how a studio reads and changes the open project.
 *
 * - Ask with `query`. Answers come from the live project and are read only.
 * - Change with `execute`. A command applies whole or not at all.
 * - Listen with `events`.
 *
 * Studios never see the store, the database or each other. See docs/ENGINEERING_API.md.
 */
export interface EngineeringApi {
  readonly query: EngineeringQueries;
  readonly events: EventStream;
  /** Simulation results and firmware images. */
  readonly records: RecordRepository;
  /** Search the component library and fetch parts from it. `library.bundle` gives what `component.add` takes. */
  readonly library: LibraryReader;
  /** Editing the library itself. Null for every studio but the Component Library. */
  readonly libraryEditor: ComponentLibrary | null;
  execute(command: EngineeringCommand, options?: ExecuteOptions): Result<CommandReceipt, CommandFailure>;
  /** Runs several commands as one change with one undo step. Later ones see earlier ones. If any fails, none apply. */
  executeAll(label: string, commands: readonly EngineeringCommand[], options?: ExecuteOptions): Result<BatchReceipt, CommandFailure>;
  undo(): boolean;
  redo(): boolean;
  /** Marks the current state. Pass it as `basedOn` to refuse a change if the project has moved on since. */
  stamp(): ProjectStamp | null;
}

export interface ExecuteOptions {
  basedOn?: ProjectStamp;
}

export interface CommandReceipt extends CommandReport {
  /** Empty when the command had nothing to do. */
  changed: EditableKey[];
}
export interface BatchReceipt {
  changed: EditableKey[];
  /** One per command, in order. */
  reports: CommandReport[];
}
export interface CommandFailure extends TransactionFailure {
  /** Which command failed, counting from 0. */
  index: number;
  diagnostics: CommandDiagnostic[];
}

/** Every answer describes the moment of asking. With no project open, answers are null or empty. */
export interface EngineeringQueries {
  project(): Project | null;
  component(id: string): Component | null;
  componentByReference(reference: string): Component | null;
  definitionOf(componentId: string): ComponentDefinition | null;
  /** One placed part from every side: its definition, symbols, chosen package, footprint, 3D models and pins firmware can use. */
  partView(componentId: string): PartView | null;
  pin(ref: PinRef): Pin | null;
  net(id: string): Net | null;
  netByName(name: string): Net | null;
  netOfPin(ref: PinRef): Net | null;
  /** Other pins electrically joined to this one. Position is never considered. */
  connectedPins(ref: PinRef): PinRef[];
  unconnectedPins(): UnconnectedPin[];
  netlist(): NetlistEntry[];
  /** Runs every check. The answer is about the project as it was when asked. */
  diagnostics(): Promise<GuardrailDiagnostic[]>;
  /** What each save changed, newest first. */
  revisions(): Promise<ProjectRevision[]>;
}

export interface PartView {
  component: Component;
  definition: ComponentDefinition;
  symbols: PartSymbol[];
  /** Null for parts saved before packages existed. */
  package: PartPackage | null;
  footprint: Footprint | null;
  /** The pads each pin reaches in this package, by pin id. */
  padsOfPin: Record<string, readonly string[]>;
  models: readonly PartModel[];
  firmwarePins: ReturnType<typeof firmwarePins>;
}

export interface EngineeringCore {
  /** For the app itself, which may run any command. */
  readonly api: EngineeringApi;
  /** Limited to commands whose `authority` slice the studio may write, and any it names one by one. */
  forStudio(studio: { id: string; writes: readonly DesignSlice[]; commands?: readonly CommandType[]; editsLibrary?: boolean }): EngineeringApi;
}

export interface EngineeringDependencies {
  projects: ProjectStore;
  repository: Pick<ProjectRepository, 'listRevisions'>;
  records: RecordRepository;
  validation: ValidationService;
  library: ComponentLibrary;
  now?: () => number;
}

/** Names the first few changes in a batch, so the log stays readable. */
function describeAll(reports: readonly CommandReport[]): string | undefined {
  const details = reports.flatMap((r) => r.detail ?? []);
  const shown = details.slice(0, 3).join('; ');
  return details.length > 3 ? `${shown}; and ${details.length - 3} more` : shown || undefined;
}

export function createEngineeringCore({ projects, repository, records, validation, library, now = Date.now }: EngineeringDependencies): EngineeringCore {
  const events = createEventStream(projects);
  const current = () => projects.getState().current;

  const query: EngineeringQueries = {
    project: current,
    component: (id) => current()?.components.find((c) => c.id === id) ?? null,
    componentByReference: (reference) => current()?.components.find((c) => c.reference === reference) ?? null,
    definitionOf(componentId) {
      const component = query.component(componentId);
      return current()?.definitions.find((d) => d.id === component?.definitionId) ?? null;
    },
    partView(componentId) {
      const project = current();
      const component = query.component(componentId);
      const definition = query.definitionOf(componentId);
      if (!project || !component || !definition) return null;
      const chosen = packageOf(definition, component.packageId);
      const names = new Set([definition.symbolRef, ...(definition.symbols ?? []).map((s) => s.ref)]);
      return {
        component,
        definition,
        symbols: project.shapes.symbols.filter((s) => names.has(s.id)),
        package: chosen ?? null,
        footprint: project.shapes.footprints.find((f) => f.id === footprintRefOf(definition, component)) ?? null,
        padsOfPin: Object.fromEntries(definition.pins.map((p) => [p.id, padNumbersOf(p, chosen)])),
        models: chosen?.models ?? [],
        firmwarePins: firmwarePins(definition),
      };
    },
    pin(ref) {
      const project = current();
      return (project && findPin(project, ref)?.pin) ?? null;
    },
    net: (id) => current()?.connectivity.nets.find((n) => n.id === id) ?? null,
    netByName: (name) => current()?.connectivity.nets.find((n) => n.name === name) ?? null,
    netOfPin(ref) {
      const project = current();
      return (project && findNetOfPin(project.connectivity, ref)) ?? null;
    },
    connectedPins: (ref) =>
      (query.netOfPin(ref)?.pins ?? []).filter((p) => p.componentId !== ref.componentId || p.pinId !== ref.pinId),
    unconnectedPins() {
      const project = current();
      return project ? findUnconnectedPins(project) : [];
    },
    netlist() {
      const project = current();
      return project ? buildNetlist(project.connectivity, project.components, project.definitions) : [];
    },
    async diagnostics() {
      const project = current();
      return project ? toDiagnostics(project, await validation.run(project), now()) : [];
    },
    async revisions() {
      const project = current();
      return project ? repository.listRevisions(project.id) : [];
    },
  };

  // Only the asking half, so a studio cannot reach the rest through it.
  const reader: LibraryReader = { start: library.start, search: library.search, bundle: library.bundle, versions: library.versions, model: library.model };

  const createApi = (source: string, writes: readonly DesignSlice[] | null, libraryEditor: ComponentLibrary | null, named: readonly CommandType[] = []): EngineeringApi => {
    const executeAll = (label: string, commands: readonly EngineeringCommand[], options: ExecuteOptions = {}): Result<BatchReceipt, CommandFailure> => {
      const reports: CommandReport[] = [];
      const fail = (failure: TransactionFailure): Result<BatchReceipt, CommandFailure> => {
        const index = Math.max(0, reports.length - 1);
        return err({ ...failure, index, diagnostics: reports[index]?.diagnostics ?? [] });
      };
      if (!current()) return fail(NO_PROJECT);
      for (const [index, command] of commands.entries()) {
        const handler = Object.hasOwn(COMMANDS, command.type) ? COMMANDS[command.type] : undefined;
        const refused = !handler
          ? `There is no command "${command.type}".`
          : writes && !writes.includes(handler.authority) && !named.includes(command.type)
            ? `Studio "${source}" may not run "${command.type}". It has not declared write access to "${handler.authority}".`
            : null;
        if (refused) return err({ code: 'not_permitted', message: refused, details: [], index, diagnostics: [] });
      }
      const outcome = projects.getState().transact({
        label,
        source,
        detail: () => describeAll(reports),
        ...(options.basedOn && { basedOn: options.basedOn }),
        run(tx) {
          for (const { type, ...payload } of commands) {
            const report: CommandReport = { detail: null, createdId: null, notices: [], diagnostics: [] };
            reports.push(report);
            // The union ties each type to its payload, but TypeScript cannot follow that through a lookup.
            const run = COMMANDS[type].run as (tx: unknown, payload: CommandPayloads[CommandType], report: CommandReport, context: object) => void;
            // A copy, so the caller's objects are neither shared with the project nor frozen.
            run(tx, structuredClone(payload) as CommandPayloads[CommandType], report, { now, newId });
          }
        },
      });
      return outcome.ok ? ok({ changed: outcome.value.changed, reports }) : fail(outcome.error);
    };
    return {
      query,
      events,
      records,
      library: reader,
      libraryEditor,
      executeAll,
      execute(command, options) {
        const label = Object.hasOwn(COMMANDS, command.type) ? COMMANDS[command.type].label : command.type;
        const done = executeAll(label, [command], options);
        return done.ok ? ok({ ...done.value.reports[0]!, changed: done.value.changed }) : done;
      },
      undo: () => projects.getState().undo(),
      redo: () => projects.getState().redo(),
      stamp: () => projects.getState().stamp(),
    };
  };

  return { api: createApi('app', null, library), forStudio: ({ id, writes, commands, editsLibrary }) => createApi(id, writes, editsLibrary ? library : null, commands) };
}
