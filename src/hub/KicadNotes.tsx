import type { ConversionNote } from '@/shared/kicad/tree';

const GROUPS = [
  { level: 'refused', title: 'Not carried across', color: 'text-danger' },
  { level: 'left_out', title: 'Left out', color: 'text-warn' },
  { level: 'changed', title: 'Changed', color: 'text-note' },
] as const;

/** What a conversion could not do, in full. Nothing is folded away but the longest lists. */
export function KicadNotes({ notes }: { notes: readonly ConversionNote[] }) {
  return (
    <div data-testid="kicad-notes" className="space-y-4">
      {GROUPS.map(({ level, title, color }) => {
        const mine = notes.filter((n) => n.level === level);
        if (!mine.length) return null;
        return (
          <section key={level}>
            <h3 className={`font-semibold ${color}`}>
              {title} ({mine.length})
            </h3>
            <ul className="mt-1 space-y-2">
              {mine.map((n) => (
                <li key={`${n.item} ${n.message}`} className="break-words">
                  <span className="block text-sm text-muted">{n.item}</span>
                  {n.message}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
