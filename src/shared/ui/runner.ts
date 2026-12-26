import type { CommandReceipt, EngineeringApi } from '../engineering/api';
import type { EngineeringCommand } from '../engineering/commands';

export type Said = { problem?: string; notices?: string[] } | null;
/** The one way a studio changes anything: a typed command, with its refusal or notes shown to the person. */
export type RunCommand = (command: EngineeringCommand) => CommandReceipt | null;

export const createRunner =
  (api: Pick<EngineeringApi, 'execute'>, say: (message: Said) => void): RunCommand =>
  (command) => {
    const result = api.execute(command);
    if (!result.ok) {
      say({ problem: [result.error.message, ...result.error.details].join(' ') });
      return null;
    }
    say(result.value.notices.length ? { notices: result.value.notices } : null);
    return result.value;
  };
