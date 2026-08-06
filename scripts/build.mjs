#!/usr/bin/env node
/**
 * One build, three output shapes:
 *   1. Vite  -> extension pages + offscreen document (HTML, hashed assets)
 *   2. esbuild -> content script (IIFE) and service worker (ESM), stable names
 *   3. copy  -> manifest, icons, DuckDB wasm + worker
 *
 * DuckDB's wasm and worker are copied out of node_modules rather than loaded
 * from a CDN: MV3 forbids remote code, and the whole point of this extension is
 * that nothing leaves the machine.
 */
import { build as viteBuild } from 'vite';
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { rm, mkdir, cp, readFile, writeFile, readdir } from 'node:fs/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
/**
 * `--test` emits a build into dist-test/ whose content script also matches
 * localhost, so the end-to-end suite can drive the real capture pipeline
 * against a fixture page instead of against linkedin.com.
 */
const testBuild = process.argv.includes('--test');
const dist = join(root, testBuild ? 'dist-test' : 'dist');

const DUCKDB_ASSETS = [
  ['@duckdb/duckdb-wasm/dist/duckdb-eh.wasm', 'duckdb/duckdb-eh.wasm'],
  ['@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js', 'duckdb/duckdb-browser-eh.worker.js'],
];

/** @type {esbuild.BuildOptions} */
const shared = {
  bundle: true,
  target: 'chrome116',
  sourcemap: true,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
  alias: { '@': join(root, 'src') },
};

async function writeManifest() {
  const manifest = JSON.parse(await readFile(join(root, 'src/manifest.json'), 'utf8'));
  if (testBuild) {
    manifest.name = 'Feed Organizer (test build)';
    manifest.content_scripts[0].matches.push('http://localhost/*', 'http://127.0.0.1/*');
  }
  await writeFile(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

async function copyStaticAssets() {
  await writeManifest();
  await cp(join(root, 'src/icons'), join(dist, 'icons'), { recursive: true });
  for (const [from, to] of DUCKDB_ASSETS) {
    await cp(join(root, 'node_modules', from), join(dist, to));
  }
}

/**
 * Vite emits <script type="module" crossorigin src="/assets/..."> with absolute
 * paths. Under chrome-extension:// an absolute path resolves against the
 * extension root, which happens to be correct — but the crossorigin attribute
 * makes Chrome fetch the module in CORS mode and fail. Strip it.
 */
async function fixupHtml(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) await fixupHtml(p);
    else if (entry.name.endsWith('.html')) {
      const html = await readFile(p, 'utf8');
      await writeFile(p, html.replaceAll(' crossorigin', ''));
    }
  }
}

async function buildOnce() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  await viteBuild({ configFile: join(root, 'vite.config.ts'), build: { outDir: dist } });
  await fixupHtml(dist);

  await esbuild.build({
    ...shared,
    entryPoints: [join(root, 'src/content/index.ts')],
    outfile: join(dist, 'content.js'),
    format: 'iife',
  });

  await esbuild.build({
    ...shared,
    entryPoints: [join(root, 'src/background/service-worker.ts')],
    outfile: join(dist, 'service-worker.js'),
    format: 'esm',
  });

  await copyStaticAssets();
  console.log(`\n✓ extension built -> ${dist}`);
}

await buildOnce();

if (watch) {
  const { watch: fsWatch } = await import('node:fs');
  let timer = null;
  let building = false;
  fsWatch(join(root, 'src'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (building) return;
      building = true;
      try {
        await buildOnce();
      } catch (err) {
        console.error('build failed:', err.message);
      } finally {
        building = false;
      }
    }, 150);
  });
  console.log('watching src/ for changes…');
}
