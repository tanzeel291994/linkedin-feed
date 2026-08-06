#!/usr/bin/env node
/**
 * Does the Anthropic SDK actually work in a browser bundle?
 *
 * Vite warns that `node:fs`/`node:path` were externalized for the SDK's
 * credential-resolution code. Those stubs *throw when touched*, so the warning
 * is only harmless if that code never runs when an explicit apiKey is passed.
 * This checks it for real instead of assuming: construct the client, issue a
 * request against a local stub server, and confirm a response comes back.
 */
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import * as esbuild from 'esbuild';
import puppeteer from 'puppeteer-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = 34623;

const SRC = `
import Anthropic from '@anthropic-ai/sdk';

window.check = async () => {
  const out = [];
  let client;
  try {
    client = new Anthropic({
      apiKey: 'sk-ant-test-key',
      dangerouslyAllowBrowser: true,
      // The SDK appends /v1/messages itself.
      baseURL: location.origin,
      maxRetries: 0,
    });
    out.push(['client constructs with an explicit key', true, '']);
  } catch (e) {
    out.push(['client constructs with an explicit key', false, e.message]);
    return out;
  }

  try {
    const res = await client.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 64,
      system: [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'hi' }],
      output_config: { format: { type: 'json_schema', schema: { type: 'object', properties: {}, additionalProperties: false } } },
    });
    const text = res.content.find((b) => b.type === 'text')?.text ?? '';
    out.push(['messages.create round-trips from the browser', text === '{"ok":true}', text]);
    out.push(['usage is readable for cost estimates',
      res.usage.input_tokens === 11 && res.usage.output_tokens === 5,
      res.usage.input_tokens + '/' + res.usage.output_tokens]);
  } catch (e) {
    out.push(['messages.create round-trips from the browser', false, e.message]);
  }
  return out;
};
`;

/**
 * Reproduces Vite's `__vite-browser-external` shim: a module that throws the
 * moment anything reads from it. That is what makes this a real test — if the
 * SDK's credential chain touches `node:fs` at runtime, the request fails here
 * exactly as it would in the shipped extension.
 */
const viteStyleNodeStub = {
  name: 'vite-style-node-stub',
  setup(build) {
    build.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: 'node-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'node-stub' }, (args) => ({
      contents: `export default new Proxy({}, {
        get(_, key) {
          if (key !== '__esModule' && key !== 'then' && typeof key !== 'symbol') {
            throw new Error('Module "${args.path}" has been externalized for browser compatibility.');
          }
        }
      });`,
      loader: 'js',
    }));
  },
};

const js = (
  await esbuild.build({
    stdin: { contents: SRC, resolveDir: root, loader: 'js' },
    bundle: true,
    format: 'esm',
    // Same resolution Vite uses for the extension bundle.
    platform: 'browser',
    conditions: ['browser', 'import'],
    target: 'chrome116',
    write: false,
    plugins: [viteStyleNodeStub],
  })
).outputFiles[0].text;

let sawHeaders = null;
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><meta charset=utf-8><script type="module" src="/app.js"></script>');
    return;
  }
  if (path === '/app.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(js);
    return;
  }
  if (path === '/v1/messages') {
    sawHeaders = req.headers;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': '*',
      });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(
      JSON.stringify({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-4-5',
        content: [{ type: 'text', text: '{"ok":true}' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 11, output_tokens: 5, cache_read_input_tokens: 0 },
      }),
    );
    return;
  }
  res.writeHead(204);
  res.end();
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await puppeteer.launch({
  executablePath:
    process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--no-first-run', '--window-position=-3000,-3000'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.check !== undefined', { timeout: 30_000 });

const results = await page.evaluate(() => window.check());
let failures = 0;
for (const [name, ok, detail] of results) {
  if (!ok) failures++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// The CORS opt-in header is what makes a browser-origin request legal at all.
const cors = sawHeaders?.['anthropic-dangerous-direct-browser-access'] === 'true';
if (!cors) failures++;
console.log(`  ${cors ? '✓' : '✗'} sends anthropic-dangerous-direct-browser-access`);
const key = sawHeaders?.['x-api-key'] === 'sk-ant-test-key';
if (!key) failures++;
console.log(`  ${key ? '✓' : '✗'} sends the user's key as x-api-key`);

for (const e of errors) console.log(`  [page error] ${e}`);

await browser.close();
server.close();
console.log(failures === 0 ? '\n✓ SDK works in the browser bundle\n' : `\n✗ ${failures} failed\n`);
process.exit(failures === 0 ? 0 : 1);
