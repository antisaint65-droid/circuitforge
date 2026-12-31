import { serveEngine } from '../simulation/host';
import { confine } from '../workers/confine';
import { syntheticEngine } from './synthetic';

serveEngine(globalThis as unknown as Worker, async () => {
  confine();
  return syntheticEngine;
});
