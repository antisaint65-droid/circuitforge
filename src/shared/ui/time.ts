const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const STEPS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
] as const;

export function timeAgo(then: number, now = Date.now()): string {
  const elapsed = then - now;
  if (Math.abs(elapsed) > 30 * 86_400_000) return new Date(then).toLocaleDateString();
  for (const [unit, size] of STEPS) {
    if (Math.abs(elapsed) >= size) return RELATIVE.format(Math.round(elapsed / size), unit);
  }
  return 'just now';
}
