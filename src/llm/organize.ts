/**
 * The organize pass: unjudged posts in, buckets + clusters + scores out.
 *
 * Runs inside the offscreen document so it can read from and write to DuckDB
 * without a round trip per batch. A failed batch is recorded and skipped rather
 * than aborting the pass — those posts stay unanalyzed and get picked up next
 * time, which is the same state they were already in.
 */
import type { Bucket, PostAnalysis, Post, Settings } from '@/common/types';
import type { OrganizeProgress, OrganizeResult } from '@/common/messages';
import { errorMessage, log } from '@/common/log';
import { normalizeForHash } from '@/common/text';
import * as dao from '@/db/dao';
import { createProvider, costOf, type LlmProvider } from './provider';
import {
  ORGANIZE_SCHEMA,
  OUTPUT_TOKENS_PER_POST,
  buildOrganizeSystemPrompt,
  buildOrganizeUserPrompt,
  type OrganizeResponse,
} from './prompts';

/** Keeps a single call bounded so the service worker's message stays alive. */
const DEFAULT_POST_LIMIT = 300;

export function slugify(raw: string, fallback: string): string {
  const slug = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

function clampScore(n: unknown): number {
  const value = Math.round(Number(n));
  if (!Number.isFinite(value)) return 5;
  return Math.min(10, Math.max(1, value));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const STOPWORDS = new Set([
  'this', 'that', 'with', 'from', 'have', 'they', 'what', 'when', 'your', 'about',
  'just', 'been', 'more', 'will', 'them', 'than', 'then', 'were', 'here', 'there',
  'https', 'http', 'these', 'their', 'would', 'could', 'should', 'into', 'over',
]);

/** Crude 6-character stems, so "migrated" and "migration" count as the same word. */
function contentStems(text: string): Set<string> {
  const stems = new Set<string>();
  for (const raw of normalizeForHash(text).split(/[^a-z0-9]+/)) {
    if (raw.length > 3 && !STOPWORDS.has(raw)) stems.add(raw.slice(0, 6));
  }
  return stems;
}

function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const stem of a) if (b.has(stem)) shared++;
  return shared / Math.min(a.size, b.size);
}

/**
 * Two posts sharing almost no vocabulary are not the same story, whatever the
 * model said.
 *
 * This exists because clustering is the one judgement where a mistake is
 * unrecoverable downstream: `canonicalizeClusters` only ever *merges*, so a
 * model that hands the same story_id to everything silently collapses the whole
 * digest into a single entry. Small local models do exactly that — an observed
 * failure, not a hypothetical one: a 3B model reused an example slug from the
 * prompt for every post in the batch.
 *
 * Splitting is the safe direction to err. A story wrongly split shows up as two
 * entries the reader can see; a digest wrongly merged shows up as nothing.
 */
export function splitSpuriousClusters(analyses: PostAnalysis[], posts: Post[]): number {
  const MIN_OVERLAP = 0.15;
  const textByPost = new Map(posts.map((p) => [p.post_id, p.text] as const));
  const hashByPost = new Map(posts.map((p) => [p.post_id, p.content_hash] as const));

  const byCluster = new Map<string, PostAnalysis[]>();
  for (const a of analyses) {
    const list = byCluster.get(a.dup_cluster_id);
    if (list) list.push(a);
    else byCluster.set(a.dup_cluster_id, [a]);
  }

  let split = 0;
  for (const members of byCluster.values()) {
    if (members.length < 2) continue;

    // Anchor on the longest post: the original, not one of the echoes.
    const stems = new Map(
      members.map((m) => [m.post_id, contentStems(textByPost.get(m.post_id) ?? '')] as const),
    );
    const anchor = members.reduce((best, m) =>
      (textByPost.get(m.post_id)?.length ?? 0) > (textByPost.get(best.post_id)?.length ?? 0)
        ? m
        : best,
    );
    const anchorStems = stems.get(anchor.post_id)!;

    for (const member of members) {
      if (member === anchor) continue;
      // Identical content is the same story by definition, regardless of words.
      if (hashByPost.get(member.post_id) === hashByPost.get(anchor.post_id)) continue;
      if (overlapRatio(anchorStems, stems.get(member.post_id)!) >= MIN_OVERLAP) continue;

      member.dup_cluster_id = `story:${hashByPost.get(member.post_id) ?? member.post_id}`;
      split++;
    }
  }
  return split;
}

function isOrganizeResponse(data: unknown): data is OrganizeResponse {
  return (
    typeof data === 'object' &&
    data !== null &&
    Array.isArray((data as OrganizeResponse).posts) &&
    Array.isArray((data as OrganizeResponse).buckets)
  );
}

interface BatchOutcome {
  analyses: PostAnalysis[];
  buckets: Bucket[];
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

/**
 * Turns one model response into rows, defensively.
 *
 * Everything a model can get wrong here is handled rather than trusted: a
 * hallucinated index, a repeated index, a missing field, a score outside the
 * range, or a cluster assignment that would collapse unrelated posts together.
 * Exported so the live-model check can assert on what the pipeline actually
 * stores rather than on raw model output.
 */
export function mapOrganizeResponse(
  data: OrganizeResponse,
  batch: Post[],
  model: string,
  now: number,
): PostAnalysis[] {
  const analyses: PostAnalysis[] = [];
  const seen = new Set<number>();

  for (const item of data.posts) {
    const index = Number(item.ref);
    const post = batch[index];
    // A hallucinated or duplicated index would otherwise write a verdict onto
    // the wrong post, which is worse than leaving it unjudged.
    if (!post || seen.has(index)) continue;
    seen.add(index);

    analyses.push({
      post_id: post.post_id,
      bucket_id: slugify(item.bucket_id, 'unsorted'),
      dup_cluster_id: `story:${slugify(item.story_id, post.content_hash)}`,
      usefulness: clampScore(item.usefulness),
      authenticity: clampScore(item.authenticity),
      uniqueness: clampScore(item.uniqueness),
      claim_flags: Array.isArray(item.claim_flags)
        ? item.claim_flags.filter((c): c is string => typeof c === 'string').slice(0, 6)
        : [],
      rationale: (item.rationale ?? '').trim().slice(0, 200),
      analyzed_at: now,
      model,
    });
  }

  const split = splitSpuriousClusters(analyses, batch);
  if (split > 0) {
    log.warn(`${split} post(s) were over-clustered by the model and were split back out`);
  }
  return analyses;
}

async function analyzeBatch(
  provider: LlmProvider,
  system: string,
  batch: Post[],
  now: number,
): Promise<BatchOutcome> {
  const response = await provider.requestJson({
    system,
    user: buildOrganizeUserPrompt(batch),
    schema: ORGANIZE_SCHEMA,
    maxOutputTokens: Math.min(16_000, 512 + batch.length * OUTPUT_TOKENS_PER_POST),
  });

  if (!isOrganizeResponse(response.data)) {
    throw new Error('Model response did not match the expected shape.');
  }

  const buckets: Bucket[] = response.data.buckets.map((b) => ({
    bucket_id: slugify(b.bucket_id, 'unsorted'),
    label: b.label?.trim() || b.bucket_id,
    description: b.description?.trim() ?? '',
    created_by: 'llm' as const,
    created_at: now,
  }));

  const analyses = mapOrganizeResponse(response.data, batch, provider.model, now);

  return {
    analyses,
    buckets,
    input_tokens: response.input_tokens,
    output_tokens: response.output_tokens,
    cost_usd: costOf(provider, response),
  };
}

/**
 * Reconciles clusters across batches and across runs.
 *
 * The model only sees one batch at a time, so two batches can name the same
 * story differently. Two rules fix that after the fact:
 *   1. Identical content (same author, same words) is always the same story,
 *      whatever the model said.
 *   2. A story already in the database keeps the cluster id it was given the
 *      first time, so yesterday's cluster doesn't fork today.
 *
 * Pure, so the merge rules can be tested without a database. Mutates
 * `analyses` in place because it is the caller's private array.
 */
export function canonicalizeClusters(
  analyses: PostAnalysis[],
  posts: Post[],
  known: Map<string, string>,
): void {
  const hashByPost = new Map(posts.map((p) => [p.post_id, p.content_hash] as const));

  // Rule 1: collapse by content hash within this pass. Lowest id wins, so the
  // choice doesn't depend on batch ordering.
  const canonicalByHash = new Map<string, string>();
  for (const a of analyses) {
    const hash = hashByPost.get(a.post_id);
    if (!hash) continue;
    const current = canonicalByHash.get(hash);
    if (!current || a.dup_cluster_id < current) canonicalByHash.set(hash, a.dup_cluster_id);
  }

  // Rule 2: an id already on disk beats anything decided in this pass.
  for (const [hash, clusterId] of known) canonicalByHash.set(hash, clusterId);

  for (const a of analyses) {
    const hash = hashByPost.get(a.post_id);
    const canonical = hash ? canonicalByHash.get(hash) : undefined;
    if (canonical) a.dup_cluster_id = canonical;
  }
}

async function reconcileClusters(analyses: PostAnalysis[], posts: Post[]): Promise<void> {
  const hashes = [...new Set(posts.map((p) => p.content_hash))];
  canonicalizeClusters(analyses, posts, await dao.getClusterIdsByContentHash(hashes));
}

export async function runOrganizePass(
  settings: Settings,
  limit: number | null,
  onProgress: (progress: OrganizeProgress) => void,
): Promise<OrganizeResult> {
  const now = Date.now();
  const errors: string[] = [];

  onProgress({
    phase: 'collecting',
    batches_total: 0,
    batches_done: 0,
    posts_total: 0,
    message: 'Looking for posts to sort…',
    cost_usd: 0,
  });

  const pending = await dao.getPendingPosts(limit ?? DEFAULT_POST_LIMIT);
  const model = settings.model;

  if (pending.length === 0) {
    onProgress({
      phase: 'done',
      batches_total: 0,
      batches_done: 0,
      posts_total: 0,
      message: 'Everything is already sorted.',
      cost_usd: 0,
    });
    return {
      analyzed: 0,
      buckets: 0,
      clusters: 0,
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      model,
      errors,
    };
  }

  const provider = await createProvider(settings);
  const existingBuckets = await dao.getBuckets();
  const system = buildOrganizeSystemPrompt(settings.profile_md, existingBuckets);
  const batches = chunk(pending, Math.max(5, Math.min(50, settings.batch_size)));

  const allAnalyses: PostAnalysis[] = [];
  const bucketsById = new Map<string, Bucket>(existingBuckets.map((b) => [b.bucket_id, b]));
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;

  for (const [i, batch] of batches.entries()) {
    onProgress({
      phase: 'analyzing',
      batches_total: batches.length,
      batches_done: i,
      posts_total: pending.length,
      message: `Sorting batch ${i + 1} of ${batches.length}…`,
      cost_usd: cost,
    });

    try {
      const outcome = await analyzeBatch(provider, system, batch, now);
      allAnalyses.push(...outcome.analyses);
      for (const bucket of outcome.buckets) {
        if (!bucketsById.has(bucket.bucket_id)) bucketsById.set(bucket.bucket_id, bucket);
      }
      inputTokens += outcome.input_tokens;
      outputTokens += outcome.output_tokens;
      cost += outcome.cost_usd;
    } catch (err) {
      const message = `Batch ${i + 1} failed: ${errorMessage(err)}`;
      log.warn(message);
      errors.push(message);
    }
  }

  onProgress({
    phase: 'saving',
    batches_total: batches.length,
    batches_done: batches.length,
    posts_total: pending.length,
    message: 'Saving…',
    cost_usd: cost,
  });

  await reconcileClusters(allAnalyses, pending);

  // Only persist buckets that something actually landed in.
  const usedBucketIds = new Set(allAnalyses.map((a) => a.bucket_id));
  const bucketsToSave = [...bucketsById.values()].filter((b) => usedBucketIds.has(b.bucket_id));
  // A bucket the model referenced but never defined still needs a row.
  for (const id of usedBucketIds) {
    if (!bucketsById.has(id)) {
      bucketsToSave.push({
        bucket_id: id,
        label: id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        description: '',
        created_by: 'llm',
        created_at: now,
      });
    }
  }

  await dao.saveAnalysis(allAnalyses, bucketsToSave);

  const clusters = new Set(allAnalyses.map((a) => a.dup_cluster_id)).size;
  onProgress({
    phase: 'done',
    batches_total: batches.length,
    batches_done: batches.length,
    posts_total: pending.length,
    message: `Sorted ${allAnalyses.length} posts into ${clusters} stories.`,
    cost_usd: cost,
  });

  return {
    analyzed: allAnalyses.length,
    buckets: bucketsToSave.length,
    clusters,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cost_usd: cost,
    model,
    errors,
  };
}
