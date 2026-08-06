#!/usr/bin/env node
/**
 * End-to-end verification of the storage engine in a real browser.
 *
 * Unit tests cover the pure logic. What they cannot answer is whether
 * DuckDB-WASM instantiates from locally-served assets, whether OPFS actually
 * persists across a browser restart, and whether the SQL in dao.ts is correct.
 * This runs the shipping `duck.ts`/`dao.ts` in Chrome against a real
 * OPFS-backed database, twice, on the same profile and the same origin —
 * OPFS is keyed by origin, so the port is pinned rather than ephemeral.
 *
 * Scope note: this does not exercise `chrome.offscreen` or the service-worker
 * message router, because Chrome 137+ refuses to load unpacked extensions under
 * automation. Those layers are covered by types and review only.
 */
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import * as esbuild from 'esbuild';
import puppeteer from 'puppeteer-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

/** Pinned: OPFS is scoped to the origin, and the origin includes the port. */
const BASE_PORT = 34517;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

async function findChrome() {
  for (const path of CHROME_CANDIDATES) {
    try {
      await readFile(path);
      return path;
    } catch {
      /* keep looking */
    }
  }
  throw new Error('No Chrome or Chromium found. Set CHROME_PATH.');
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>harness</title></head>
<body><script type="module" src="/harness.js"></script></body></html>`;

/**
 * The Anthropic SDK reaches for `node:fs` when resolving credentials outside a
 * browser. Vite maps those away via the `browser` condition; esbuild needs to be
 * told. They sit on a code path the harness never runs, so an empty module is
 * the honest stub.
 */
const stubNodeBuiltins = {
  name: 'stub-node-builtins',
  setup(build) {
    build.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: 'node-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'node-stub' }, () => ({
      contents: 'export default {};',
      loader: 'js',
    }));
  },
};

async function bundleHarness() {
  const result = await esbuild.build({
    entryPoints: [join(here, 'harness.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome116',
    write: false,
    alias: { '@': join(root, 'src') },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [stubNodeBuiltins],
  });
  return result.outputFiles[0].text;
}

async function startServer(harnessJs) {
  const assets = new Map([
    ['/duckdb/duckdb-eh.wasm', join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm')],
    ['/duckdb/duckdb-mvp.wasm', join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm')],
    [
      '/duckdb/duckdb-browser-eh.worker.js',
      join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js'),
    ],
    [
      '/duckdb/duckdb-browser-mvp.worker.js',
      join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js'),
    ],
  ]);

  const server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/' || path === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
      return;
    }
    if (path === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (path === '/harness.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(harnessJs);
      return;
    }
    const asset = assets.get(path);
    if (asset) {
      res.writeHead(200, {
        'content-type': path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      });
      res.end(await readFile(asset));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  for (let port = BASE_PORT; port < BASE_PORT + 20; port++) {
    const bound = await new Promise((ok) => {
      server.once('error', () => ok(false));
      server.listen(port, '127.0.0.1', () => ok(true));
    });
    if (bound) return { server, port };
  }
  throw new Error('Could not bind a port for the harness server.');
}

async function launch(chromePath, userDataDir) {
  return puppeteer.launch({
    executablePath: chromePath,
    userDataDir,
    headless: process.env.E2E_HEADFUL ? false : 'new',
    args: ['--no-first-run', '--no-default-browser-check', '--window-position=-3000,-3000'],
  });
}

async function runPhase(chromePath, userDataDir, url, phase, arg) {
  const browser = await launch(chromePath, userDataDir);
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('window.harness !== undefined', { timeout: 60_000 });

    const checks = await page.evaluate(
      async (name, argument) => window.harness.run(name, argument),
      phase,
      arg,
    );

    const sampleSize = await page.evaluate(() => window.harness.sampleSize);
    return { checks, pageErrors, sampleSize };
  } finally {
    await browser.close();
  }
}

async function main() {
  const chromePath = await findChrome();
  const harnessJs = await bundleHarness();
  const { server, port } = await startServer(harnessJs);
  const url = `http://127.0.0.1:${port}/`;
  const userDataDir = await mkdtemp(join(tmpdir(), 'feedorg-e2e-'));

  console.log(`\nChrome:  ${chromePath}`);
  console.log(`Harness: ${url}`);
  console.log(`Profile: ${userDataDir}\n`);

  let failures = 0;
  let total = 0;

  function report(checks) {
    for (const c of checks) {
      total++;
      if (!c.ok) failures++;
      console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
    }
  }

  try {
    console.log('Session 1 — create, ingest, query');
    const first = await runPhase(chromePath, userDataDir, url, 'phaseWrite');
    report(first.checks);
    for (const err of first.pageErrors) console.log(`  [page error] ${err}`);

    console.log('\nSession 2 — relaunch Chrome on the same profile');
    // A fresh page load means a fresh module, so these are only phaseRead's
    // checks — the whole point of the restart.
    const second = await runPhase(chromePath, userDataDir, url, 'phaseRead', first.sampleSize);
    if (second.checks.length === 0) {
      throw new Error('Session 2 reported no checks — the persistence phase did not run.');
    }
    report(second.checks);
    for (const err of second.pageErrors) console.log(`  [page error] ${err}`);
  } finally {
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log(
    `\n${failures === 0 ? `✓ ${total} end-to-end checks passed` : `✗ ${failures} of ${total} end-to-end checks failed`}\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nE2E run failed:', err);
  process.exit(1);
});
