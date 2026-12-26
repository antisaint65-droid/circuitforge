import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STUDIOS } from '@/app/studios';
import { BUILTIN_COMPONENTS } from '@/shared/components/catalog';
import { parseRoute, routeHref } from '@/shared/navigation/routes';
import { countCopperLayers } from '@/shared/pcb/model';
import { readProjectDocument } from '@/shared/project/migrations';
import { summarize } from '@/shared/project/model';
import { createFromTemplate, PROJECT_TEMPLATES } from '@/shared/project/templates';
import { sameForStudio } from '@/shared/studio/contract';
import { validateProject } from '@/shared/validation/engine';
import { score, search, type SearchSources } from './search';
import { SETTINGS_INDEX } from './settingsIndex';

const project = createFromTemplate('led-indicator', { name: 'Desk lamp', description: 'For the bench' }, 1000);
const sources: SearchSources = {
  summaries: [summarize(project, 1)],
  project,
  studios: STUDIOS,
  settings: SETTINGS_INDEX,
  templates: PROJECT_TEMPLATES,
  catalog: BUILTIN_COMPONENTS,
};
const find = (query: string, from = sources) => search(query, from).flatMap((g) => g.results.map((r) => `${r.group}: ${r.title}`));

describe('templates', () => {
  for (const template of PROJECT_TEMPLATES) {
    it(`${template.id} makes a sound project`, () => {
      const doc = createFromTemplate(template.id, { name: 'T' });
      expect(readProjectDocument(structuredClone(doc))).toEqual({ ok: true, value: doc });
      const report = validateProject(doc);
      expect([report.counts.error, report.counts.warning, report.failedRules]).toEqual([0, 0, []]);
    });
  }
  it('give the board they describe', () => {
    expect(countCopperLayers(createFromTemplate('four-layer', { name: 'T' }).pcb)).toBe(4);
  });
});

describe('search', () => {
  it('finds projects, parts, nets, studios, settings, templates and library parts', () => {
    expect(find('lamp')).toEqual(['Projects: Desk lamp']);
    expect(find('r1')).toEqual(['Parts in this project: R1']);
    expect(find('330')).toEqual(['Parts in this project: R1']);
    expect(find('gnd')).toEqual(['Nets in this project: GND']);
    expect(find('schematic')).toContain('Studios: CircuitForge Schematic Studio');
    expect(find('theme')).toEqual(['Settings: Theme']);
    expect(find('4-layer')).toEqual(['Templates: Blank 4-layer project', 'Templates: Routed 4-layer example']);
    expect(find('capacitor')).toContain('Library parts: Capacitor');
  });
  it('needs every word, and says nothing for nothing', () => {
    expect(find('desk bench')).toEqual(['Projects: Desk lamp']);
    expect(find('desk zebra')).toEqual([]);
    expect(find('   ')).toEqual([]);
  });
  it('offers no parts or nets when no project is open', () => {
    expect(find('r1', { ...sources, project: null })).toEqual([]);
  });
  it('puts closer matches first and counts the rest', () => {
    expect([score('led', 'LED', ''), score('led', 'LED red', ''), score('led', 'My LED', ''), score('led', 'Lamp', 'led')]).toEqual([4, 3, 2, 1]);
    const many = { ...sources, summaries: Array.from({ length: 30 }, (_, i) => ({ ...sources.summaries[0]!, id: `p${i}`, name: `Many ${i}` })) };
    expect(search('many', many)[0]).toMatchObject({ more: 10 });
  });
  it('links to pages that exist', () => {
    for (const query of ['lamp', 'r1', 'gnd', 'studio', 'theme', 'capacitor']) {
      for (const { results } of search(query, sources)) {
        for (const { href, templateId } of results) {
          if (href) expect(routeHref(parseRoute(href))).toBe(href);
          else expect(PROJECT_TEMPLATES.some((t) => t.id === templateId)).toBe(true);
        }
      }
    }
  });
  it('knows every section of the Settings page', () => {
    const page = readFileSync('src/hub/PreferencesScreen.tsx', 'utf8');
    const sections = [...page.matchAll(/<Section title="([^"]+)"/g)].map(([, title]) => title);
    expect(sections).toEqual(['Learning', 'Appearance', 'Performance', 'Working without internet', 'Each studio', 'Units', 'Storage']);
  });
});

describe('new routes', () => {
  it('round-trip', () => {
    for (const route of [{ page: 'search' }, { page: 'revisions', projectId: 'prj1' }] as const) {
      expect(parseRoute(routeHref(route))).toEqual(route);
    }
  });
});

describe('what makes a studio redraw', () => {
  it('is a change of design, name or project settings, and not a save', () => {
    expect(sameForStudio(project, { ...project, revision: 9, updatedAt: 9 })).toBe(true);
    for (const change of [{ name: 'x' }, { settings: {} }, { pcb: { ...project.pcb } }, { faults: [] }, { id: 'other' }]) {
      expect(sameForStudio(project, { ...project, ...change })).toBe(false);
    }
    expect([sameForStudio(null, null), sameForStudio(null, project)]).toEqual([true, false]);
  });
});

describe('themes', () => {
  const css = readFileSync('src/index.css', 'utf8');
  const tokens = (start: string) =>
    Object.fromEntries([...css.slice(css.indexOf(start)).split('}')[0]!.matchAll(/--color-([\w-]+): (#[0-9a-f]{6})/g)].map(([, k, v]) => [k!, v!]));
  const dark = tokens('@theme static');
  const themes = { dark, light: { ...dark, ...tokens(':root[data-theme="light"]') }, contrast: { ...dark, ...tokens(':root[data-theme="contrast"]') } };
  const luminance = (hex: string) =>
    [1, 3, 5]
      .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const [name, t] of Object.entries(themes)) {
    it(`${name} keeps all text readable (WCAG AA, 4.5 to 1)`, () => {
      for (const text of ['ink', 'muted', 'gold', 'danger', 'warn', 'note']) {
        for (const surface of ['ground', 'panel', 'raised']) {
          expect(ratio(t[text]!, t[surface]!), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // Buttons and the storage banner print the ground colour on these.
      for (const fill of ['gold', 'gold-bright', 'danger', 'warn']) expect(ratio(t.ground!, t[fill]!), fill).toBeGreaterThanOrEqual(4.5);
      for (const text of ['ink', 'learn', 'muted']) expect(ratio(t[text]!, t['learn-ground']!), text).toBeGreaterThanOrEqual(4.5);
    });
  }
});
