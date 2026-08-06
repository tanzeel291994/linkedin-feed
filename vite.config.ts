import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const page = (...p: string[]) => resolve(here, 'src', ...p);

/**
 * Builds only the HTML surfaces (extension pages + the offscreen document).
 * The content script and service worker are built separately by scripts/build.mjs
 * because they need stable, unhashed filenames and non-ESM output formats.
 */
export default defineConfig({
  root: resolve(here, 'src'),
  plugins: [react()],
  resolve: {
    alias: { '@': resolve(here, 'src') },
  },
  build: {
    outDir: resolve(here, 'dist'),
    emptyOutDir: false,
    target: 'chrome116',
    sourcemap: true,
    // Extension pages load over chrome-extension://, so nothing benefits from
    // inlining assets as data: URIs — and the CSP is friendlier to real files.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        topics: page('pages', 'topics', 'index.html'),
        digest: page('pages', 'digest', 'index.html'),
        archive: page('pages', 'archive', 'index.html'),
        settings: page('pages', 'settings', 'index.html'),
        offscreen: page('offscreen', 'index.html'),
      },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
