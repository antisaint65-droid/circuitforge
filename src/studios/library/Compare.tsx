import { useEffect, useState } from 'react';
import { characteristicName, describeRange, LIMIT_WORDS } from '@/shared/components/characteristics';
import type { ComponentDefinition } from '@/shared/components/model';
import { formatLength } from '@/shared/core/units';
import type { ComponentLibrary } from '@/shared/library/library';
import { trustSummary } from '@/shared/library/model';
import { BackToList, LINK, originName, plural, useLinks } from './pieces';
import { useSession } from './state';

interface Row {
  label: string;
  group: string;
  values: (string | null)[];
}

/** Figures are lined up only when they are the same property and the same kind of limit. */
export function compareRows(parts: readonly ComponentDefinition[], categoryName: (id?: string) => string): Row[] {
  const row = (group: string, label: string, pick: (d: ComponentDefinition) => string | null | undefined): Row => ({ group, label, values: parts.map((d) => pick(d) || null) });
  const rows = [
    row('Part', 'Maker', (d) => d.manufacturer),
    row('Part', 'Part number', (d) => d.partNumber),
    row('Part', 'Category', (d) => categoryName(d.categoryId)),
    row('Part', 'Origin', (d) => originName(d.source)),
    row('Part', 'Pins', (d) => String(d.pins.length)),
    row('Part', 'Packages', (d) => d.packages?.map((p) => p.name).join(', ')),
    row('Part', 'Body', (d) => d.packages?.flatMap((p) => (p.body ? [`${formatLength(p.body.length, 'mm')} × ${formatLength(p.body.width, 'mm')}`] : [])).join(', ')),
    row('Part', 'Verified facts', (d) => { const t = trustSummary(d); return `${t.verified} of ${t.total}`; }),
  ];
  const keys = new Map(parts.flatMap((d) => (d.characteristics ?? []).map((c) => [`${c.limit}|${c.property}|${c.name ?? ''}`, c] as const)));
  for (const limit of ['recommended', 'absolute_maximum', 'characteristic', 'nominal'] as const) {
    for (const [key, sample] of keys) {
      if (sample.limit !== limit) continue;
      rows.push(row(LIMIT_WORDS[limit].label, characteristicName(sample), (d) => (d.characteristics ?? []).filter((c) => `${c.limit}|${c.property}|${c.name ?? ''}` === key).map((c) => describeRange(c) + (c.conditions ? ` (${c.conditions})` : '')).join('; ')));
    }
  }
  return rows;
}

export function Compare({ library }: { library: ComponentLibrary }) {
  const { compared, toggleCompared } = useSession();
  const { categories } = library.store();
  const { href } = useLinks();
  const [parts, setParts] = useState<ComponentDefinition[] | null>(null);
  useEffect(() => {
    let wanted = true;
    void Promise.all(compared.map((id) => library.bundle(id))).then((found) => {
      if (wanted) setParts(found.flatMap((b) => (b ? [b.definition] : [])));
    });
    return () => {
      wanted = false;
    };
  }, [library, compared]);
  if (!parts) return <p className="text-muted">Opening the parts…</p>;
  if (parts.length < 2) {
    return (
      <div className="space-y-3">
        <BackToList title="Compare parts" />
        <p>Choose two or more parts in the list by ticking the box beside each, then come back.</p>
      </div>
    );
  }
  const rows = compareRows(parts, (id) => categories.find((c) => c.id === id)?.name ?? '');
  const groups = Map.groupBy(rows, (r) => r.group);
  return (
    <div className="space-y-4">
      <BackToList title={`Compare ${plural(parts.length, 'part')}`} />
      <p className="text-sm text-muted">Differences are in bold. A dash means the entry does not say, not that the part cannot.</p>
      <div className="-mx-4 overflow-x-auto px-4" tabIndex={0} role="region" aria-label="Comparison table">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr>
              <td className="w-32" />
              {parts.map((d) => (
                <th key={d.id} scope="col" className="min-w-40 p-2 align-bottom">
                  <a href={href(`part-${d.id}`)} className={LINK}>
                    {d.name}
                  </a>
                  <button type="button" onClick={() => toggleCompared(d.id)} aria-label={`Remove ${d.name}`} className="block min-h-11 text-sm font-normal text-muted underline">
                    Remove
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          {[...groups].map(([group, list]) => (
            <tbody key={group}>
              <tr>
                <th scope="rowgroup" colSpan={parts.length + 1} className="pt-5 pb-1 text-gold">
                  {group}
                </th>
              </tr>
              {list.map((r) => {
                const differs = new Set(r.values).size > 1;
                return (
                  <tr key={r.label} className="border-t border-line">
                    <th scope="row" className="py-2 pr-3 align-top font-normal text-muted">
                      {r.label}
                    </th>
                    {r.values.map((v, i) => (
                      <td key={i} className={`p-2 align-top ${differs && v ? 'font-semibold' : ''}`}>
                        {v ?? <span aria-label="Not stated">–</span>}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}
