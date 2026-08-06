#!/usr/bin/env node
/**
 * Renders the built extension pages in a real browser against canned data and
 * writes screenshots to preview/.
 *
 * Extension pages normally need `chrome.*`, which a plain http page doesn't
 * have — so this serves dist/ and injects a small shim that answers the same
 * message protocol the service worker would. It's a dev tool for eyeballing
 * layout without reloading the extension, and it catches "React didn't mount"
 * or "the stylesheet 404'd" instantly.
 *
 *   node scripts/preview.mjs            # screenshots, light + dark
 *   node scripts/preview.mjs --serve    # leave the server up to poke at
 */
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, extname } from 'node:path';
import puppeteer from 'puppeteer-core';
import * as esbuild from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const outDir = join(root, 'preview');
const serveOnly = process.argv.includes('--serve');
const PORT = 34611;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.map': 'application/json',
};

/** Canned archive, shaped exactly like what the offscreen document returns. */
const FIXTURE = `
const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const post = (o) => ({
  post_id: o.id, content_hash: 'h' + o.id, author_name: o.author,
  author_headline: o.headline || '', author_url: 'https://www.linkedin.com/in/x/',
  post_url: 'https://www.linkedin.com/feed/update/urn:li:activity:' + o.id + '/',
  text: o.text, links: o.links || [], media_present: !!o.media,
  reactions: o.reactions ?? null, comments_count: o.comments ?? null, reposts: null,
  posted_at_text: o.age || '3h', is_repost: !!o.repost, reposted_by: o.repost || '',
  captured_at: Date.now(), first_seen_at: Date.now() - 3600000, raw_html_snippet: '',
  bucket_label: o.bucket,
  analysis: o.scores ? {
    post_id: o.id, bucket_id: o.bucketId, dup_cluster_id: o.cluster,
    usefulness: o.scores[0], authenticity: o.scores[1], uniqueness: o.scores[2],
    claim_flags: o.claims || [], rationale: o.why || '',
    analyzed_at: Date.now(), model: 'claude-haiku-4-5',
  } : null,
});

const alice = post({
  id: '1', author: 'Alice Example', headline: 'Staff Engineer at Contoso',
  text: 'We migrated 40TB from Postgres to ClickHouse over six weeks.\\n\\nThree things that bit us:\\n1. Nullable columns cost more than we expected\\n2. Materialised views need an explicit ORDER BY\\n3. Backfill throughput plateaued at 180MB/s\\n\\nFull writeup: https://example.com/clickhouse-migration',
  links: ['https://example.com/clickhouse-migration'], reactions: 1234, comments: 88,
  bucket: 'Data infrastructure', bucketId: 'data-infra', cluster: 'story:clickhouse',
  scores: [9, 8, 9], why: 'Specific migration numbers from a real rollout',
  claims: ['40TB migrated in six weeks', 'backfill plateaued at 180MB/s'],
});
const bob = post({
  id: '2', author: 'Bob Reposter', headline: 'Engineering Manager', repost: 'Bob Reposter',
  text: 'Great writeup from Alice on the ClickHouse migration. Worth a read.',
  reactions: 12, comments: 1, age: '2h',
  bucket: 'Data infrastructure', bucketId: 'data-infra', cluster: 'story:clickhouse',
  scores: [4, 6, 2], why: 'Restates the original without adding anything',
});
const dan = post({
  id: '3', author: 'Dan Duplicate', headline: 'Data Platform Lead',
  text: 'Alice just published a great breakdown of moving 40TB from Postgres to ClickHouse.',
  reactions: 45, comments: 3, age: '1h',
  bucket: 'Data infrastructure', bucketId: 'data-infra', cluster: 'story:clickhouse',
  scores: [5, 7, 3], why: 'Adds one anecdote to a story already covered',
});
const eve = post({
  id: '4', author: 'Eve Researcher', headline: 'Distributed systems, ex-Jepsen',
  text: 'Spent the weekend re-running the linearizability suite against the new consensus layer. Two violations under partition, both in the leader-transfer path. Writeup and repro harness below.',
  links: ['https://example.com/repro'], reactions: 302, comments: 41, age: '6h',
  bucket: 'Distributed systems', bucketId: 'distsys', cluster: 'story:jepsen',
  scores: [9, 9, 8], why: 'First-hand results with a reproducible harness',
});
const carol = post({
  id: '5', author: 'Carol Commentator', headline: 'Founder | Speaker | Ex-BigCo',
  text: 'Agree?\\n\\n99% of engineers will ignore this.\\n\\nThe 1% who do not will win.\\n\\nComment "GROWTH" and I will send you my free guide.',
  reactions: 4200, comments: 610, age: '5h',
  bucket: 'Engagement bait', bucketId: 'bait', cluster: 'story:bait-1',
  scores: [1, 1, 1], why: 'Comment-farming with no content',
});

const cluster = (rep, dupes, score) => ({
  dup_cluster_id: rep.analysis.dup_cluster_id, bucket_id: rep.analysis.bucket_id,
  bucket_label: rep.bucket_label, representative: rep, duplicates: dupes, score,
});

const DIGEST = {
  day, post_count: 218, cluster_count: 41, duplicate_count: 177,
  worth_reading_count: 2, unanalyzed_count: 0,
  buckets: [
    { bucket_id: 'distsys', label: 'Distributed systems', description: 'Consensus, replication, failure testing',
      clusters: [cluster(eve, [], 9)] },
    { bucket_id: 'data-infra', label: 'Data infrastructure', description: 'Storage engines, query planners, migrations',
      clusters: [cluster(alice, [bob, dan], 9)] },
    { bucket_id: 'bait', label: 'Engagement bait', description: 'Posts optimised for replies rather than readers',
      clusters: [cluster(carol, [], 1)] },
  ],
};


// Topics are derived, not canned: the shim runs the *real* extractor over
// LinkedIn-shaped post text, so the preview shows what the algorithm actually
// produces rather than a hand-written wish list.
const ARCHIVE = [
  ['Mira Okonkwo', 'How to use graphs for agent memory. A hands-on guide using Neo4j and Graphiti. #AIAgents #RAG', 'saved', 3],
  ['Sanjay Raghavan', 'Anthropic wrote about a way to decrease RAG retrieval error rate by 67%. It is called Contextual Retrieval and it improves RAG pipelines a lot. #RAG', 'saved', 5],
  ['Arun Kelkar', 'I just built my own reasoning LLM using reinforcement fine-tuning. Full walkthrough of GRPO below. #LLM', 'saved', 40],
  ['Margot Lefevre', 'I partnered with Hugging Face to teach people how to fine-tune LLMs with GRPO. Free course. #LLM', 'saved', 60],
  ['Anton Bergqvist', 'My minimalist implementation from scratch of the GRPO reinforcement learning algorithm used to train DeepSeek R1.', 'saved', 90],
  ['Milan Vukovic', 'Running a local LLM on consumer hardware: quantisation, context length, and what actually fits in 24GB.', 'feed', 2],
  ['Elena Fischer', 'Applications are open for the AI safety fellowship. Twelve weeks, fully funded, remote. #Fellowships', 'feed', 1],
  ['Priya Raman', 'The Mozilla technology fellowship is accepting applications until March. Stipend plus travel. #Fellowships', 'feed', 4],
  ['Daniel Whitfield', 'Reminder that the OpenAI residency is a fellowship for people switching into ML from other fields. #Fellowships', 'feed', 9],
  ['Ana Costa', 'Notes from building an evals harness: golden sets beat vibes, and you need per-slice reporting.', 'feed', 2],
  ['Ana Costa', 'More on evals harness design — sampling strategy matters more than model choice.', 'feed', 6],
  ['Tomas Lindqvist', 'Vector databases keep converging. HNSW everywhere, and the differences are now operational.', 'feed', 3],
  ['Tomas Lindqvist', 'Benchmarking vector databases honestly: recall at fixed latency, not QPS at unbounded recall.', 'feed', 11],
  ['Yuki Tanaka', 'We cut metric cardinality by 90% and lost nothing that mattered. Here is the audit we ran.', 'feed', 8],
  ['Yuki Tanaka', 'Traces without spans are just logs with extra steps. Instrument the boundaries first.', 'feed', 14],
  ['Sam Oyelaran', 'We moved 40TB from Postgres to ClickHouse over six weeks. Backfill throughput plateaued at 180MB/s.', 'feed', 5],
  ['Sam Oyelaran', 'Postgres to ClickHouse, part two: nullable columns cost far more than we expected.', 'feed', 20],
  ['Rachel Adeyemi', 'Agree? 99% of engineers will ignore this. The 1% who do not will win. Comment GROWTH.', 'feed', 1],
  ['Rachel Adeyemi', 'Agree? Most people will scroll past this post. Do not be most people.', 'feed', 3],
  ['Ingrid Halvorsen', 'Prompt caching cut our latency in half. The trick is a stable prefix and a hot cache.', 'feed', 7],
];

const now = Date.now();
const ARCHIVE_POSTS = ARCHIVE.map(([author, text, src, daysAgo], i) => post({
  id: 'a' + i, author, text, headline: 'Engineer',
  reactions: 40 + i * 17, comments: i * 3,
}));
ARCHIVE_POSTS.forEach((p, i) => {
  p.source = ARCHIVE[i][2];
  p.first_seen_at = now - ARCHIVE[i][3] * 86400000;
  // Every third post has no permalink, which is the common case on the
  // server-driven feed — the preview has to show what that looks like.
  if (i % 3 === 1) p.post_url = '';
});

const RESPONSES = {
  init: { schema_version: 2, persisted: true },
  topics: __TOPICS__,
  days: [{ day, post_count: 218, analyzed_count: 218 },
         { day: new Date(Date.now() - 172800000).toISOString().slice(0, 10), post_count: 164, analyzed_count: 164 }],
  digest: DIGEST,
  stats: { total_posts: 4127, total_activity: 288, analyzed_posts: 4127,
           first_capture_at: Date.now() - 30 * 86400000, last_capture_at: Date.now() - 1200000,
           reseen_posts: 1613, linked_posts: 3982, db_bytes: 7_340_032 },
  buckets: [{ bucket_id: 'data-infra', label: 'Data infrastructure', description: '', created_by: 'llm', created_at: 0 },
            { bucket_id: 'distsys', label: 'Distributed systems', description: '', created_by: 'llm', created_at: 0 },
            { bucket_id: 'bait', label: 'Engagement bait', description: '', created_by: 'llm', created_at: 0 }],
  search: { rows: [eve, alice, dan, carol], total: 4 },
  pendingAnalysisCount: { count: 0 },
  recentActivity: [],
  exportAll: { json: '{}' },
};

const SETTINGS = {
  provider: 'anthropic', anthropic_api_key: 'sk-ant-preview', openai_api_key: '',
  model: 'claude-haiku-4-5', batch_size: 30, capture_enabled: true,
  keep_html_snippets: true, worth_reading_threshold: 7,
  last_organized_at: Date.now() - 5400000, auto_organize: false,
  profile_md: '# Profile\\n\\n## Who I am\\nBackend engineer working on data infrastructure. Currently rebuilding an ingest pipeline and hiring for a small platform team.\\n\\n## Interests\\n- Storage engines, query planners, and migration war stories\\n- Distributed systems correctness: consensus, partition testing, formal methods\\n- Concrete numbers from real production rollouts\\n\\n## Anti-interests\\n- Recruiter-voice hiring announcements\\n- "Agree?" engagement bait and comment-farming\\n- Conference photo dumps with no content\\n\\n## What a good post looks like to me\\nSomeone who did the thing, writing down what actually happened, including the parts that went badly. Specifics over lessons.',
};

// ?empty=1 previews a fresh install: nothing captured, so the digest shows the
// capture-status diagnostics instead of a day's reading.
if (new URLSearchParams(location.search).get('empty')) {
  RESPONSES.days = [];
  RESPONSES.digest = { day, post_count: 0, cluster_count: 0, duplicate_count: 0,
    worth_reading_count: 0, unanalyzed_count: 0, buckets: [] };
  RESPONSES.stats = { total_posts: 0, total_activity: 0, analyzed_posts: 0,
    first_capture_at: null, last_capture_at: null, reseen_posts: 0, linked_posts: 0, db_bytes: 0 };
  RESPONSES.search = { rows: [], total: 0 };
  RESPONSES.topics = { topics: [], total_posts: 0, total_saved: 0, new_posts: 0,
    first_capture_at: null, untopiced: 0, covered: 0 };
}

const override = new URLSearchParams(location.search).get('provider');
if (override) {
  SETTINGS.provider = override;
  if (override === 'ollama') SETTINGS.model = 'qwen2.5:7b';
}

globalThis.chrome = {
  runtime: {
    id: 'preview',
    getURL: (p) => '/' + p,
    sendMessage: async (msg) => {
      // Honest filtering: the drawer must show the posts that actually put the
      // topic there, or the screenshot proves nothing about the query.
      if (msg.kind === 'db' && msg.method === 'topicPosts') {
        const topic = RESPONSES.topics.topics.find((t) => t.topic_id === msg.params.topic_id);
        const ids = new Set(topic ? topic.post_ids : []);
        const rows = ARCHIVE_POSTS.filter((p) => ids.has(p.post_id));
        return { ok: true, data: { rows, total: rows.length } };
      }
      if (msg.kind === 'db') return { ok: true, data: RESPONSES[msg.method] ?? {} };
      if (msg.command === 'queue-depth') return { ok: true, data: { depth: 0 } };
      return { ok: true, data: {} };
    },
    onMessage: { addListener() {}, removeListener() {} },
    openOptionsPage() {},
  },
  storage: {
    local: {
      get: async () => ({ settings: SETTINGS }),
      set: async () => {},
      remove: async () => {},
    },
    onChanged: { addListener() {}, removeListener() {} },
  },
};
`;

/**
 * Bundled rather than imported directly: Node's TypeScript support needs
 * explicit file extensions on relative imports, which the rest of the codebase
 * (correctly) does not use.
 */
async function loadTopicModule() {
  const built = await esbuild.build({
    entryPoints: [join(root, 'src/common/topics.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
  });
  const code = built.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const { extractTopics, summariseTopics } = await loadTopicModule();

/**
 * The preview's topics come from the shipping extractor, run here in Node over
 * the same canned archive the page renders. Hand-written topic data would make
 * a screenshot that proves nothing about the algorithm.
 */
const PREVIEW_ARCHIVE = [
  ['Mira Okonkwo', 'How to use graphs for agent memory. A hands-on guide using Neo4j and Graphiti. #AIAgents #RAG', 'saved', 3],
  ['Sanjay Raghavan', 'Anthropic wrote about a way to decrease RAG retrieval error rate by 67%. It is called Contextual Retrieval and it improves RAG pipelines a lot. #RAG', 'saved', 5],
  ['Arun Kelkar', 'I just built my own reasoning LLM using reinforcement fine-tuning. Full walkthrough of GRPO below. #LLM', 'saved', 40],
  ['Margot Lefevre', 'I partnered with Hugging Face to teach people how to fine-tune LLMs with GRPO. Free course. #LLM', 'saved', 60],
  ['Anton Bergqvist', 'My minimalist implementation from scratch of the GRPO reinforcement learning algorithm used to train DeepSeek R1.', 'saved', 90],
  ['Milan Vukovic', 'Running a local LLM on consumer hardware: quantisation, context length, and what actually fits in 24GB.', 'feed', 2],
  ['Elena Fischer', 'Applications are open for the AI safety fellowship. Twelve weeks, fully funded, remote. #Fellowships', 'feed', 1],
  ['Priya Raman', 'The Mozilla technology fellowship is accepting applications until March. Stipend plus travel. #Fellowships', 'feed', 4],
  ['Daniel Whitfield', 'Reminder that the OpenAI residency is a fellowship for people switching into ML from other fields. #Fellowships', 'feed', 9],
  ['Ana Costa', 'Notes from building an evals harness: golden sets beat vibes, and you need per-slice reporting.', 'feed', 2],
  ['Ana Costa', 'More on evals harness design — sampling strategy matters more than model choice.', 'feed', 6],
  ['Tomas Lindqvist', 'Vector databases keep converging. HNSW everywhere, and the differences are now operational.', 'feed', 3],
  ['Tomas Lindqvist', 'Benchmarking vector databases honestly: recall at fixed latency, not QPS at unbounded recall.', 'feed', 11],
  ['Yuki Tanaka', 'We cut metric cardinality by 90% and lost nothing that mattered. Here is the audit we ran.', 'feed', 8],
  ['Yuki Tanaka', 'Traces without spans are just logs with extra steps. Instrument the boundaries first.', 'feed', 14],
  ['Sam Oyelaran', 'We moved 40TB from Postgres to ClickHouse over six weeks. Backfill throughput plateaued at 180MB/s.', 'feed', 5],
  ['Sam Oyelaran', 'Postgres to ClickHouse, part two: nullable columns cost far more than we expected.', 'feed', 20],
  ['Rachel Adeyemi', 'Agree? 99% of engineers will ignore this. The 1% who do not will win. Comment GROWTH.', 'feed', 1],
  ['Rachel Adeyemi', 'Agree? Most people will scroll past this post. Do not be most people.', 'feed', 3],
  ['Ingrid Halvorsen', 'Prompt caching cut our latency in half. The trick is a stable prefix and a hot cache.', 'feed', 7],
];

const NOW = Date.now();
const TOPIC_ROWS = PREVIEW_ARCHIVE.map(([author, text, source, daysAgo], i) => ({
  post_id: 'a' + i,
  text,
  author_name: author,
  first_seen_at: NOW - daysAgo * 86400000,
  source,
  bucket_label: null,
}));
const TOPICS = summariseTopics(
  TOPIC_ROWS,
  extractTopics(TOPIC_ROWS.map((r) => ({ post_id: r.post_id, text: r.text })), { limit: 60 }),
  NOW,
);
console.log(`  topics derived: ${TOPICS.topics.map((t) => `${t.label}(${t.post_count})`).join(', ')}`);

const server = createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/chrome-shim.js') {
    res.writeHead(200, { 'content-type': MIME['.js'] });
    res.end(FIXTURE.replace('__TOPICS__', JSON.stringify(TOPICS)));
    return;
  }
  if (path === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  try {
    const file = join(dist, path);
    let body = await readFile(file);
    if (path.endsWith('.html')) {
      // The shim must exist before the page's module script evaluates.
      body = Buffer.from(
        body.toString().replace('<head>', '<head>\n    <script src="/chrome-shim.js"></script>'),
      );
    }
    res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
const ACTIONS = {
  // The drawer only exists after a click, and it is where a topic actually pays
  // off — a screenshot record that never opens one proves nothing.
  topic: async (tab) => {
    await tab.evaluate(() => document.querySelector('.topic')?.click());
    await new Promise((r) => setTimeout(r, 400));
  },
};

const PAGES = [
  'topics',
  'topics#topic',
  'topics?empty=1',
  'digest',
  'digest?empty=1',
  'archive',
  'settings',
  'settings?provider=ollama',
];

await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

if (serveOnly) {
  console.log(`Preview server: http://127.0.0.1:${PORT}/pages/digest/index.html`);
} else {
  await mkdir(outDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath:
      process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: 'new',
    args: ['--no-first-run', '--window-position=-3000,-3000', '--force-device-scale-factor=2'],
  });
  for (const scheme of ['light', 'dark']) {
    for (const page of PAGES) {
      const tab = await browser.newPage();
      const errors = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      tab.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await tab.setViewport({ width: 1000, height: 1100, deviceScaleFactor: 2 });
      await tab.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
      const [pathPart, action] = page.split('#');
      const [name, query] = pathPart.split('?');
      await tab.goto(
        `http://127.0.0.1:${PORT}/pages/${name}/index.html${query ? `?${query}` : ''}`,
        { waitUntil: 'networkidle0' },
      );
      await new Promise((r) => setTimeout(r, 700));
      if (action) await ACTIONS[action](tab);
      const mounted = await tab.evaluate(() => document.getElementById('root')?.childElementCount);
      const slug = page.replace(/[?=#]/g, '-');
      await tab.screenshot({ path: join(outDir, `${slug}-${scheme}.png`), fullPage: true });
      console.log(
        `  ${mounted ? '✓' : '✗'} ${slug}-${scheme}${errors.length ? ` — errors: ${errors.slice(0, 2).join(' | ')}` : ''}`,
      );
      await tab.close();
    }
  }
  await browser.close();
  server.close();
  console.log(`\nScreenshots -> ${outDir}`);
}
