import { err, ok, type Result } from '../core/result';
import type { ProjectDocument } from '../project/model';
import { Atom, parseSExpr, type SExpr } from './sexpr';

export type KicadFileKind = 'board' | 'schematic' | 'symbol_library' | 'footprint';

const ROOT_KINDS: Record<string, KicadFileKind> = {
  kicad_pcb: 'board',
  kicad_sch: 'schematic',
  kicad_symbol_lib: 'symbol_library',
  footprint: 'footprint',
  // KiCad 5 and earlier.
  module: 'footprint',
};

export interface KicadFile {
  kind: KicadFileKind;
  /** KiCad's date-based format version, such as 20241229. Null if the file omits it. */
  version: number | null;
  root: SExpr[];
}

/** Recognises a KiCad file. Works today; converting its contents is what an adapter adds. */
export function readKicadFile(text: string): Result<KicadFile> {
  const parsed = parseSExpr(text);
  if (!parsed.ok) return parsed;
  const [head, ...items] = parsed.value;
  const kind = head instanceof Atom && Object.hasOwn(ROOT_KINDS, head.text) ? ROOT_KINDS[head.text] : undefined;
  if (!kind) return err('This is not a KiCad board, schematic, symbol library or footprint.');
  const versionItem = items.find((item) => Array.isArray(item) && item[0] instanceof Atom && item[0].text === 'version');
  const versionAtom = Array.isArray(versionItem) ? versionItem[1] : undefined;
  const version = versionAtom instanceof Atom ? Number(versionAtom.text) : Number.NaN;
  return ok({ kind, version: Number.isSafeInteger(version) ? version : null, root: parsed.value });
}

/** The port for full conversion. No adapter is registered yet. */
export interface KicadAdapter {
  importFiles(files: KicadFile[]): Result<{ project: ProjectDocument; report: ConversionReport }>;
  exportProject(project: ProjectDocument): Result<{ files: { name: string; text: string }[]; report: ConversionReport }>;
}

/** Conversion must say what it could not carry across. */
export interface ConversionReport {
  dropped: string[];
  approximated: string[];
}
