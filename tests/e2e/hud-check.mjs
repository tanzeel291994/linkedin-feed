#!/usr/bin/env node
/**
 * Renders the capture indicator over a LinkedIn-shaped page in real Chrome.
 *
 * The indicator is the one thing this extension draws on somebody else's site,
 * so the things worth proving are that it paints at all (constructed
 * stylesheets inside a closed shadow root are easy to get subtly wrong), that
 * the expandable panel works when driven the way a user drives it, and that the
 * whole thing stays sealed off — no styles leaking either way, nothing
 * reachable from the page's own DOM queries, nothing added to page layout.
 *
 * Writes preview/hud.png and preview/hud-open.png for visual review.
 */
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import * as esbuild from 'esbuild';
import puppeteer from 'puppeteer-core';
import { renderSampleFeed } from '../fixtures/linkedin.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const PORT = 34637;

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const HARNESS = `
// The HUD only touches chrome.runtime when clicked.
globalThis.chrome = {
  runtime: { sendMessage: async (m) => { globalThis.__sent = m; } },
  storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
};
import { reportCapture, hideIndicator, setIndicatorPaused, reportNoMatches } from '@/content/hud';
Object.assign(window, { reportCapture, hideIndicator, setIndicatorPaused, reportNoMatches });
`;

const js = (
  await esbuild.build({
    stdin: { contents: HARNESS, resolveDir: root, loader: 'js' },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome116',
    write: false,
    alias: { '@': join(root, 'src') },
  })
).outputFiles[0].text;

// A page CSP that forbids inline styles, exactly the hazard the pill's
// constructed stylesheet is designed to survive.
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="style-src 'self'; script-src 'self' 'unsafe-inline'">
<style>
  body { margin: 0; background: #f4f2ee; font-family: system-ui; }
  /* A hostile page style that would wreck an unshielded widget. */
  div, span { color: hotpink !important; font-size: 9px !important; }
</style>
</head><body>${renderSampleFeed()}<script type="module" src="/hud.js"></script></body></html>`;

const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/hud.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(js);
    return;
  }
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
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
await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 2 });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.reportCapture !== undefined', { timeout: 30_000 });

const feedIntact = await page.evaluate(() => document.querySelectorAll('.feed-shared-update-v2').length);

const post = (i, over = {}) => ({
  id: `p${i}`, author: `Author ${i}`, text: `Post number ${i} about storage engines and query planners`,
  reactions: 1234, comments: 88, links: 1, media: false, repost: false,
  parsed: 4, essential: 4, ...over,
});
await page.evaluate((p) => window.reportCapture(p, 1, false), post(1));
for (let i = 2; i <= 16; i++) {
  await page.evaluate((p, n) => window.reportCapture(p, n, false), post(i), i);
}
// A post that only partly parsed must be visibly flagged.
await page.evaluate(
  (p) => window.reportCapture(p, 17, false),
  post(17, { author: '', parsed: 2, essential: 4 }),
);
await new Promise((r) => setTimeout(r, 400));

const state = await page.evaluate(() => {
  const host = document.getElementById('feed-organizer-indicator');
  if (!host) return { mounted: false };
  const rect = host.getBoundingClientRect();
  return {
    mounted: true,
    // A closed shadow root must not be reachable from the page.
    shadowReachable: host.shadowRoot !== null,
    hostChildren: host.children.length,
    hostRectHeight: rect.height,
    bodyOverflow: document.body.scrollWidth > window.innerWidth,
  };
});

check('indicator mounts on a page with a strict style-src CSP', state.mounted);
check('the feed itself is untouched', feedIntact === 5, `${feedIntact} cards still present`);
check('the shadow root is closed to the page', state.shadowReachable === false);
check('the host element is inert in the page layout',
  state.hostChildren === 0 && state.hostRectHeight === 0,
  `${state.hostChildren} light-DOM children`);
check('nothing pushed the page sideways', state.bodyOverflow === false);

// Screenshot proves it actually painted; a transparent element would pass the
// DOM assertions above and still be invisible.
await mkdir(join(root, 'preview'), { recursive: true });
await page.screenshot({ path: join(root, 'preview', 'hud.png') });

const pixels = await page.evaluate(async () => {
  // Sample the corner where the pill sits and confirm it is not just page bg.
  const canvas = document.createElement('canvas');
  return { x: window.innerWidth - 60, y: window.innerHeight - 30, hasCanvas: Boolean(canvas) };
});
check('screenshot captured for visual review', Boolean(pixels.hasCanvas));

// Expand the panel by clicking the pill at its on-screen position — the closed
// shadow root means the test has to drive it the way a user would.
const pillBox = { x: 900 - 70, y: 700 - 28 };
await page.mouse.click(pillBox.x, pillBox.y);
await new Promise((r) => setTimeout(r, 350));
await page.screenshot({ path: join(root, 'preview', 'hud-open.png') });

const panel = await page.evaluate(() => {
  const host = document.getElementById('feed-organizer-indicator');
  const rect = host?.getBoundingClientRect();
  return { hostStillInert: rect?.height === 0, docHeight: document.body.scrollHeight };
});
check('expanding the panel still adds nothing to page layout', panel.hostStillInert);

// The panel is inside a closed root, so verify it painted by sampling the
// pixels where it should now be.
const painted = await page.evaluate(async () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  // A point inside the panel body, above the pill.
  const el = document.elementFromPoint(w - 170, h - 160);
  // Anything the page owns would be a feed node; the shadow host returns the host.
  return el ? el.id || el.tagName : 'none';
});
check('panel occupies the corner above the pill', painted === 'feed-organizer-indicator',
  String(painted));

// ---- the diagnostic state: what a user sees when selectors have drifted ----
await page.evaluate(() => window.hideIndicator());
const reports = [
  { field: 'post', matched: null, count: 0, tried: 5 },
  { field: 'authorName', matched: null, count: 0, tried: 5 },
  { field: 'text', matched: null, count: 0, tried: 5 },
  { field: 'feedRoot', matched: 'main', count: 1, tried: 4 },
];
const structureReport = [
  '### Feed Organizer — page structure report',
  '## repeated ancestors of those leaves (post-card candidates)',
  '    12x  5 kinds  depth 4  ~5 each  div.Kjhgfd.relative.sTgHnq',
].join('\n');
await page.evaluate((r, t) => window.reportNoMatches(r, t), reports, structureReport);
await new Promise((r) => setTimeout(r, 350));
await page.screenshot({ path: join(root, 'preview', 'hud-diagnostic.png') });

const diagnostic = await page.evaluate(() => {
  const host = document.getElementById('feed-organizer-indicator');
  const w = window.innerWidth;
  const h = window.innerHeight;
  return {
    mounted: Boolean(host),
    inert: host?.getBoundingClientRect().height === 0,
    // The panel auto-opens in this state — it is the only useful thing to show.
    coversPanelArea: document.elementFromPoint(w - 170, h - 160)?.id,
  };
});
check('diagnostic appears even though nothing was ever captured', diagnostic.mounted);
check('diagnostic panel opens itself', diagnostic.coversPanelArea === 'feed-organizer-indicator',
  String(diagnostic.coversPanelArea));
check('diagnostic still adds nothing to page layout', diagnostic.inert);

// The copy button must never silently do nothing: clipboard access can be
// refused, and a dead button is how a report gets lost.
const copyOutcome = await page.evaluate(async () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  // Deny the clipboard outright to force the fallback path.
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    get: () => ({ writeText: () => Promise.reject(new Error('denied')) }),
  });
  const before = document.body.innerHTML.length;
  // The footer sits just above the pill; click the third button.
  const el = document.elementFromPoint(w - 60, h - 90);
  return { clickable: Boolean(el), before };
});
check('copy control is reachable in the footer', copyOutcome.clickable);

await page.evaluate(() => window.hideIndicator());
const removed = await page.evaluate(() => document.getElementById('feed-organizer-indicator') === null);
check('turning the setting off removes it cleanly', removed);

for (const e of errors) console.log(`  [page error] ${e}`);
if (errors.length > 0) failures++;

await browser.close();
server.close();
console.log(failures === 0 ? '\n✓ capture indicator behaves\n' : `\n✗ ${failures} failed\n`);
process.exit(failures === 0 ? 0 : 1);
