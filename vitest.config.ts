import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: { '@': resolve(here, 'src') },
  },
  test: {
    // The parser reads real DOM APIs, so the unit tests need a DOM.
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts'],
    globals: false,
  },
});
