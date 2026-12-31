import { useState } from 'react';
import { exportFootprint, exportSymbolLibrary } from '@/shared/kicad/export';
import type { ConversionNote } from '@/shared/kicad/tree';
import { LIBRARY_FILE_EXTENSION, safeFileName } from '@/shared/library/exchange';
import type { ComponentLibrary } from '@/shared/library/library';
import { useServices } from '@/shared/services/context';
import { Button, Dialog } from '@/shared/ui/controls';
import { Notes, Problem } from './pieces';

interface Prepared {
  files: { name: string; text: string }[];
  notes: ConversionNote[];
}

/** Files are prepared first, so what was left out is shown before anything is saved. */
export function ExportDialog(props: { library: ComponentLibrary; ids: readonly string[]; name: string; open: boolean; onClose: () => void }) {
  return (
    <Dialog title="Export" open={props.open} onClose={props.onClose}>
      <ExportForm {...props} />
    </Dialog>
  );
}

function ExportForm({ library, ids, name }: { library: ComponentLibrary; ids: readonly string[]; name: string }) {
  const { saveFile, resources } = useServices();
  const [ready, setReady] = useState<Prepared | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const base = safeFileName(name).replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'library';

  const prepare = async (format: 'own' | 'kicad') => {
    setBusy(true);
    setMessage(null);
    try {
      setReady(
        await resources.run({ kind: 'export', priority: 'normal', maxRunMs: 300_000 }, async (): Promise<Prepared> => {
          const own = await library.exportParts(ids);
          if (format === 'own') return { files: [{ name: `${base}${LIBRARY_FILE_EXTENSION}`, text: own.text }], notes: own.notes };
          const symbols = exportSymbolLibrary(own.parts, base);
          const footprints = new Map<string, ReturnType<typeof exportFootprint>>();
          for (const { definition, footprints: shapes } of own.parts) {
            const [first] = definition.packages ?? [];
            for (const shape of shapes) {
              const file = exportFootprint(shape, shape.id === first?.footprintRef ? first.name : shape.name);
              if (!footprints.has(file.fileName)) footprints.set(file.fileName, file);
              else if (footprints.get(file.fileName)!.text !== file.text) symbols.notes.push({ level: 'left_out', item: definition.name, message: `Another part already has a footprint called ${file.fileName}, so this one was left out.` });
            }
          }
          return {
            files: [{ name: `${base}.kicad_sym`, text: symbols.text }, ...[...footprints.values()].map((f) => ({ name: f.fileName, text: f.text }))],
            notes: [...symbols.notes, ...[...footprints.values()].flatMap((f) => f.notes)],
          };
        }),
      );
    } catch {
      setMessage({ text: 'The files could not be made.', bad: true });
    }
    setBusy(false);
  };

  if (!ready) {
    return (
      <div className="space-y-4">
        <p>
          <strong>CircuitForge library</strong> keeps everything: ratings, sources, versions of shapes and 3D models. Use it for backups and for sharing.
        </p>
        <p>
          <strong>KiCad</strong> keeps the first symbol, the footprints and the basic fields. Ratings and sources have no place there.
        </p>
        <Problem>{message?.bad && message.text}</Problem>
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={busy} onClick={() => prepare('kicad')}>
            KiCad files
          </Button>
          <Button look="primary" disabled={busy} onClick={() => prepare('own')}>
            CircuitForge library
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {ready.notes.length > 0 && (
        <details>
          <summary className="flex min-h-11 items-center text-warn">Not everything fits this format</summary>
          <Notes notes={ready.notes} />
        </details>
      )}
      <ul className="divide-y divide-line">
        {ready.files.map((file) => (
          <li key={file.name} className="flex items-center justify-between gap-3 py-2">
            <span>{file.name}</span>
            <Button
              label={`Save ${file.name}`}
              onClick={async () => {
                const saved = await saveFile(file.name, file.text).catch(() => false);
                setMessage(saved ? { text: `${file.name} was saved.`, bad: false } : { text: `${file.name} could not be saved here.`, bad: true });
              }}
            >
              Save
            </Button>
          </li>
        ))}
      </ul>
      {message && (
        <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'text-danger' : 'text-muted'}>
          {message.text}
        </p>
      )}
    </div>
  );
}
