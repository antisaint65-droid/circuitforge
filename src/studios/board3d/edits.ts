import type { EngineeringApi } from '@/shared/engineering/api';
import type { CommandReceipt } from '@/shared/engineering/api';
import type { EngineeringCommand } from '@/shared/engineering/commands';
import type { Placement } from '@/shared/pcb/model';

/** The one way this studio changes anything: a typed command, with its refusal or notes shown to the person. */
export type RunCommand = (command: EngineeringCommand) => CommandReceipt | null;

export const createRunner =
  (api: Pick<EngineeringApi, 'execute'>, say: (message: { problem?: string; notices?: string[] } | null) => void): RunCommand =>
  (command) => {
    const result = api.execute(command);
    if (!result.ok) {
      say({ problem: [result.error.message, ...result.error.details].join(' ') });
      return null;
    }
    say(result.value.notices.length ? { notices: result.value.notices } : null);
    return result.value;
  };

export interface PlacementEdit {
  update(placement: Placement, change: Partial<Pick<Placement, 'position' | 'rotation' | 'side' | 'locked'>>): boolean;
  remove(placement: Placement): void;
}
export const createPlacementEdit = (run: RunCommand, onRemoved: () => void): PlacementEdit => ({
  update: (placement, change) => run({ type: 'placement.update', placementId: placement.id, ...change }) !== null,
  remove(placement) {
    if (run({ type: 'placement.remove', placementId: placement.id })) onRemoved();
  },
});
