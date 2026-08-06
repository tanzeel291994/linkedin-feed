/**
 * Browser-side half of the end-to-end suite.
 *
 * Runs the *real* storage layer — the same `duck.ts` and `dao.ts` the extension
 * ships — inside a real Chrome page, over a real OPFS-backed DuckDB database.
 * The only thing faked is `chrome.runtime.getURL`, because the wasm assets are
 * served from the document root here instead of from an extension root.
 *
 * The runner loads this page twice against the same browser profile and origin,
 * which is what makes the persistence assertions meaningful.
 */
import type { Activity, Post, PostAnalysis, Bucket } from '@/common/types';

// Must be installed before anything imports duck.ts.
(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { getURL: (path: string) => new URL(`/${path}`, location.origin).href },
};

const dao = await import('@/db/dao');
const duck = await import('@/db/duck');
const { parsePost } = await import('@/content/parse');
const { SELECTORS, pickAll } = await import('@/content/selectors');
const { renderSampleFeed, SAMPLE_POSTS } = await import('../fixtures/linkedin.mjs');
const { canonicalizeClusters } = await import('@/llm/organize');
const { dayKey } = await import('@/common/time');
const { SCHEMA_VERSION } = await import('@/db/schema');

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const checks: Check[] = [];

function check(name: string, ok: boolean, detail: unknown = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
}

function parseFixtureFeed(now: number): Post[] {
  const host = document.createElement('div');
  host.innerHTML = renderSampleFeed();
  document.body.append(host);
  const posts = pickAll(host, SELECTORS.post)
    .map((el) => parsePost(el, { now, keepHtml: true }))
    .filter((p): p is Post => p !== null);
  host.remove();
  return posts;
}

/** First run: create the database, ingest, and exercise every read path. */
async function phaseWrite(): Promise<Check[]> {
  const handle = await duck.getDb();
  check('DuckDB-WASM instantiates from local assets (no CDN)',
    handle.schema_version === SCHEMA_VERSION, `schema v${handle.schema_version}`);
  check('database is OPFS-backed, not in-memory', handle.persisted === true,
    handle.persisted ? 'persisted' : 'FELL BACK TO MEMORY');

  await dao.wipe();

  const now = Date.now();
  const posts = parseFixtureFeed(now);
  check('parser handles the fixture feed in a real browser DOM',
    posts.length === SAMPLE_POSTS.length, `${posts.length} posts`);

  const activity: Activity[] = [
    { type: 'like', target_post_id: posts[0]!.post_id, target_author: posts[0]!.author_name,
      my_comment_text: '', dwell_ms: null, at: now },
    { type: 'comment', target_post_id: posts[0]!.post_id, target_author: posts[0]!.author_name,
      my_comment_text: 'Did the backfill throughput improve with batching?', dwell_ms: null, at: now },
    { type: 'dwell', target_post_id: posts[0]!.post_id, target_author: posts[0]!.author_name,
      my_comment_text: '', dwell_ms: 14_000, at: now },
  ];

  const first = await dao.ingest(posts, activity, true);
  check('ingest inserts every parsed post', first.inserted === posts.length, `${first.inserted}`);

  // The same cards scrolled past again must update, not duplicate.
  const second = await dao.ingest(posts.map((p) => ({ ...p, captured_at: now + 60_000 })), [], true);
  check('re-ingesting the same posts updates instead of duplicating',
    second.inserted === 0 && second.updated === posts.length, `${second.updated} updated`);

  const stats = await dao.getStats();
  check('archive holds exactly one row per post', stats.total_posts === posts.length,
    `${stats.total_posts}`);
  check('re-sightings are counted', stats.reseen_posts === posts.length, `${stats.reseen_posts}`);
  check('activity is deduplicated by fact, not by observation',
    stats.total_activity === 3, `${stats.total_activity} rows from 3 facts`);

  // A later, fuller rendering of a truncated post should win.
  const truncated = { ...posts[0]!, text: 'short', post_id: posts[0]!.post_id };
  await dao.ingest([truncated], [], true);
  const afterTruncated = await dao.search({
    q: 'ClickHouse', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: false, sort: 'recent', limit: 25, offset: 0,
  });
  check('a shorter re-read never overwrites the fuller text',
    afterTruncated.rows.some((r) => r.text.length > 100), `${afterTruncated.total} matches`);

  // Engagement counts only ever grow.
  await dao.ingest([{ ...posts[0]!, reactions: 1 }], [], true);
  const grown = await dao.search({
    q: 'ClickHouse', author: 'Alice', bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: false, sort: 'recent', limit: 5, offset: 0,
  });
  check('a stale read cannot walk a reaction count backwards',
    (grown.rows[0]?.reactions ?? 0) === 1234, `${grown.rows[0]?.reactions}`);

  // Search behaviours.
  const links = await dao.search({
    q: '', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: true, sort: 'recent', limit: 25, offset: 0,
  });
  check('link filter finds posts that shared a url', links.total === 1, `${links.total}`);

  const escaped = await dao.search({
    q: '100%', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: false, sort: 'recent', limit: 25, offset: 0,
  });
  check('LIKE metacharacters in a query are escaped, not wildcarded', escaped.total === 0,
    `${escaped.total} (a wildcard bug would return every row)`);

  // "backfill" appears only in Alice's post; "GROWTH" only in Carol's. An OR
  // implementation would return both; AND must return neither.
  const crossPost = await dao.search({
    q: 'backfill GROWTH', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: false, sort: 'recent', limit: 25, offset: 0,
  });
  check('multi-word search requires every term, not any', crossPost.total === 0,
    `${crossPost.total} (an OR bug would return 2)`);

  const phrase = await dao.search({
    q: 'materialised views', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: false, sort: 'recent', limit: 25, offset: 0,
  });
  check('multi-word search finds every post containing all the terms',
    phrase.total === 2, `${phrase.total}`);

  // Digest with no analysis at all — must still be useful.
  const day = dayKey(now);
  const raw = await dao.getDigest(day, 7);
  check('digest works before any LLM pass has run', raw.post_count === posts.length,
    `${raw.post_count} posts, ${raw.cluster_count} stories`);
  check('unsorted posts are reported as unsorted', raw.unanalyzed_count === posts.length);

  // Now apply a synthetic organize result and re-read.
  const buckets: Bucket[] = [
    { bucket_id: 'data-infra', label: 'Data infrastructure', description: 'Storage and query engines',
      created_by: 'llm', created_at: now },
    { bucket_id: 'engagement-bait', label: 'Engagement bait', description: 'Posts optimised for replies',
      created_by: 'llm', created_at: now },
  ];
  const analyses: PostAnalysis[] = posts.map((p, i) => ({
    post_id: p.post_id,
    bucket_id: i === 2 ? 'engagement-bait' : 'data-infra',
    dup_cluster_id: i <= 1 || i === 3 ? 'story:clickhouse-migration' : `story:solo-${i}`,
    usefulness: i === 2 ? 1 : i === 0 ? 9 : 5,
    authenticity: i === 2 ? 1 : 8,
    uniqueness: i === 0 ? 9 : 3,
    claim_flags: i === 0 ? ['40TB migrated in six weeks', 'backfill plateaued at 180MB/s'] : [],
    rationale: i === 0 ? 'Specific migration numbers from a real rollout' : 'Restates the original',
    analyzed_at: now,
    model: 'harness',
  }));
  await dao.saveAnalysis(analyses, buckets);

  const sorted = await dao.getDigest(day, 7);
  check('digest groups stories into buckets', sorted.buckets.length === 2,
    sorted.buckets.map((b) => b.label).join(', '));
  check('duplicates collapse into one story',
    sorted.cluster_count === 3 && sorted.duplicate_count === 2,
    `${sorted.cluster_count} stories, ${sorted.duplicate_count} collapsed`);

  const dataInfra = sorted.buckets.find((b) => b.bucket_id === 'data-infra')!;
  const big = dataInfra.clusters.find((c) => c.duplicates.length > 0)!;
  check('the most useful post represents its story',
    big.representative.author_name === 'Alice Example', big.representative.author_name);
  check('the echoes are kept, not deleted', big.duplicates.length === 2,
    `${big.duplicates.length} duplicates retained`);
  // The v3 migration recovers permalinks the parser missed, by scanning the HTML
  // snippet kept for exactly this purpose. Exercised here because it is SQL, and
  // SQL is the part unit tests cannot reach.
  await duck.queryRows(
    `INSERT INTO posts (post_id, content_hash, author_name, text, post_url,
                        captured_at, first_seen_at, raw_html_snippet, source)
     VALUES ('lost-1', 'h-lost-1', 'Recovered', 'a post whose url was missed', '',
             1, 1, '<div data-scope="urn:li:activity:7412000000000000123">x</div>', 'feed'),
            ('lost-2', 'h-lost-2', 'Ambiguous', 'a post embedding another post', '',
             1, 1, '<div a="urn:li:activity:1111" b="urn:li:activity:2222">x</div>', 'feed')`,
  );
  await duck.queryRows(`UPDATE posts
      SET post_url = 'https://www.linkedin.com/feed/update/'
                  || list_distinct(regexp_extract_all(
                       raw_html_snippet, 'urn:li:(?:activity|ugcPost|share):[0-9]+'))[1] || '/'
    WHERE COALESCE(post_url, '') = ''
      AND COALESCE(raw_html_snippet, '') <> ''
      AND length(list_distinct(regexp_extract_all(
            raw_html_snippet, 'urn:li:(?:activity|ugcPost|share):[0-9]+'))) = 1`);
  const recovered = await duck.queryRows<{ post_id: string; post_url: string }>(
    `SELECT post_id, post_url FROM posts WHERE post_id IN ('lost-1', 'lost-2') ORDER BY post_id`,
  );
  check('a missed permalink is recovered from the html snippet',
    recovered[0]?.post_url === 'https://www.linkedin.com/feed/update/urn:li:activity:7412000000000000123/',
    recovered[0]?.post_url || 'still empty');
  check('an ambiguous snippet is left alone rather than guessed',
    recovered[1]?.post_url === '', recovered[1]?.post_url || 'empty');
  await duck.queryRows(`DELETE FROM posts WHERE post_id IN ('lost-1', 'lost-2')`);

  // A post first captured with no permalink, then met again once the URN could
  // be parsed. The second capture must repair the first row, not sit beside it.
  const HASHED = 'a post that was archived before its url could be read';
  const contentHash = (await import('@/common/text')).contentHash('Rediscovered', HASHED);
  await dao.ingest(
    [{
      post_id: `hash:${contentHash}`, content_hash: contentHash, author_name: 'Rediscovered',
      author_headline: '', author_url: '', post_url: '', text: HASHED, links: [],
      media_present: false, reactions: 5, comments_count: null, reposts: null,
      posted_at_text: '1d', is_repost: false, reposted_by: '', captured_at: 1000,
      first_seen_at: 1000, raw_html_snippet: '', source: 'feed',
    }],
    [{ type: 'like', target_post_id: `hash:${contentHash}`, target_author: 'Rediscovered',
       my_comment_text: '', dwell_ms: null, at: 1000 }],
    false,
  );
  const reread = await dao.ingest(
    [{
      post_id: 'urn:li:activity:9900', content_hash: contentHash, author_name: 'Rediscovered',
      author_headline: '', author_url: '',
      post_url: 'https://www.linkedin.com/feed/update/urn:li:activity:9900/',
      text: HASHED, links: [], media_present: false, reactions: 9, comments_count: null,
      reposts: null, posted_at_text: '1d', is_repost: false, reposted_by: '',
      captured_at: 5000, first_seen_at: 5000, raw_html_snippet: '', source: 'feed',
    }],
    [], false,
  );
  check('a re-read post absorbs its old link-less row', reread.merged === 1, `${reread.merged} merged`);
  const survivors = await duck.queryRows<{ post_id: string; first_seen_at: number; post_url: string }>(
    `SELECT post_id, first_seen_at, post_url FROM posts WHERE content_hash = '${contentHash}'`,
  );
  check('exactly one row survives, not two', survivors.length === 1, `${survivors.length} rows`);
  check('the surviving row keeps the link', survivors[0]?.post_url?.includes('9900') === true,
    survivors[0]?.post_url || 'no url');
  check('the earlier sighting is preserved', survivors[0]?.first_seen_at === 1000,
    String(survivors[0]?.first_seen_at));
  const movedLike = await duck.queryRows<{ n: number }>(
    `SELECT COUNT(*) AS n FROM activity WHERE target_post_id = 'urn:li:activity:9900'`,
  );
  check('the like moved with it', Number(movedLike[0]?.n) === 1, `${movedLike[0]?.n} activity rows`);
  await duck.queryRows(`DELETE FROM posts WHERE content_hash = '${contentHash}'`);
  await duck.queryRows(`DELETE FROM activity WHERE target_post_id = 'urn:li:activity:9900'`);
  const leftoverPosts = await duck.queryRows<{ post_id: string }>(
    `SELECT post_id FROM posts WHERE content_hash = '${contentHash}'`);
  const leftoverActs = await duck.queryRows<{ target_post_id: string }>(
    `SELECT target_post_id FROM activity WHERE target_post_id LIKE '%9900%' OR target_post_id LIKE 'hash:${contentHash}'`);
  check('the merge fixture cleans up after itself',
    leftoverPosts.length === 0 && leftoverActs.length === 0,
    `posts:[${leftoverPosts.map((r) => r.post_id).join('|')}] acts:[${leftoverActs.map((r) => r.target_post_id).join('|')}]`);
  // `dao.ingest` checkpoints; raw SQL does not. Without this the fixture's rows
  // were written to OPFS and its cleanup was not, so the next session opened the
  // file and found them still there.
  await duck.checkpoint();

  // Topics against the real database. The preview renders canned responses, so
  // this whole path — the query, the extractor, the shaping — had never run
  // against DuckDB at all.
  const overview = await dao.getTopics(60);
  check('getTopics returns without throwing', overview !== null && Array.isArray(overview.topics),
    `${overview?.topics?.length ?? 'null'} topics`);
  check('topics were actually found in the sample archive', overview.topics.length > 0,
    overview.topics.map((t) => `${t.label}(${t.post_count})`).slice(0, 5).join(', ') || 'NONE');
  check('coverage adds up', overview.covered + overview.untopiced === overview.total_posts,
    `${overview.covered} + ${overview.untopiced} = ${overview.total_posts}`);
  const firstTopic = overview.topics[0];
  if (firstTopic) {
    const inTopic = await dao.getTopicPosts(firstTopic.topic_id, 50);
    check('getTopicPosts returns the posts behind a topic', inTopic.rows.length > 0,
      `${inTopic.rows.length} posts in "${firstTopic.label}"`);
    // The fast path the page actually uses: ids come with the summary, so
    // opening a card must not re-derive every topic in the archive.
    const fast = await dao.getTopicPosts(firstTopic.topic_id, 50, firstTopic.post_ids);
    check('the fast path agrees with the slow one',
      fast.rows.length === inTopic.rows.length && fast.total === inTopic.total,
      `${fast.rows.length} vs ${inTopic.rows.length}`);
  } else {
    check('getTopicPosts returns the posts behind a topic', false, 'no topic to open');
  }
  const windowed = await dao.getTopics(60, dayKey(Date.now() - 7 * 86400000));
  check('a date-scoped topics query runs', Array.isArray(windowed.topics),
    `${windowed.topics.length} topics in the last week`);

  check('claim flags survive the round trip',
    big.representative.analysis?.claim_flags.length === 2,
    `${big.representative.analysis?.claim_flags.length}`);
  // Alice's post scores 9 and represents a story with two echoes. Being widely
  // reposted must not drag the story below the threshold.
  check('a widely-reposted good story still counts as worth reading',
    sorted.worth_reading_count === 1, `${sorted.worth_reading_count}`);
  check('the story is scored by its best post, not by its average',
    big.score === 9, `score ${big.score}`);
  check('the bait bucket sorts below the useful one',
    sorted.buckets[0]!.bucket_id === 'data-infra', sorted.buckets[0]!.label);

  // Cross-run cluster stability, through the real query.
  const known = await dao.getClusterIdsByContentHash([posts[0]!.content_hash]);
  check('an existing cluster id can be looked up by content hash',
    known.get(posts[0]!.content_hash) === 'story:clickhouse-migration',
    known.get(posts[0]!.content_hash) ?? 'none');

  const fresh: PostAnalysis[] = [{ ...analyses[0]!, dup_cluster_id: 'story:renamed-by-a-later-batch' }];
  canonicalizeClusters(fresh, posts, known);
  check('a later pass rejoins the existing cluster instead of forking',
    fresh[0]!.dup_cluster_id === 'story:clickhouse-migration', fresh[0]!.dup_cluster_id);

  const filtered = await dao.search({
    q: '', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: 7, has_links: false, sort: 'useful', limit: 25, offset: 0,
  });
  check('archive filters by score once posts are sorted', filtered.total === 1, `${filtered.total}`);

  const evidence = await dao.getProfileEvidence(0);
  check('profile evidence collects likes, comments and dwell',
    evidence.likedPosts.length === 1 && evidence.commentedPosts.length === 1 &&
      evidence.dwelledPosts.length === 1,
    `${evidence.likedPosts.length} liked, ${evidence.commentedPosts.length} commented, ${evidence.dwelledPosts.length} dwelled`);
  check('profile evidence ranks the authors filling the feed',
    evidence.topAuthors.length === posts.length, `${evidence.topAuthors.length} authors`);

  const json = await dao.exportAll();
  check('export contains every table', /"posts"/.test(json) && /"activity"/.test(json) &&
    /"post_analysis"/.test(json) && json.includes('ClickHouse'),
    `${(json.length / 1024).toFixed(1)} KB`);

  return checks;
}

/** Second run, same profile and origin: everything above must still be there. */
async function phaseRead(expectedPosts: number): Promise<Check[]> {
  const handle = await duck.getDb();
  check('database reopens from OPFS after a browser restart', handle.persisted === true);
  // Pinned to the constant rather than to a literal: a migration that bumps the
  // version should not need this line edited, but a version that silently fails
  // to apply should still fail here.
  check(
    'schema version matches the code',
    handle.schema_version === SCHEMA_VERSION,
    `v${handle.schema_version}`,
  );
  // A re-created database would have re-run the migration with a fresh
  // timestamp; the original applied_at proves this file is the one from before.
  const applied = await duck.queryOne<{ applied_at: number }>(
    'SELECT applied_at FROM schema_version WHERE version = 1',
  );
  check('migrations did not re-run — this is the same file, not a new one',
    (applied?.applied_at ?? 0) > 0 && applied!.applied_at < Date.now() - 500,
    `applied ${Date.now() - (applied?.applied_at ?? 0)}ms ago`);

  const stats = await dao.getStats();
  check('every captured post survived the restart', stats.total_posts === expectedPosts,
    `${stats.total_posts} of ${expectedPosts}`);
  check('analysis survived the restart', stats.analyzed_posts === expectedPosts,
    `${stats.analyzed_posts} sorted`);
  check('recorded activity survived the restart', stats.total_activity === 3,
    `${stats.total_activity}`);
  check('the database file has a real size on disk', (stats.db_bytes ?? 0) > 0,
    `${stats.db_bytes} bytes`);

  const found = await dao.search({
    q: 'materialised views', author: null, bucket_id: null, from: null, to: null,
    min_usefulness: null, has_links: false, sort: 'recent', limit: 25, offset: 0,
  });
  check('posts are still findable by full text after restart', found.total === 2, `${found.total}`);

  const buckets = await dao.getBuckets();
  check('buckets survived the restart', buckets.length === 2,
    buckets.map((b) => b.label).join(', '));

  const days = await dao.getDays();
  const digest = await dao.getDigest(days[0]!.day, 7);
  check('the digest rebuilds identically after restart',
    digest.cluster_count === 3 && digest.duplicate_count === 2,
    `${digest.cluster_count} stories`);

  return checks;
}

/**
 * Always returns the checks recorded so far, even when a later assertion
 * throws — a partial run tells you where it broke, an empty one tells you
 * nothing.
 */
async function run(phase: 'phaseWrite' | 'phaseRead', arg: number): Promise<Check[]> {
  try {
    return phase === 'phaseWrite' ? await phaseWrite() : await phaseRead(arg);
  } catch (err) {
    check(`${phase} threw`, false, err instanceof Error ? err.message : String(err));
    return checks;
  }
}

Object.assign(window, { harness: { run, sampleSize: SAMPLE_POSTS.length } });
