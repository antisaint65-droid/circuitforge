import { type Infer, int, object, oneOf, optional, str } from '../core/schema';

/**
 * Where a piece of engineering data came from, and whether anyone compared it
 * with the original. The two are separate: naming a datasheet does not mean
 * the figure was checked against it.
 */
export const provenanceSchema = object({
  basis: oneOf('manufacturer', 'third_party', 'user', 'estimated', 'unknown'),
  /** Title and number of the document: "SN74HC00 datasheet, SCLS181H". */
  document: optional(str),
  url: optional(str),
  manufacturer: optional(str),
  /** Page, section or table. */
  location: optional(str),
  enteredBy: optional(str),
  enteredAt: optional(int),
  note: optional(str),
  /** Present only when the value was compared with the document. */
  check: optional(
    object({
      by: str,
      at: int,
      /** `software` read the document; no person has confirmed it. */
      method: oneOf('person', 'software'),
      /** `elsewhere` arrived in a file. It is that file's claim, not something this library saw. */
      where: oneOf('here', 'elsewhere'),
    }),
  ),
});
export type Provenance = Infer<typeof provenanceSchema>;

export type Trust =
  | 'verified'
  | 'software_read'
  | 'claimed_verified'
  | 'manufacturer_unchecked'
  | 'third_party'
  | 'user'
  | 'estimated'
  | 'unknown';

/** The only place that decides what may be called manufacturer-verified. */
export function trustOf(source: Provenance | undefined): Trust {
  if (!source) return 'unknown';
  if (source.basis !== 'manufacturer') return source.basis;
  const { check } = source;
  if (!check || !source.document?.trim() || !source.location?.trim() || !check.by.trim()) return 'manufacturer_unchecked';
  if (check.where === 'elsewhere') return 'claimed_verified';
  return check.method === 'person' ? 'verified' : 'software_read';
}

export const TRUST_WORDS: Record<Trust, { short: string; long: string }> = {
  verified: { short: 'Manufacturer-verified', long: 'A person compared this with the manufacturer document named here.' },
  software_read: { short: 'Read from the datasheet', long: 'Software read this from the manufacturer document. No person has confirmed it.' },
  claimed_verified: { short: 'Verified, says the file', long: 'The imported file says it was verified. It has not been checked in this library.' },
  manufacturer_unchecked: { short: 'Manufacturer data, not checked', long: 'Attributed to the manufacturer, but no check against a named page is recorded.' },
  third_party: { short: 'Third-party data', long: 'Came from someone other than the manufacturer. Compare it with the datasheet.' },
  user: { short: 'Entered by you', long: 'Typed in by a user, with no source confirmed.' },
  estimated: { short: 'Estimate', long: 'Calculated or guessed, not measured or published.' },
  unknown: { short: 'Source unknown', long: 'Nothing says where this came from.' },
};
