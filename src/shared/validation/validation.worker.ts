import type { ProjectDocument } from '../project/model';
import { serveRpc } from '../workers/rpc';
import { checkInSteps } from './engine';

serveRpc(globalThis as unknown as Worker, {
  validate(doc: ProjectDocument, progress) {
    // This copy is the worker's own. Frozen, the rules can share what they look up in it.
    const steps = checkInSteps(Object.freeze(doc));
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      // Null after a rule with nothing to show: a sign of life, which is how the page knows that this still works.
      progress(step.value);
    }
  },
});
