import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

/** The comparison with the real KiCad. It needs what scripts/kicad-check.sh prepares, so ordinary test runs leave it out. */
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { environment: 'node', include: ['tests/kicad/**/*.test.ts'], testTimeout: 600_000 },
});
