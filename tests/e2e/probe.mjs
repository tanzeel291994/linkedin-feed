#!/usr/bin/env node
/** Focused probe: does a DuckDB-WASM OPFS database actually persist? */
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const PORT = 34599;

const PROBE = `
import * as duckdb from '@duckdb/duckdb-wasm';

async function listOpfs() {
  const out = [];
  const dir = await navigator.storage.getDirectory();
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === 'file') out.push(\`\${name}=\${(await handle.getFile()).size}\`);
    else out.push(name + '/');
  }
  return out;
}

window.probe = async (mode) => {
  const log = [];
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: '/duckdb-mvp.wasm', mainWorker: '/duckdb-browser-mvp.worker.js' },
    eh:  { mainModule: '/duckdb-eh.wasm',  mainWorker: '/duckdb-browser-eh.worker.js' },
  });
  log.push('bundle=' + bundle.mainModule);
  const worker = new Worker(bundle.mainWorker);
  const db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker ?? null);
  await db.open({ path: 'opfs://probe.db', accessMode: duckdb.DuckDBAccessMode.READ_WRITE });
  const conn = await db.connect();

  if (mode === 'write') {
    await conn.query('CREATE TABLE IF NOT EXISTS t (id INTEGER, name VARCHAR)');
    await conn.query("INSERT INTO t VALUES (1, 'alpha'), (2, 'beta')");
    log.push('opfs before checkpoint: ' + JSON.stringify(await listOpfs()));
    await conn.query('CHECKPOINT');
    log.push('opfs after checkpoint: ' + JSON.stringify(await listOpfs()));
    await db.flushFiles();
    log.push('opfs after flushFiles: ' + JSON.stringify(await listOpfs()));
    await conn.close();
    await db.terminate();
    log.push('opfs after terminate: ' + JSON.stringify(await listOpfs()));
  } else {
    try {
      const rows = (await conn.query('SELECT * FROM t ORDER BY id')).toArray().map(r => r.toJSON ? r.toJSON() : r);
      log.push('rows=' + JSON.stringify(rows.map(r => [Number(r.id), r.name])));
    } catch (e) {
      log.push('read failed: ' + e.message);
    }
    log.push('opfs on read: ' + JSON.stringify(await listOpfs()));
  }
  return log;
};
`;

const PROBE_JS = (
  await esbuild.build({
    stdin: { contents: PROBE, resolveDir: root, loader: 'js' },
    bundle: true, format: 'esm', platform: 'browser', target: 'chrome116', write: false,
  })
).outputFiles[0].text;

const ASSETS = {
  '/duckdb-browser.mjs': join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser.mjs'),
  '/duckdb-eh.wasm': join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'),
  '/duckdb-mvp.wasm': join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'),
  '/duckdb-browser-eh.worker.js': join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js'),
  '/duckdb-browser-mvp.worker.js': join(root, 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js'),
};

const server = createServer(async (req, res) => {
  const p = (req.url ?? '/').split('?')[0];
  if (p === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><meta charset=utf-8><body><script type="module" src="/probe.js"></script>');
    return;
  }
  if (p === '/probe.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(PROBE_JS);
    return;
  }
  if (ASSETS[p]) {
    res.writeHead(200, {
      'content-type': p.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
    });
    res.end(await readFile(ASSETS[p]));
    return;
  }
  res.writeHead(204);
  res.end();
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const udd = await mkdtemp(join(tmpdir(), 'probe-'));
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

for (const mode of ['write', 'read']) {
  const browser = await puppeteer.launch({
    executablePath: chrome,
    userDataDir: udd,
    headless: 'new',
    args: ['--no-first-run', '--window-position=-3000,-3000'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction('window.probe !== undefined', { timeout: 30000 });
  console.log(`\n--- ${mode} ---`);
  for (const line of await page.evaluate((m) => window.probe(m), mode)) console.log('  ' + line);
  await browser.close();
}

server.close();
await rm(udd, { recursive: true, force: true });
