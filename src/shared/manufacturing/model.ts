import { type Infer, int, list, object, oneOf, optional, positiveInt, str } from '../core/schema';

/** One intended production run. It records what was asked for; it does not generate files yet. */
export const manufacturingJobSchema = object({
  id: str,
  createdAt: int,
  updatedAt: int,
  name: str,
  /** `blocked` means checks found errors. No status vouches for the board. */
  status: oneOf('draft', 'blocked', 'exported'),
  /** The saved revision the job describes. Later edits do not change it. */
  projectRevision: int,
  outputs: list(oneOf('gerber', 'drill', 'pick_and_place', 'bill_of_materials', 'step')),
  boardQuantity: positiveInt,
  finish: oneOf('hasl', 'lead_free_hasl', 'enig'),
  notes: optional(str),
});
export type ManufacturingJob = Infer<typeof manufacturingJobSchema>;

export const manufacturingSchema = object({ jobs: list(manufacturingJobSchema) });
export type Manufacturing = Infer<typeof manufacturingSchema>;
