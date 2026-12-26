import { findPin, findUnconnectedPins, type UnconnectedPin } from '../connectivity/connection';
import type { PinRef } from '../connectivity/model';
import { buildNetlist, findNetOfPin, type NetlistEntry } from '../connectivity/operations';
import { newId } from '../core/id';
import { err, ok, type Result } from '../core/result';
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
import type { Component, ComponentDefinition, GuardrailDiagnostic, Net, Pin, Project, ProjectRevision } from './models';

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

export interface EngineeringCore {
  /** For the app itself, which may run any command. */
  readonly api: EngineeringApi;
  /** Limited to commands whose `authority` slice the studio may write. */
  forStudio(studio: { id: string; writes: readonly DesignSlice[] }): EngineeringApi;
}

export interface EngineeringDependencies {
  projects: ProjectStore;
  repository: Pick<ProjectRepository, 'listRevisions'>;
  records: RecordRepository;
  validation: ValidationService;
  now?: () => number;
}

/** Names the first few changes in a batch, so the log stays readable. */
function describeAll(reports: readonly CommandReport[]): string | undefined {
  const details = reports.flatMap((r) => r.detail ?? []);
  const shown = details.slice(0, 3).join('; ');
  return details.length > 3 ? `${shown}; and ${details.length - 3} more` : shown || undefined;
}

export function createEngineeringCore({ projects, repository, records, validation, now = Date.now }: EngineeringDependencies): EngineeringCore {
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

  const createApi = (source: string, writes: readonly DesignSlice[] | null): EngineeringApi => {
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
          : writes && !writes.includes(handler.authority)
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

  return { api: createApi('app', null), forStudio: ({ id, writes }) => createApi(id, writes) };
}
