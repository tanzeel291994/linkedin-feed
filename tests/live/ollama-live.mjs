#!/usr/bin/env node
/**
 * Live check against a real Ollama server.
 *
 * Everything else about the Ollama backend is tested with a stubbed fetch,
 * which proves the wiring but says nothing about the only question that
 * matters: can a small local model actually do this job — return schema-valid
 * JSON, one verdict per post, with scores in range and duplicates clustered?
 *
 * Skips cleanly when no server is running, so it can sit in the test script.
 *
 *   npm run test:ollama
 *   OLLAMA_MODEL=gemma3:4b npm run test:ollama
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import * as esbuild from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASE_URL = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434';

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// Bundle the real source so this exercises the shipping provider and prompt.
const outDir = await mkdtemp(join(tmpdir(), 'ollama-live-'));
const entry = join(outDir, 'entry.mjs');
await writeFile(
  entry,
  `export { OllamaProvider, listOllamaModels } from '@/llm/ollama';
   export { ORGANIZE_SCHEMA, buildOrganizeSystemPrompt, buildOrganizeUserPrompt } from '@/llm/prompts';
   export { mapOrganizeResponse } from '@/llm/organize';`,
);
const bundle = join(outDir, 'bundle.mjs');
await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  alias: { '@': join(root, 'src') },
});

const {
  OllamaProvider, listOllamaModels, ORGANIZE_SCHEMA,
  buildOrganizeSystemPrompt, buildOrganizeUserPrompt, mapOrganizeResponse,
} = await import(bundle);
const { SAMPLE_POSTS } = await import('../fixtures/linkedin.mjs');

let installed;
try {
  installed = await listOllamaModels(BASE_URL);
} catch (err) {
  console.log(`\n⊘ Skipping live Ollama check — ${err.message}\n`);
  await rm(outDir, { recursive: true, force: true });
  process.exit(0);
}
if (installed.length === 0) {
  console.log('\n⊘ Skipping live Ollama check — no models installed.\n');
  await rm(outDir, { recursive: true, force: true });
  process.exit(0);
}

// Default to the biggest installed model: this task rewards capability, and a
// 3B is a much weaker showing than a 7B. Override with OLLAMA_MODEL.
const model =
  process.env.OLLAMA_MODEL ??
  [...installed].sort((a, b) => b.size - a.size)[0].name;
console.log(`\nOllama: ${BASE_URL}`);
console.log(`Model:  ${model} (${installed.length} installed)\n`);

// The same shape the organize pass builds, from the same fixture the rest of
// the suite uses: one original, two echoes of it, and one piece of bait.
const posts = SAMPLE_POSTS.map((p, i) => ({
  post_id: `urn:${i}`,
  content_hash: `h${i}`,
  author_name: p.author,
  author_headline: p.headline ?? '',
  author_url: '',
  post_url: '',
  text: p.text ?? '',
  links: [],
  media_present: false,
  reactions: p.reactions ?? null,
  comments_count: p.comments ?? null,
  reposts: null,
  posted_at_text: p.age ?? '',
  is_repost: Boolean(p.repostedBy),
  reposted_by: p.repostedBy ?? '',
  captured_at: 0,
  first_seen_at: 0,
  raw_html_snippet: '',
}));

const PROFILE = `# Profile

## Who I am
Backend engineer working on data infrastructure.

## Interests
- Storage engines, query planners, migration war stories
- Concrete numbers from real production rollouts

## Anti-interests
- Engagement bait and comment-farming`;

const provider = new OllamaProvider(BASE_URL, model);
const started = Date.now();

let result;
try {
  result = await provider.requestJson({
    system: buildOrganizeSystemPrompt(PROFILE, []),
    user: buildOrganizeUserPrompt(posts),
    schema: ORGANIZE_SCHEMA,
    maxOutputTokens: 2000,
  });
} catch (err) {
  check('organize batch completes', false, err.message);
  await rm(outDir, { recursive: true, force: true });
  process.exit(1);
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
check('organize batch completes', true, `${seconds}s for ${posts.length} posts`);

const data = result.data;
check('response is an object with buckets and posts',
  data && Array.isArray(data.buckets) && Array.isArray(data.posts),
  `${data?.posts?.length ?? 0} verdicts, ${data?.buckets?.length ?? 0} buckets`);

const verdicts = data?.posts ?? [];
const refs = new Set(verdicts.map((v) => v.ref));
check('one verdict per post, none missing', refs.size === posts.length,
  `${refs.size} of ${posts.length}`);
check('every ref points at a real post',
  verdicts.every((v) => Number.isInteger(v.ref) && v.ref >= 0 && v.ref < posts.length));

const scores = verdicts.flatMap((v) => [v.usefulness, v.authenticity, v.uniqueness]);
check('all scores are integers within 1–10',
  scores.length > 0 && scores.every((s) => Number.isInteger(s) && s >= 1 && s <= 10),
  `${Math.min(...scores)}–${Math.max(...scores)}`);

check('claim_flags is always an array',
  verdicts.every((v) => Array.isArray(v.claim_flags)));

// From here on, assert on what the pipeline actually stores — the raw response
// is allowed to be ragged, because the mapper is built to absorb that.
const analyses = mapOrganizeResponse(data, posts, model, Date.now());
check('every post ends up with a stored verdict', analyses.length === posts.length,
  `${analyses.length} of ${posts.length}`);
check('every stored verdict has a bucket and a story id',
  analyses.every((a) => a.bucket_id.length > 0 && a.dup_cluster_id.length > 'story:'.length));
check('stored scores are in range',
  analyses.every((a) => [a.usefulness, a.authenticity, a.uniqueness]
    .every((s) => Number.isInteger(s) && s >= 1 && s <= 10)));

// The failure this guard exists for: a model that slaps one story id on
// everything would collapse the whole digest into a single entry.
const storyIds = new Set(analyses.map((a) => a.dup_cluster_id));
check('the batch does not collapse into a single story', storyIds.size >= 2,
  `${storyIds.size} distinct stories from ${posts.length} posts`);

// Quality signals. These are the model's judgement, not the wiring, so they are
// reported either way rather than failing the run — a small model is allowed to
// be worse at this, and the point is to see how much worse.
const byPost = new Map(analyses.map((a) => [a.post_id, a]));
const byRef = new Map(verdicts.map((v) => [v.ref, v]));
const migrationStory = [0, 1, 3].map((i) => byPost.get(`urn:${i}`)?.dup_cluster_id).filter(Boolean);
const clustered = new Set(migrationStory).size === 1;
const baitScore = byPost.get('urn:2')?.usefulness ?? null;
const originalScore = byPost.get('urn:0')?.usefulness ?? null;

console.log('\n  Judgement quality (informational — a 7B model is expected to be rougher):');
console.log(`    ${clustered ? '✓' : '·'} clustered the three migration posts into one story` +
  ` — ${JSON.stringify(migrationStory)}`);
console.log(`    ${baitScore !== null && baitScore <= 3 ? '✓' : '·'} scored the engagement bait low — ${baitScore}`);
console.log(`    ${originalScore !== null && originalScore >= 7 ? '✓' : '·'} scored the detailed original high — ${originalScore}`);
console.log(`    tokens: ${result.input_tokens} in, ${result.output_tokens} out`);
console.log(`    buckets proposed: ${(data?.buckets ?? []).map((b) => b.bucket_id).join(', ') || 'none'}`);

await rm(outDir, { recursive: true, force: true });
console.log(
  failures === 0
    ? '\n✓ local model produces schema-valid output\n'
    : `\n✗ ${failures} live check(s) failed\n`,
);
process.exit(failures === 0 ? 0 : 1);
