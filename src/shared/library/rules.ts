import { type Characteristic, characteristicName, findProperty } from '../components/characteristics';
import type { ComponentDefinition } from '../components/model';
import { isLibraryRef } from '../components/ownership';
import { directionFromType, padNumbersOf } from '../components/packages';
import type { Provenance } from '../components/provenance';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import { outlineDistance, padOutline } from '../pcb/copper';
import type { Footprint, Graphic, Pad, SymbolShape } from '../shapes/model';
import { runRules } from '../validation/engine';
import type { Rule, Subject, ValidationReport } from '../validation/model';
import type { Category } from './categories';

/** Shown with every library report, whatever it found. */
export const LIBRARY_COVERAGE_NOTE =
  'These checks look at whether the entry is complete and agrees with itself. They cannot tell whether the pinout, footprint or ratings match the real part. Compare those with the datasheet.';

export interface PartSubject {
  definition: ComponentDefinition;
  symbols: readonly SymbolShape[];
  footprints: readonly Footprint[];
  categories: readonly Category[];
  /** Hashes of 3D files on this device. Absent when that was not looked up. */
  modelFiles?: ReadonlySet<string>;
}
export interface FootprintSubject {
  footprint: Footprint;
}

type Hit = ReturnType<Rule['check']>[number];
type Check<Doc> = Omit<Rule<Doc>, 'domain' | 'assessment'> & { assessment?: Rule['assessment'] };
const rule = <Doc>(r: Check<Doc>): Rule<Doc> => ({ domain: 'integrity', assessment: 'definite', ...r });

const hit = (message: string, id = '', label = message, kind: Subject['kind'] = 'item'): Hit => ({ message, subjects: id ? [{ kind, id, label }] : [] });
const repeated = (values: readonly string[]) => [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];
const listed = (values: readonly string[], most = 6) => (values.length > most ? `${values.slice(0, most).join(', ')} and ${values.length - most} more` : values.join(', '));

const LIMIT_NM = mm(500);
const farAway = ({ x, y }: Point) => Math.abs(x) > LIMIT_NM || Math.abs(y) > LIMIT_NM;
const POINTS: Record<Graphic['kind'], (n: number) => boolean> = {
  line: (n) => n === 2,
  rect: (n) => n === 2,
  circle: (n) => n === 1,
  arc: (n) => n === 3,
  polyline: (n) => n >= 2,
  text: (n) => n === 1,
};
const brokenGraphics = (graphics: readonly Graphic[] = []) =>
  graphics.filter((g) => !POINTS[g.kind](g.points.length) || g.points.some(farAway) || (g.kind === 'circle' && !g.radius) || (g.kind === 'text' && !g.text));

const padName = (pad: Pad) => (pad.number ? `Pad ${pad.number}` : 'An unnumbered pad');
const hasCopper = (pad: Pad) => pad.copper !== false && pad.plated !== false;

/** What is wrong with one pad's own numbers, in words. */
function padFault(pad: Pad): string | null {
  if (farAway(pad.position)) return 'is more than 500 mm from the origin, which is probably a unit mistake';
  if (pad.width > mm(200) || pad.height > mm(200)) return 'is larger than 200 mm, which is probably a unit mistake';
  if (pad.mount === 'through_hole' && pad.drill === undefined) return 'goes through the board but has no hole size';
  if (pad.mount === 'smd' && pad.drill !== undefined) return 'is a surface pad but has a hole';
  if (pad.mount === 'through_hole' && pad.side) return 'goes through the board, so it cannot be on one side only';
  if (pad.shape === 'roundrect' && !((pad.cornerRatio ?? 0) >= 0 && (pad.cornerRatio ?? 0) <= 0.5)) return 'has a corner radius outside 0 to 50%';
  if (hasCopper(pad) && pad.drill !== undefined) {
    const offset = pad.drillOffset ?? { x: 0, y: 0 };
    const ring = Math.min(pad.width / 2 - Math.abs(offset.x) - pad.drill / 2, pad.height / 2 - Math.abs(offset.y) - (pad.drillHeight ?? pad.drill) / 2);
    if (ring <= 0) return 'has no copper left around its hole';
  }
  return null;
}

export const FOOTPRINT_RULES: readonly Rule<FootprintSubject>[] = [
  rule({
    id: 'footprint-no-pads',
    severity: 'error',
    explanation: 'Without pads there is nothing to solder to.',
    remedy: 'Add at least one pad, or remove the footprint from the part.',
    check: ({ footprint: f }) => (f.pads.length ? [] : [hit(`${f.name} has no pads.`)]),
  }),
  rule({
    id: 'footprint-invalid-pad',
    severity: 'error',
    explanation: 'Checks each pad for sizes and positions that cannot be made or are far out of range.',
    remedy: 'Correct the size, hole or position from the package drawing.',
    check: ({ footprint: f }) =>
      f.pads.flatMap((pad) => {
        const fault = padFault(pad);
        return fault ? [hit(`${padName(pad)} ${fault}.`, pad.id, padName(pad), 'pad')] : [];
      }),
  }),
  rule({
    id: 'footprint-duplicate-pad-id',
    severity: 'error',
    explanation: 'Each pad needs its own hidden id.',
    remedy: 'Delete one of the pads and add it again.',
    check: ({ footprint: f }) => repeated(f.pads.map((p) => p.id)).map((id) => hit('Two pads share one id.', id)),
  }),
  rule({
    id: 'footprint-pads-touch',
    severity: 'error',
    explanation: 'Pads with different numbers overlap, which would short two pins together.',
    remedy: 'Check pad size against pitch in the package drawing.',
    check({ footprint: f }) {
      const copper = f.pads.filter(hasCopper).map((pad) => {
        const outline = padOutline(pad);
        const xs = outline.points.map((p) => p.x);
        return { pad, ...outline, left: Math.min(...xs) - outline.radius, right: Math.max(...xs) + outline.radius };
      }).sort((a, b) => a.left - b.left);
      const found: Hit[] = [];
      copper.forEach((a, i) => {
        for (let j = i + 1; j < copper.length && copper[j]!.left <= a.right; j++) {
          const b = copper[j]!;
          if (a.pad.number === b.pad.number || (a.pad.mount === 'smd' && b.pad.mount === 'smd' && a.pad.side !== b.pad.side)) continue;
          if (outlineDistance(a.points, b.points) - a.radius - b.radius <= 1) found.push(hit(`${padName(a.pad)} touches ${padName(b.pad).replace(/^P|^A/, (c) => c.toLowerCase())}.`, a.pad.id, padName(a.pad), 'pad'));
        }
      });
      return found;
    },
  }),
  rule({
    id: 'footprint-duplicate-pad-number',
    severity: 'warning',
    explanation: 'Several pads with one number are treated as joined inside the part. That is right for some tabs and thermal pads, and wrong if a number was mistyped.',
    remedy: 'Confirm in the datasheet that these pads are one terminal. If not, correct the numbers.',
    check: ({ footprint: f }) => repeated(f.pads.filter((p) => p.number && hasCopper(p)).map((p) => p.number)).map((n) => hit(`${f.pads.filter((p) => p.number === n && hasCopper(p)).length} pads are all numbered ${n}.`, n)),
  }),
  rule({
    id: 'footprint-invalid-graphics',
    severity: 'error',
    explanation: 'A drawn line, arc or text is missing points or is far outside the footprint.',
    remedy: 'Delete the damaged drawing and draw it again.',
    check: ({ footprint: f }) => (brokenGraphics(f.graphics).length ? [hit(`${f.name} has ${brokenGraphics(f.graphics).length} damaged drawing items.`)] : []),
  }),
  rule({
    id: 'footprint-no-courtyard',
    severity: 'info',
    explanation: 'The courtyard is the space kept clear around a part. Without one, spacing between parts cannot be checked.',
    remedy: 'Add a courtyard outline.',
    check: ({ footprint: f }) => (f.pads.length && !f.graphics?.some((g) => g.layer === 'courtyard') ? [hit(`${f.name} has no courtyard.`)] : []),
  }),
];

const numbersOf = (c: Characteristic) => [c.min, c.typ, c.max].filter((v) => v !== undefined);

function characteristicFault(c: Characteristic, packages: ReadonlySet<string>): string | null {
  const known = findProperty(c.property);
  const values = numbersOf(c);
  if (!known && !c.name?.trim()) return 'has no name';
  if (known && known.unit !== c.unit) return `is stored in "${c.unit}" but must be in "${known.unit}"`;
  if (c.provenance.basis === 'unknown' ? values.length : !values.length) {
    return values.length ? 'has a value although it is marked as not available' : 'has no value. If the datasheet gives none, mark it as not available';
  }
  if (values.some((v, i) => i > 0 && v < values[i - 1]!)) return 'has minimum, typical and maximum out of order';
  if (known?.sign === 'positive' && values.some((v) => v <= 0)) return 'must be above zero';
  if (known?.sign === 'magnitude' && values.some((v) => v < 0)) return 'cannot be negative';
  if (/^°C$/.test(c.unit) && values.some((v) => v < -273.15)) return 'is below absolute zero';
  if (c.packageId !== undefined && !packages.has(c.packageId)) return 'belongs to a package this part does not have';
  return null;
}

/** Links are shown and opened only as ordinary web pages. */
export function isWebAddress(url: string): boolean {
  try {
    const { protocol, username, password } = new URL(url);
    return (protocol === 'https:' || protocol === 'http:') && !username && !password;
  } catch {
    return false;
  }
}

function sourcesOf(d: ComponentDefinition): { what: string; source: Provenance }[] {
  const add = (what: string, source: Provenance | undefined) => (source ? [{ what, source }] : []);
  return [
    ...add('The name and number', d.provenance?.identity),
    ...add('The pinout', d.provenance?.pins),
    ...(d.characteristics ?? []).flatMap((c) => add(characteristicName(c), c.provenance)),
    ...(d.packages ?? []).flatMap((p) => [...add(`The size of ${p.name}`, p.body?.provenance), ...(p.models ?? []).flatMap((m) => add(`The 3D model "${m.name}"`, m.provenance))]),
  ];
}

const PIN_COUNT = /^(?:SOIC|SOP|SO|TSSOP|SSOP|MSOP|VSSOP|DIP|PDIP|CDIP|QFN|DFN|VQFN|WSON|SON|QFP|LQFP|TQFP)[ -]?(\d+)$/i;

export const PART_RULES: readonly Rule<PartSubject>[] = [
  rule({
    id: 'part-identity',
    severity: 'error',
    explanation: 'Other parts of CircuitForge find a part by its id, name and reference letters.',
    remedy: 'Give the part a name and reference letters such as R, U or J.',
    check: ({ definition: d }) => [
      ...(d.name.trim() ? [] : [hit('The part has no name.')]),
      ...(/^[A-Za-z]{1,4}$/.test(d.referencePrefix) ? [] : [hit('The reference letters must be one to four letters.')]),
      ...(/^[a-z0-9-]{3,64}$/.test(d.id) ? [] : [hit('The part has no valid id.')]),
    ],
  }),
  rule({
    id: 'part-invalid-pin',
    severity: 'error',
    explanation: 'Every pin needs a number that matches the package, and an id of its own.',
    remedy: 'Enter the number printed in the datasheet.',
    check: ({ definition: d }) => [
      ...d.pins.filter((p) => !p.number.trim()).map((p) => hit(`Pin "${p.name || 'unnamed'}" has no number.`, p.id)),
      ...repeated(d.pins.map((p) => p.id)).map((id) => hit('Two pins share one id.', id)),
      ...d.pins.filter((p) => p.voltageRange && p.voltageRange.min > p.voltageRange.max).map((p) => hit(`Pin ${p.number} allows a minimum voltage above its maximum.`, p.id)),
    ],
  }),
  rule({
    id: 'part-duplicate-pin-number',
    severity: 'error',
    explanation: 'One number must mean one pin, or the board and the schematic would disagree.',
    remedy: 'Correct the number. If one pin reaches several pads, keep one pin and list the pads under the package.',
    check: ({ definition: d }) => repeated(d.pins.map((p) => p.number).filter(Boolean)).map((n) => hit(`Pin number ${n} is used ${d.pins.filter((p) => p.number === n).length} times.`, n)),
  }),
  rule({
    id: 'part-no-pins',
    severity: 'warning',
    explanation: 'A part without pins can be placed but never connected.',
    remedy: 'Add the pins, unless this is a purely mechanical part.',
    check: ({ definition: d }) => (d.pins.length ? [] : [hit('The part has no pins.')]),
  }),
  rule({
    id: 'part-pin-direction',
    severity: 'warning',
    explanation: "The stated direction and the pin's electrical type say different things.",
    remedy: 'Change whichever does not match the datasheet.',
    check: ({ definition: d }) =>
      d.pins.filter((p) => p.direction && directionFromType(p.type) && p.direction !== directionFromType(p.type)).map((p) => hit(`Pin ${p.number} (${p.name}) is type "${p.type.replaceAll('_', ' ')}" but its direction is "${p.direction}".`, p.id)),
  }),
  rule({
    id: 'part-hidden-power-pin',
    severity: 'warning',
    explanation: 'A power or ground pin that is not drawn is easily left unconnected.',
    remedy: 'Show the pin, or make sure everyone who uses the part knows it is there.',
    check: ({ definition: d }) => {
      const hidden = d.pins.filter((p) => p.hidden && (p.role || p.type.startsWith('power')));
      return hidden.length ? [hit(`Hidden power pins: ${listed(hidden.map((p) => `${p.number} (${p.name})`))}.`)] : [];
    },
  }),
  rule({
    id: 'part-symbol-missing',
    severity: 'error',
    explanation: 'The part names a symbol that did not come with it.',
    remedy: 'Choose another symbol, or remove this one from the part.',
    check: ({ definition: d, symbols }) => [
      ...(d.symbols ?? []).filter((s) => !symbols.some((x) => x.id === s.ref)).map((s) => hit(`The symbol "${s.name}" is missing.`, s.ref)),
      ...(d.symbols?.length && d.symbolRef !== d.symbols[0]!.ref ? [hit('The default symbol is not the first one listed.')] : []),
    ],
  }),
  rule({
    id: 'part-symbol-pins',
    severity: 'error',
    explanation: 'Each pin must be on the symbol exactly where the schematic can reach it, and the symbol must not show pins the part does not have.',
    remedy: 'Redraw the symbol from the pin list, or correct the pins.',
    check: ({ definition: d, symbols }) =>
      symbols.flatMap((s) => {
        const known = new Map(d.pins.map((p) => [p.id, p]));
        const shown = new Set(s.pins.map((p) => p.pinId));
        const absent = d.pins.filter((p) => !p.hidden && !shown.has(p.id)).map((p) => p.number);
        const extra = [...shown].filter((id) => !known.has(id));
        const misplaced = s.pins.filter((p) => {
          const unit = known.get(p.pinId)?.unit;
          return unit !== undefined && unit !== p.unit;
        });
        return [
          ...(absent.length ? [hit(`The symbol "${s.name}" does not show pin ${listed(absent)}.`, s.id)] : []),
          ...(extra.length ? [hit(`The symbol "${s.name}" shows ${extra.length === 1 ? 'a pin' : `${extra.length} pins`} the part does not have.`, s.id)] : []),
          ...(misplaced.length ? [hit(`The symbol "${s.name}" draws pin ${listed(misplaced.map((p) => known.get(p.pinId)!.number))} in the wrong section.`, s.id)] : []),
          ...(brokenGraphics(s.graphics).length ? [hit(`The symbol "${s.name}" has damaged drawing items.`, s.id)] : []),
        ];
      }),
  }),
  rule({
    id: 'part-footprint-missing',
    severity: 'error',
    explanation: 'A package names a footprint that did not come with it.',
    remedy: 'Choose another footprint, or remove this one from the package.',
    check: ({ definition: d, footprints }) => (d.packages ?? []).filter((p) => isLibraryRef(p.footprintRef) && !footprints.some((f) => f.id === p.footprintRef)).map((p) => hit(`The footprint for ${p.name} is missing.`, p.id)),
  }),
  rule({
    id: 'part-pin-without-pad',
    severity: 'error',
    explanation: 'Matches every pin to a pad by number, or by the mapping stated for the package. Position is never used.',
    remedy: 'Correct the pin or pad number, or state which pad the pin uses in this package.',
    check: ({ definition: d, footprints }) =>
      (d.packages ?? []).flatMap((p) => {
        const footprint = footprints.find((f) => f.id === p.footprintRef);
        if (!footprint) return [];
        const pads = new Set(footprint.pads.filter(hasCopper).map((pad) => pad.number));
        const lost = d.pins.filter((pin) => pin.type !== 'no_connect' && !padNumbersOf(pin, p).some((n) => pads.has(n)));
        const wrong = Object.entries(p.pads ?? {}).flatMap(([, numbers]) => numbers.filter((n) => !pads.has(n)));
        return [
          ...(lost.length ? [hit(`${p.name}: no pad for pin ${listed(lost.map((pin) => pin.number))}.`, p.id)] : []),
          ...(wrong.length ? [hit(`${p.name}: the mapping names pad ${listed(wrong)}, which the footprint does not have.`, p.id)] : []),
        ];
      }),
  }),
  rule({
    id: 'part-pad-mapping',
    severity: 'error',
    explanation: 'Two pins on one pad would be joined on every board.',
    remedy: 'Give each pin its own pad.',
    check: ({ definition: d }) =>
      (d.packages ?? []).flatMap((p) => {
        const unknown = Object.keys(p.pads ?? {}).filter((id) => !d.pins.some((pin) => pin.id === id));
        const shared = repeated(d.pins.flatMap((pin) => padNumbersOf(pin, p)).filter(Boolean));
        return [
          ...(unknown.length ? [hit(`${p.name}: the mapping names pins the part does not have.`, p.id)] : []),
          ...(shared.length && p.pads ? [hit(`${p.name}: pad ${listed(shared)} is given to more than one pin.`, p.id)] : []),
        ];
      }),
  }),
  rule({
    id: 'part-pad-without-pin',
    severity: 'warning',
    explanation: 'A numbered pad that no pin uses stays unconnected on the board. That is right for some mounting tabs.',
    remedy: 'Add the missing pin, such as an exposed pad, or confirm the pad connects to nothing.',
    check: ({ definition: d, footprints }) =>
      (d.packages ?? []).flatMap((p) => {
        const footprint = footprints.find((f) => f.id === p.footprintRef);
        const used = new Set(d.pins.flatMap((pin) => padNumbersOf(pin, p)));
        const spare = [...new Set((footprint?.pads ?? []).filter((pad) => pad.number && hasCopper(pad) && !used.has(pad.number)).map((pad) => pad.number))];
        return spare.length ? [hit(`${p.name}: no pin uses pad ${listed(spare)}.`, p.id)] : [];
      }),
  }),
  rule({
    id: 'part-package-inconsistent',
    severity: 'error',
    explanation: 'Packages must each have their own name and id, and the first is the default.',
    remedy: 'Rename or remove the repeated package.',
    check: ({ definition: d }) => {
      const packages = d.packages ?? [];
      return [
        ...packages.filter((p) => !p.name.trim()).map((p) => hit('A package has no name.', p.id)),
        ...repeated(packages.map((p) => p.id)).map((id) => hit('Two packages share one id.', id)),
        ...repeated(packages.map((p) => p.name.trim().toLowerCase()).filter(Boolean)).map((name) => hit(`Two packages are called ${name}.`, name)),
        ...(packages.length && d.footprintRef !== packages[0]!.footprintRef ? [hit('The default footprint is not the one in the first package.')] : []),
      ];
    },
  }),
  rule({
    id: 'part-package-doubtful',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Compares the package name and body size with the footprint. It can be wrong for unusual packages.',
    remedy: 'Check the package name, body size and footprint against the same drawing.',
    check: ({ definition: d, footprints }) =>
      (d.packages ?? []).flatMap((p) => {
        const footprint = footprints.find((f) => f.id === p.footprintRef);
        if (!footprint) return [];
        const count = new Set(footprint.pads.filter((pad) => pad.number && hasCopper(pad)).map((pad) => pad.number)).size;
        const named = Number(PIN_COUNT.exec(p.name.trim())?.[1]);
        const yard = footprint.graphics?.filter((g) => g.layer === 'courtyard').flatMap((g) => g.points) ?? [];
        const reach = (axis: 'x' | 'y') => Math.max(...yard.map((q) => q[axis])) - Math.min(...yard.map((q) => q[axis]));
        const [long, short] = yard.length > 1 ? [reach('x'), reach('y')].sort((a, b) => b - a) : [Infinity, Infinity];
        const [length, width] = p.body ? [p.body.length, p.body.width].sort((a, b) => b - a) : [0, 0];
        return [
          // An exposed pad adds one.
          ...(named && count !== named && count !== named + 1 ? [hit(`${p.name} suggests ${named} pins, but the footprint has ${count} numbered pads.`, p.id)] : []),
          ...(length! > long! || width! > short! ? [hit(`${p.name}: the body is larger than the footprint's courtyard.`, p.id)] : []),
        ];
      }),
  }),
  rule({
    id: 'part-invalid-rating',
    severity: 'error',
    explanation: 'Checks that each figure has the right unit, sign and order. It does not know what the right figure is.',
    remedy: 'Correct the entry from the datasheet, or mark it as not available.',
    check: ({ definition: d }) => {
      const packages = new Set((d.packages ?? []).map((p) => p.id));
      return (d.characteristics ?? []).flatMap((c, i) => {
        const fault = characteristicFault(c, packages);
        return fault ? [hit(`${characteristicName(c)} ${fault}.`, String(i))] : [];
      });
    },
  }),
  rule({
    id: 'part-rating-contradiction',
    severity: 'warning',
    explanation: 'The recommended range goes beyond the absolute maximum of the same property. Conditions can differ, so this may be right.',
    remedy: 'Check both figures and their conditions in the datasheet.',
    check: ({ definition: d }) => {
      const all = d.characteristics ?? [];
      return all.filter((c) => c.limit === 'recommended').flatMap((c) => {
        const over = all.find((o) => o.limit === 'absolute_maximum' && o.property === c.property && o.name === c.name && (o.packageId === c.packageId || !o.packageId || !c.packageId) && ((c.max !== undefined && o.max !== undefined && c.max > o.max) || (c.min !== undefined && o.min !== undefined && c.min < o.min)));
        return over ? [hit(`${characteristicName(c)}: the recommended range goes beyond the absolute maximum.`)] : [];
      });
    },
  }),
  rule({
    id: 'part-source-unnamed',
    severity: 'warning',
    explanation: 'Data attributed to the manufacturer should name the document and page, so anyone can check it.',
    remedy: 'Name the datasheet and page, or mark the data as entered by you.',
    check: ({ definition: d }) => {
      const vague = sourcesOf(d).filter(({ source: s }) => s.basis === 'manufacturer' && (!s.document?.trim() || !s.location?.trim()));
      return vague.length ? [hit(`No document and page: ${listed(vague.map((v) => v.what))}.`)] : [];
    },
  }),
  rule({
    id: 'part-pinout-unsourced',
    severity: 'warning',
    explanation: 'A wrong pinout is one of the most common reasons a board does not work.',
    remedy: 'Say where the pinout came from.',
    check: ({ definition: d }) => (d.pins.length && (d.provenance?.pins?.basis ?? 'unknown') === 'unknown' ? [hit('Nothing says where the pinout came from.')] : []),
  }),
  rule({
    id: 'part-link',
    severity: 'error',
    explanation: 'Only ordinary web addresses are kept, because anything else could be unsafe to open.',
    remedy: 'Use an address that starts with https://, or remove it.',
    check: ({ definition: d }) =>
      [d.datasheetUrl, ...(d.datasheets ?? []).map((s) => s.url), ...sourcesOf(d).map((s) => s.source.url)].filter((url) => url !== undefined && !isWebAddress(url)).map((url) => hit(`"${url!.slice(0, 60)}" is not a web address.`)),
  }),
  rule({
    id: 'part-model-reference',
    severity: 'error',
    explanation: 'A 3D model needs a file fingerprint, a size that is not zero, and a position near the footprint.',
    remedy: 'Remove the model and attach its file again.',
    check: ({ definition: d }) =>
      (d.packages ?? []).flatMap((p) => p.models ?? []).flatMap((m) => {
        const { x, y, z } = m.scale;
        const fault =
          m.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(m.sha256) ? 'has a damaged file reference'
          : ![x, y, z].every((s) => s > 0) ? 'has a scale of zero or less'
          : farAway(m.offset) || Math.abs(m.offset.z) > LIMIT_NM ? 'is more than 500 mm from the footprint'
          : null;
        return fault ? [hit(`The 3D model "${m.name}" ${fault}.`, m.id)] : [];
      }),
  }),
  rule({
    id: 'part-model-file',
    severity: 'warning',
    explanation: 'The part names a 3D model whose file is not on this device.',
    remedy: 'Attach the file, or remove the model.',
    check: ({ definition: d, modelFiles }) =>
      (d.packages ?? []).flatMap((p) => p.models ?? []).filter((m) => m.sha256 === undefined || modelFiles?.has(m.sha256) === false).map((m) => hit(`The file for "${m.name}" is not here.`, m.id)),
  }),
  rule({
    id: 'part-category',
    severity: 'warning',
    explanation: 'Without a category the part appears only in search.',
    remedy: 'Choose a category, or create one.',
    check: ({ definition: d, categories }) => (categories.some((c) => c.id === d.categoryId) ? [] : [hit(d.categoryId ? 'The category is not in this library.' : 'The part has no category.')]),
  }),
  rule({
    id: 'part-incomplete',
    severity: 'info',
    explanation: 'Nothing is wrong. These gaps limit what the part can be used for.',
    remedy: 'Fill them in when you have the information. Never guess.',
    check: ({ definition: d }) => [
      ...(d.symbols?.length ? [] : [hit('No symbol, so it cannot be drawn on a schematic.')]),
      ...((d.packages ?? []).some((p) => isLibraryRef(p.footprintRef)) ? [] : [hit('No footprint in the library, so it cannot go on a board.')]),
      ...(d.description.trim() ? [] : [hit('No description.')]),
      ...(d.manufacturer?.trim() && !d.partNumber?.trim() ? [hit('A manufacturer is named, but no part number.')] : []),
      ...(d.partNumber?.trim() && !d.manufacturer?.trim() ? [hit('A part number is given, but no manufacturer.')] : []),
      ...(d.partNumber?.trim() && !d.datasheets?.length && !d.datasheetUrl ? [hit('No datasheet is listed.')] : []),
      ...(d.characteristics?.length ? [] : [hit('No electrical ratings.')]),
    ],
  }),
];

export const validateFootprint = (footprint: Footprint): ValidationReport => runRules({ footprint }, FOOTPRINT_RULES);

/** Checks a part together with the footprints it uses. */
export function validatePart(subject: PartSubject): ValidationReport {
  const reports = [runRules(subject, PART_RULES), ...subject.footprints.map(validateFootprint)];
  const findings = reports.flatMap((r) => r.findings);
  const count = (severity: 'error' | 'warning' | 'info') => findings.filter((f) => f.severity === severity).length;
  const rank = { error: 0, warning: 1, info: 2 };
  return {
    findings: findings.sort((a, b) => rank[a.severity] - rank[b.severity]),
    failedRules: reports.flatMap((r) => r.failedRules),
    counts: { error: count('error'), warning: count('warning'), info: count('info') },
  };
}
