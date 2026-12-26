import type { Placement } from '@/shared/pcb/model';
import type { RunCommand } from '@/shared/ui/runner';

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
