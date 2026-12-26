import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Icon } from './Icon';

const BUTTON_LOOK = {
  primary: 'bg-gold text-ground font-semibold hover:bg-gold-bright',
  secondary: 'bg-raised text-ink hover:bg-line',
  danger: 'bg-danger text-ground font-semibold hover:brightness-110',
  quiet: 'text-muted hover:text-ink hover:bg-raised',
} as const;

export function Button(props: {
  children: ReactNode;
  onClick?: () => void;
  look?: keyof typeof BUTTON_LOOK;
  type?: 'button' | 'submit';
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type={props.type ?? 'button'}
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.label}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-base disabled:opacity-50 ${BUTTON_LOOK[props.look ?? 'secondary']} ${props.className ?? ''}`}
    >
      {props.children}
    </button>
  );
}

const INPUT = 'min-h-11 w-full min-w-0 rounded-md border border-line bg-ground px-3 text-base text-ink placeholder:text-muted';

/** Commits on blur or Enter, so one edit makes one saved revision instead of one per keystroke. */
export function TextField(props: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  hint?: string;
  suffix?: string;
  inputMode?: 'text' | 'decimal';
  /** Returns a message when the value cannot be accepted. */
  validate?: (value: string) => string | null;
}) {
  const id = useId();
  const [draft, setDraft] = useState(props.value);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setDraft(props.value);
    setProblem(null);
  }, [props.value]);

  const commit = () => {
    const issue = props.validate?.(draft) ?? null;
    setProblem(issue);
    if (!issue && draft !== props.value) props.onCommit(draft);
  };
  const note = problem ?? props.hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm text-muted">
        {props.label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          value={draft}
          inputMode={props.inputMode}
          aria-invalid={problem !== null}
          aria-describedby={note ? `${id}-note` : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
          className={INPUT}
        />
        {props.suffix && <span className="shrink-0 whitespace-nowrap text-muted">{props.suffix}</span>}
      </div>
      {note && (
        <p id={`${id}-note`} className={`mt-1 text-sm ${problem ? 'text-danger' : 'text-muted'}`}>
          {note}
        </p>
      )}
    </div>
  );
}

export function PlainInput(props: { label: string; value: string; onChange: (value: string) => void; placeholder?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm text-muted">
        {props.label}
      </label>
      <input
        id={id}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        className={INPUT}
      />
    </div>
  );
}

/** A radio group drawn as a segmented control. */
export function Choice<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  hideLabel?: boolean;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className={props.hideLabel ? 'sr-only' : 'mb-1 text-sm text-muted'}>{props.label}</legend>
      <div className="flex rounded-md bg-ground p-1">
        {props.options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded px-2 text-center text-base text-muted has-checked:bg-raised has-checked:font-semibold has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-gold"
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={option.value === props.value}
              onChange={() => props.onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Select<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={id}>{props.label}</label>
      <select
        id={id}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value as T)}
        className="min-h-11 max-w-[60%] rounded-md border border-line bg-ground px-3 text-base text-ink"
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The native dialog element supplies the focus trap, Escape handling and backdrop. */
export function Dialog(props: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** A drawer: rises from the bottom on a phone, sits at the side when the screen is wide. */
  drawer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (props.open && !dialog?.open) dialog?.showModal();
    if (!props.open && dialog?.open) dialog.close();
  }, [props.open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={props.onClose}
      onClick={(e) => {
        // A tap on the backdrop lands on the dialog element itself.
        if (props.drawer && e.target === ref.current) props.onClose();
      }}
      className={`overflow-y-auto border-line bg-panel text-ink backdrop:bg-black/70 ${
        props.drawer
          ? 'drawer'
          : 'm-auto max-h-[90dvh] w-[min(30rem,calc(100vw-2rem))] rounded-xl border p-5'
      }`}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-xl font-semibold">
          {props.title}
        </h2>
        <Button look="quiet" label="Close" onClick={props.onClose} className="-mt-2 -mr-2 px-2">
          <Icon name="close" />
        </Button>
      </div>
      {props.open && props.children}
    </dialog>
  );
}

export function ConfirmDialog(props: {
  title: string;
  body: string;
  confirm: string;
  open: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={props.title} open={props.open} onClose={props.onClose}>
      <p className="mb-5 text-muted">{props.body}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={props.onClose}>Cancel</Button>
        <Button
          look={props.danger ? 'danger' : 'primary'}
          onClick={() => {
            props.onConfirm();
            props.onClose();
          }}
        >
          {props.confirm}
        </Button>
      </div>
    </Dialog>
  );
}

export function Section(props: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-8">
      <div className="mb-3 flex min-h-11 items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{props.title}</h2>
        {props.action}
      </div>
      {props.children}
    </section>
  );
}
