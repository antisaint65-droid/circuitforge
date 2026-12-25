const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/**
 * Collision-resistant id made only of [a-z0-9], so it is safe in URLs, file
 * names and routes. 16 base-36 characters carry about 82 bits.
 */
export function newId(prefix = ''): string {
  let id = prefix;
  while (id.length < prefix.length + 16) {
    for (const byte of crypto.getRandomValues(new Uint8Array(24))) {
      // 252 is the largest multiple of 36 below 256; skipping the rest avoids bias.
      if (byte < 252 && id.length < prefix.length + 16) id += ALPHABET[byte % 36];
    }
  }
  return id;
}
