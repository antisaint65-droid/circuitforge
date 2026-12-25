import { describe, expect, it } from 'vitest';
import { STUDIOS } from '@/app/studios';
import { parseRoute, type Route, routeHref } from '../navigation/routes';
import { createProjectDocument, DESIGN_SLICES, type ProjectDocument } from '../project/model';
import { createStudioGateway } from './contract';
import { STUDIO_IDS } from './ids';

describe('studio registry', () => {
  it('has all six studios exactly once', () => {
    expect(STUDIOS.map((s) => s.id).sort()).toEqual([...STUDIO_IDS].sort());
  });
  it('gives every part of the design at least one editor', () => {
    const written = new Set(STUDIOS.flatMap((s) => s.writes));
    expect(DESIGN_SLICES.filter((slice) => !written.has(slice))).toEqual([]);
  });
});

describe('studio gateway', () => {
  let doc: ProjectDocument = createProjectDocument({ name: 'x' });
  const gateway = createStudioGateway({ id: 'testbench', writes: ['simulation'] }, (change) => {
    doc = change(doc);
  });
  it('applies a declared write', () => {
    gateway.update('simulation', (s) => ({
      setups: [...s.setups, { id: 'a', name: 'DC', analysis: 'operating_point', parameters: {}, probes: [] }],
    }));
    expect(doc.simulation.setups).toHaveLength(1);
  });
  it('blocks an undeclared one', () => {
    expect(() => gateway.update('pcb', (p) => p)).toThrow('has not declared write access');
  });
});

describe('routes', () => {
  it('round-trip', () => {
    const routes: Route[] = [
      { page: 'hub' },
      { page: 'projects' },
      { page: 'preferences' },
      { page: 'project', projectId: 'prj1' },
      ...STUDIO_IDS.flatMap((studio): Route[] => [
        { page: 'studio', studio, projectId: null },
        { page: 'studio', studio, projectId: 'prj1' },
      ]),
    ];
    for (const route of routes) {
      expect(parseRoute(routeHref(route))).toEqual(route);
      expect(routeHref(route)).toMatch(/^#[a-z0-9-]+$/);
    }
  });
  it('fall back to the Hub', () => {
    for (const hash of ['', '#', '#nonsense', '#p-', '#p-a-nope', '#studio-nope', '#p-a-firmware-x']) {
      expect(parseRoute(hash)).toEqual({ page: 'hub' });
    }
  });
});
