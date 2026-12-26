import { useState } from 'react';
import type { ComponentLibrary } from '@/shared/library/library';
import type { ShapeSummary } from '@/shared/library/model';
import type { Footprint, SymbolShape } from '@/shared/shapes/model';
import { Button, Choice, ConfirmDialog, Dialog, PlainInput, Section, Select } from '@/shared/ui/controls';
import { FootprintDrawing, SymbolDrawing } from '@/shared/ui/drawings';
import { BackToList, CARD, categoryOptions, Origin, plural, Problem, Source } from './pieces';
import { PAGE } from './state';

/** Every shape in the library, whichever part it came with. */
export function Shapes({ library }: { library: ComponentLibrary }) {
  const { shapes } = library.store();
  const [kind, setKind] = useState<ShapeSummary['kind']>('footprint');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<{ summary: ShapeSummary; shape: SymbolShape | Footprint } | null>(null);
  const [removing, setRemoving] = useState<ShapeSummary | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const found = shapes.filter((s) => s.kind === kind && s.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="space-y-4">
      <BackToList title="Symbols and footprints" />
      <p className="text-muted">Shapes belong to the library, so several parts can share one. Edit a shape from a part that uses it.</p>
      <Choice label="Show" hideLabel value={kind} onChange={(k) => { setKind(k); setShown(PAGE); }} options={[{ value: 'footprint', label: 'Footprints' }, { value: 'symbol', label: 'Symbols' }]} />
      <PlainInput label="Find by name" value={query} onChange={setQuery} />
      <Problem>{problem}</Problem>
      <p role="status" className="text-muted">
        {plural(found.length, kind)}
      </p>
      {found.length > 0 && (
        <ul className={`divide-y divide-line ${CARD}`}>
          {found.slice(0, shown).map((s) => (
            <li key={s.base} className="flex items-center gap-2 px-4 py-2">
              <button
                type="button"
                className="min-h-11 min-w-0 flex-1 text-left"
                onClick={async () => {
                  const shape = await library.shape(s.kind, s.base);
                  if (shape) setOpen({ summary: s, shape });
                }}
              >
                <span className="block font-semibold">{s.name}</span>
                <span className="flex flex-wrap items-center gap-2 text-sm text-muted">
                  <Origin source={s.source} />
                  {plural(s.count, kind === 'footprint' ? 'pad' : 'pin')}, version {s.version}
                </span>
              </button>
              {s.source !== 'builtin' && (
                <Button look="quiet" label={`Delete ${s.name}`} onClick={() => setRemoving(s)}>
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {found.length > shown && <Button onClick={() => setShown(shown + PAGE)}>Show more</Button>}
      <Dialog title={open?.summary.name ?? ''} open={open !== null} onClose={() => setOpen(null)}>
        {open && ('pads' in open.shape ? <FootprintDrawing footprint={open.shape} className="max-h-96 rounded-md" /> : <SymbolDrawing symbol={open.shape} pins={[]} className="max-h-96" />)}
        <Source source={open?.shape.provenance} />
      </Dialog>
      <ConfirmDialog
        title="Delete this shape?"
        body={`${removing?.name} will be deleted from the library. Projects that use it keep their own copy.`}
        confirm="Delete"
        danger
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const done = await library.removeShape(removing!.kind, removing!.base);
          setProblem(done.ok ? null : done.error);
        }}
      />
    </div>
  );
}

export function Categories({ library }: { library: ComponentLibrary }) {
  const { categories, components } = library.store();
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('U');
  const [parent, setParent] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const count = (id: string) => components.filter((c) => c.categoryId === id).length;
  const options = categoryOptions(categories);
  return (
    <div className="space-y-4">
      <BackToList title="Categories" />
      <form
        className={`space-y-4 p-4 ${CARD}`}
        onSubmit={async (e) => {
          e.preventDefault();
          const added = await library.addCategory({ name, prefix, ...(parent && { parentId: parent }) });
          setProblem(added.ok ? null : added.error);
          if (added.ok) setName('');
        }}
      >
        <PlainInput label="New category" value={name} onChange={setName} />
        <Select label="Inside" value={parent} onChange={setParent} options={[{ value: '', label: 'Nothing, on its own' }, ...options]} />
        <PlainInput label="Usual reference letters" value={prefix} onChange={setPrefix} />
        <Problem>{problem}</Problem>
        <Button type="submit" look="primary">
          Add category
        </Button>
      </form>
      <Section title={plural(categories.length, 'category').replace('categorys', 'categories')}>
        <ul className={`divide-y divide-line ${CARD}`}>
          {options.map(({ value, label }) => {
            const category = categories.find((c) => c.id === value)!;
            return (
              <li key={value} className="flex min-h-12 items-center justify-between gap-3 px-4">
                <span className="whitespace-pre">{label}</span>
                <span className="flex items-center gap-2 text-sm text-muted">
                  {plural(count(value), 'part')}
                  {category.source !== 'builtin' && (
                    <Button
                      look="quiet"
                      label={`Delete ${category.name}`}
                      onClick={async () => {
                        const done = await library.removeCategory(value);
                        setProblem(done.ok ? null : done.error);
                      }}
                    >
                      Delete
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}
