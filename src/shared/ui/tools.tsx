import type { ReactNode } from 'react';
import type { EngineeringApi } from '../engineering/api';
import { useProjects } from '../services/context';
import { Icon } from './Icon';

/** A button on or beside a studio's picture. */
export function ToolButton({ children, onClick, pressed, label, disabled }: { children: ReactNode; onClick: () => void; pressed?: boolean; label?: string; disabled?: boolean }) {
  return (
    <button type="button" aria-pressed={pressed} aria-label={label} disabled={disabled} onClick={onClick} className="min-h-11 min-w-11 shrink-0 rounded-md px-2.5 text-muted hover:bg-raised hover:text-ink disabled:opacity-40 aria-pressed:bg-raised aria-pressed:text-gold">
      {children}
    </button>
  );
}

export function UndoButtons({ api }: { api: EngineeringApi }) {
  const undoLabel = useProjects((s) => s.undoLabel);
  const redoLabel = useProjects((s) => s.redoLabel);
  return (
    <>
      <ToolButton disabled={!undoLabel} label={undoLabel ? `Undo ${undoLabel}` : 'Nothing to undo'} onClick={() => api.undo()}>
        <Icon name="undo" />
      </ToolButton>
      <ToolButton disabled={!redoLabel} label={redoLabel ? `Redo ${redoLabel}` : 'Nothing to redo'} onClick={() => api.redo()}>
        <Icon name="redo" />
      </ToolButton>
    </>
  );
}
