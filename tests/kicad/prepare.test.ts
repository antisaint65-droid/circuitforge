import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { exportKicadProject } from '@/shared/kicad/projectExport';
import { readKicadProject } from '@/shared/kicad/projectImport';
import { createFromTemplate, PROJECT_TEMPLATES } from '@/shared/project/templates';
import type { ProjectDocument } from '@/shared/project/model';
import { type Case, filesUnder, VERSION, WORK } from './shared';

const list: string[] = [];
async function write(name: string, project: ProjectDocument): Promise<{ schematic: string; board: string | null }> {
  const result = await exportKicadProject(project, 1_700_000_000_000);
  if (!result.ok) throw new Error(`${name}: ${result.error}`);
  const folder = `exports/${name}`;
  for (const f of result.value.files) {
    mkdirSync(dirname(join(WORK, folder, f.path)), { recursive: true });
    writeFileSync(join(WORK, folder, f.path), f.text);
  }
  const root = result.value.files.find((f) => f.path.endsWith('.kicad_pro'))!.path.replace(/\.kicad_pro$/, '');
  const board = result.value.files.some((f) => f.path === `${root}.kicad_pcb`) ? `${folder}/${root}.kicad_pcb` : null;
  list.push(`sch\t${folder}/${root}.kicad_sch`);
  if (board) list.push(`pcb\t${board}`);
  if (existsSync(join(WORK, folder, `${root}.kicad_sym`))) list.push(`sym\t${folder}/${root}.kicad_sym`);
  if (existsSync(join(WORK, folder, `${root}.pretty`))) list.push(`fp\t${folder}/${root}.pretty`);
  return { schematic: `${folder}/${root}.kicad_sch`, board };
}

it('reads every demo project, and writes each one again', async () => {
  const cases: Case[] = [];
  const projects = readdirSync(join(WORK, 'projects'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.kicad_pro') && existsSync(join(WORK, 'projects', f.replace(/pro$/, 'sch'))));
  for (const file of projects) {
    const path = `projects/${file}`;
    const folder = dirname(path);
    const schematic = path.replace(/pro$/, 'sch');
    const read = await readKicadProject(filesUnder(folder), 1, path.slice(folder.length + 1));
    list.push(`sch\t${schematic}`);
    if (!read.ok) {
      cases.push({ schematic, board: null, refused: read.error, exported: null, exportedBoard: null });
      continue;
    }
    if (read.value.kind !== 'done') throw new Error(`${path} asked which design`);
    // This app writes KiCad 8 files, so older versions cannot open them.
    const written = VERSION >= 8 ? await write(file.replace(/\.kicad_pro$/, '').replace(/[^\w.-]+/g, '_'), read.value.result.project) : null;
    // What KiCad says about its own board is what the one written here is held against.
    const own = path.replace(/pro$/, 'pcb');
    const board = VERSION >= 8 && written?.board && existsSync(join(WORK, own)) ? own : null;
    if (board) list.push(`pcb\t${board}`);
    cases.push({ schematic, board, refused: null, exported: written?.schematic ?? null, exportedBoard: written?.board ?? null });
  }
  if (VERSION >= 8) for (const t of PROJECT_TEMPLATES) await write(`own_${t.id}`, createFromTemplate(t.id, { name: t.name }));
  expect(cases.length).toBeGreaterThan(5);
  writeFileSync(join(WORK, 'cases.json'), JSON.stringify(cases, null, 1));
  writeFileSync(join(WORK, 'list.tsv'), `${list.join('\n')}\n`);
});
