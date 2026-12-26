/** Names of buses. "D[0..7]" is a row of nets, "USB{DP DM}" a group of named ones. */
export interface BusMember {
  /** The net this stands for on its own sheet. */
  name: string;
  /** What pairs it with a member of another bus: its place in a row, counted from the lowest number, or its name in a group. */
  key: string;
}
const ROW = /^([^[\]\s]*)\[(\d+)\.\.(\d+)\]([+\-PN]?)$/;
const MOST = 4096;

/** `{` also starts overbars and escaped characters, which are not groups. */
function groupOf(text: string): { prefix: string; inside: string } | null {
  if (!text.endsWith('}')) return null;
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === '}') depth++;
    else if (text[i] === '{' && --depth === 0) {
      const [prefix, inside] = [text.slice(0, i), text.slice(i + 1, -1)];
      return /[~^_]$/.test(prefix) || /^(slash|backslash|lt|gt|colon|dblquote|quote|brace|space|return|tab|bar)$/.test(inside) ? null : { prefix, inside };
    }
  }
  return null;
}

/** The members, or null when this names one net. `aliases` are the project's own bus names. */
export function busMembers(text: string, aliases: ReadonlyMap<string, readonly string[]>, depth = 0): BusMember[] | null {
  const row = ROW.exec(text);
  if (row) {
    const [, prefix, a, b, suffix] = row as unknown as [string, string, string, string, string];
    const [low, high] = [Math.min(Number(a), Number(b)), Math.max(Number(a), Number(b))];
    if (high - low >= MOST) return null;
    return Array.from({ length: high - low + 1 }, (_, i) => ({ name: `${prefix}${low + i}${suffix}`, key: String(i) }));
  }
  const group = groupOf(text);
  if (!group || depth > 4) return null;
  const before = group.prefix ? `${group.prefix}.` : '';
  const words = group.inside.split(/[\s,]+/).filter(Boolean).flatMap((word) => aliases.get(word) ?? [word]);
  const members = words.flatMap((word) => busMembers(word, aliases, depth + 1)?.map((m) => ({ name: before + m.name, key: m.name })) ?? [{ name: before + word, key: word }]);
  return members.length > MOST ? null : members;
}
