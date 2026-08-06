/**
 * Every read and write against the archive.
 *
 * Grouping into clusters and buckets happens in JS rather than SQL: a day's
 * worth of posts is a few hundred rows, and the shaping logic is much easier to
 * read (and unit-test) as plain code than as nested window functions.
 */
import type {
  Activity,
  AnalyzedPost,
  Bucket,
  CaptureStats,
  Cluster,
  DigestBucket,
  DigestDay,
  Post,
  PostAnalysis,
  TopicsOverview,
} from '@/common/types';
import type {
  ActivityRow,
  DayIndexEntry,
  IngestResult,
  SearchQuery,
  SearchResult,
} from '@/common/messages';
import { hashString, normalizeForHash } from '@/common/text';
import { extractTopics, summariseTopics, type TopicRow } from '@/common/topics';
import { dayBounds, dayKey } from '@/common/time';
import { checkpoint, databaseBytes, getDb, queryOne, queryRows, transaction } from './duck';

const HTML_SNIPPET_LIMIT = 4000;

/** Columns shared by every post-shaped query, joined to its analysis. */
const POST_SELECT = `
  p.post_id, p.content_hash, p.author_name, p.author_headline, p.author_url,
  p.post_url, p.text, p.links_json, p.media_present, p.reactions,
  p.comments_count, p.reposts, p.posted_at_text, p.is_repost, p.reposted_by,
  p.captured_at, p.first_seen_at, p.seen_count, p.raw_html_snippet, p.source,
  a.bucket_id, a.dup_cluster_id, a.usefulness, a.authenticity, a.uniqueness,
  a.claim_flags_json, a.rationale, a.analyzed_at, a.model,
  b.label AS bucket_label
`;

const POST_FROM = `
  FROM posts p
  LEFT JOIN post_analysis a ON a.post_id = p.post_id
  LEFT JOIN buckets b ON b.bucket_id = a.bucket_id
`;

interface PostRow {
  post_id: string;
  content_hash: string;
  author_name: string;
  author_headline: string;
  author_url: string;
  post_url: string;
  text: string;
  links_json: string;
  media_present: boolean;
  reactions: number | null;
  comments_count: number | null;
  reposts: number | null;
  posted_at_text: string;
  is_repost: boolean;
  reposted_by: string;
  captured_at: number;
  first_seen_at: number;
  seen_count: number;
  raw_html_snippet: string;
  source: string | null;
  bucket_id: string | null;
  dup_cluster_id: string | null;
  usefulness: number | null;
  authenticity: number | null;
  uniqueness: number | null;
  claim_flags_json: string | null;
  rationale: string | null;
  analyzed_at: number | null;
  model: string | null;
  bucket_label: string | null;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function rowToAnalyzedPost(row: PostRow): AnalyzedPost {
  const analysis: PostAnalysis | null =
    row.usefulness === null || row.dup_cluster_id === null
      ? null
      : {
          post_id: row.post_id,
          bucket_id: row.bucket_id ?? '',
          dup_cluster_id: row.dup_cluster_id,
          usefulness: row.usefulness,
          authenticity: row.authenticity ?? 0,
          uniqueness: row.uniqueness ?? 0,
          claim_flags: parseJsonArray(row.claim_flags_json),
          rationale: row.rationale ?? '',
          analyzed_at: row.analyzed_at ?? 0,
          model: row.model ?? '',
        };

  return {
    post_id: row.post_id,
    content_hash: row.content_hash,
    author_name: row.author_name,
    author_headline: row.author_headline,
    author_url: row.author_url,
    post_url: row.post_url,
    text: row.text,
    links: parseJsonArray(row.links_json),
    media_present: Boolean(row.media_present),
    reactions: row.reactions,
    comments_count: row.comments_count,
    reposts: row.reposts,
    posted_at_text: row.posted_at_text,
    is_repost: Boolean(row.is_repost),
    reposted_by: row.reposted_by,
    captured_at: row.captured_at,
    first_seen_at: row.first_seen_at,
    raw_html_snippet: row.raw_html_snippet,
    source: (row.source ?? 'feed') as Post['source'],
    analysis,
    bucket_label: row.bucket_label,
  };
}

/**
 * One identity per real-world fact, so re-observing the same like or the same
 * scroll-past doesn't pile up duplicate rows.
 */
function activityId(a: Activity): string {
  switch (a.type) {
    case 'like':
      return hashString(`like|${a.target_post_id}`);
    case 'comment':
      return hashString(`comment|${a.target_post_id}|${normalizeForHash(a.my_comment_text)}`);
    case 'follow':
      return hashString(`follow|${normalizeForHash(a.target_author)}`);
    case 'dwell':
      return hashString(`dwell|${a.target_post_id}|${dayKey(a.at)}`);
    case 'save':
      // One row per saved post, however many times the saved page is re-read.
      return hashString(`save|${a.target_post_id}`);
  }
}

export async function ingest(
  posts: Post[],
  activity: Activity[],
  keepHtml: boolean,
): Promise<IngestResult> {
  if (posts.length === 0 && activity.length === 0) {
    return { inserted: 0, updated: 0, activity: 0, merged: 0 };
  }
  const { conn } = await getDb();

  let inserted = 0;
  let updated = 0;
  let activityCount = 0;
  let merged = 0;

  await transaction(async () => {
    if (posts.length > 0) {
      const ids = posts.map((p) => p.post_id);
      const placeholders = ids.map(() => '?').join(',');
      const existing = new Set(
        (
          await queryRows<{ post_id: string }>(
            `SELECT post_id FROM posts WHERE post_id IN (${placeholders})`,
            ids,
          )
        ).map((r) => r.post_id),
      );

      const stmt = await conn.prepare(`
        INSERT INTO posts (
          post_id, content_hash, author_name, author_headline, author_url, post_url,
          text, links_json, media_present, reactions, comments_count, reposts,
          posted_at_text, is_repost, reposted_by, captured_at, first_seen_at,
          seen_count, raw_html_snippet, source
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)
        ON CONFLICT (post_id) DO UPDATE SET
          captured_at    = excluded.captured_at,
          seen_count     = posts.seen_count + 1,
          -- Engagement only grows; never let a stale read walk a count backwards.
          reactions      = GREATEST(COALESCE(posts.reactions, 0), COALESCE(excluded.reactions, 0)),
          comments_count = GREATEST(COALESCE(posts.comments_count, 0), COALESCE(excluded.comments_count, 0)),
          reposts        = GREATEST(COALESCE(posts.reposts, 0), COALESCE(excluded.reposts, 0)),
          -- The first sighting is often truncated behind "…see more".
          text           = CASE WHEN length(excluded.text) > length(posts.text)
                                THEN excluded.text ELSE posts.text END,
          links_json     = CASE WHEN length(excluded.text) > length(posts.text)
                                THEN excluded.links_json ELSE posts.links_json END,
          author_headline = CASE WHEN length(excluded.author_headline) > length(posts.author_headline)
                                THEN excluded.author_headline ELSE posts.author_headline END,
          -- A post met in the feed and later found on the saved page is a saved
          -- post that also happened to scroll by. The stronger fact wins.
          source         = CASE WHEN excluded.source = 'saved' THEN 'saved' ELSE posts.source END,
          -- Fill a missing permalink, never replace a good one with a blank.
          -- Without this, re-reading a post captured before the URL parsing was
          -- fixed left it exactly as broken as it was.
          post_url       = CASE WHEN COALESCE(posts.post_url, '') = ''
                                THEN excluded.post_url ELSE posts.post_url END,
          raw_html_snippet = CASE WHEN COALESCE(posts.raw_html_snippet, '') = ''
                                THEN excluded.raw_html_snippet ELSE posts.raw_html_snippet END
      `);
      try {
        for (const p of posts) {
          await stmt.query(
            p.post_id,
            p.content_hash,
            p.author_name,
            p.author_headline,
            p.author_url,
            p.post_url,
            p.text,
            JSON.stringify(p.links ?? []),
            p.media_present,
            p.reactions,
            p.comments_count,
            p.reposts,
            p.posted_at_text,
            p.is_repost,
            p.reposted_by,
            p.captured_at,
            p.first_seen_at,
            keepHtml ? (p.raw_html_snippet ?? '').slice(0, HTML_SNIPPET_LIMIT) : '',
            p.source ?? 'feed',
          );
          if (existing.has(p.post_id)) updated++;
          else inserted++;
        }
      } finally {
        await stmt.close();
      }
    }

    if (activity.length > 0) {
      const stmt = await conn.prepare(`
        INSERT INTO activity (
          activity_id, type, target_post_id, target_author, my_comment_text, dwell_ms, "at"
        ) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (activity_id) DO UPDATE SET
          dwell_ms = GREATEST(COALESCE(activity.dwell_ms, 0), COALESCE(excluded.dwell_ms, 0)),
          "at"     = LEAST(activity."at", excluded."at")
      `);
      try {
        for (const a of activity) {
          await stmt.query(
            activityId(a),
            a.type,
            a.target_post_id,
            a.target_author,
            a.my_comment_text ?? '',
            a.dwell_ms,
            a.at,
          );
          activityCount++;
        }
      } finally {
        await stmt.close();
      }
    }

    merged = await absorbHashRows(posts);
  });

  await checkpoint();
  return { inserted, updated, activity: activityCount, merged };
}

/**
 * Groups a day's posts into stories.
 *
 * Unanalyzed posts still cluster — on exact content hash — so the digest is
 * useful before the first LLM pass ever runs.
 */
/**
 * Folds a post's old hash-keyed row into its real one.
 *
 * A post captured before its permalink could be parsed was stored under
 * `hash:<content_hash>`, because that is what you use when there is no URN. Once
 * the URN *is* found the same post arrives under a different primary key — so a
 * re-read produced a second row rather than repairing the first, and every post
 * in the archive would eventually exist twice: once linkless, once linked.
 *
 * `content_hash` is what makes the repair possible: it is stable across both
 * captures, so the old row can be identified, drained of everything worth
 * keeping, and dropped. Returns how many rows were absorbed.
 */
async function absorbHashRows(posts: Post[]): Promise<number> {
  const real = posts.filter((p) => !p.post_id.startsWith('hash:') && p.content_hash);
  if (real.length === 0) return 0;

  const { conn } = await getDb();
  let merged = 0;

  for (const post of real) {
    const legacyId = `hash:${post.content_hash}`;
    const old = await queryOne<{
      first_seen_at: number;
      seen_count: number;
      post_url: string;
      raw_html_snippet: string;
    }>(
      `SELECT first_seen_at, seen_count, post_url, raw_html_snippet
         FROM posts WHERE post_id = ?`,
      [legacyId],
    );
    if (!old) continue;

    // The earlier sighting is the true one — "when did this reach me" must not
    // jump forward just because the id changed.
    await conn.query(
      `UPDATE posts SET
         first_seen_at    = LEAST(first_seen_at, ${Number(old.first_seen_at)}),
         seen_count       = seen_count + ${Number(old.seen_count) || 1},
         post_url         = CASE WHEN COALESCE(post_url, '') = ''
                                 THEN '${(old.post_url ?? '').replace(/'/g, "''")}'
                                 ELSE post_url END
       WHERE post_id = '${post.post_id.replace(/'/g, "''")}'`,
    );

    // Anything the reader did to the old row belongs to the new one. The id is
    // recomputed rather than re-pointed, because it is derived from the target.
    const acts = await queryRows<ActivityRowRaw>(
      `SELECT type, target_author, my_comment_text, dwell_ms, "at"
         FROM activity WHERE target_post_id = ?`,
      [legacyId],
    );
    for (const act of acts) {
      const moved: Activity = {
        type: act.type as Activity['type'],
        target_post_id: post.post_id,
        target_author: act.target_author,
        my_comment_text: act.my_comment_text,
        dwell_ms: act.dwell_ms,
        at: act.at,
      };
      const stmt = await conn.prepare(
        `INSERT INTO activity (activity_id, type, target_post_id, target_author,
                               my_comment_text, dwell_ms, "at")
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT (activity_id) DO UPDATE SET
           dwell_ms = GREATEST(COALESCE(activity.dwell_ms, 0), COALESCE(excluded.dwell_ms, 0)),
           "at"     = LEAST(activity."at", excluded."at")`,
      );
      try {
        await stmt.query(
          activityId(moved),
          moved.type,
          moved.target_post_id,
          moved.target_author,
          moved.my_comment_text,
          moved.dwell_ms,
          moved.at,
        );
      } finally {
        await stmt.close();
      }
    }

    await conn.query(`DELETE FROM activity WHERE target_post_id = '${legacyId}'`);
    await conn.query(`DELETE FROM post_analysis WHERE post_id = '${legacyId}'`);
    await conn.query(`DELETE FROM posts WHERE post_id = '${legacyId}'`);
    merged++;
  }
  return merged;
}

interface ActivityRowRaw {
  type: string;
  target_author: string;
  my_comment_text: string;
  dwell_ms: number | null;
  at: number;
}

export function buildClusters(posts: AnalyzedPost[]): Cluster[] {
  const groups = new Map<string, AnalyzedPost[]>();
  for (const post of posts) {
    const key = post.analysis?.dup_cluster_id ?? `hash:${post.content_hash}`;
    const list = groups.get(key);
    if (list) list.push(post);
    else groups.set(key, [post]);
  }

  const clusters: Cluster[] = [];
  for (const [dup_cluster_id, members] of groups) {
    const ranked = [...members].sort((a, b) => {
      const byUseful = (b.analysis?.usefulness ?? 0) - (a.analysis?.usefulness ?? 0);
      if (byUseful !== 0) return byUseful;
      const byUnique = (b.analysis?.uniqueness ?? 0) - (a.analysis?.uniqueness ?? 0);
      if (byUnique !== 0) return byUnique;
      // Prefer the original over the echo, then the longest rendering.
      if (a.is_repost !== b.is_repost) return a.is_repost ? 1 : -1;
      return b.text.length - a.text.length;
    });
    const representative = ranked[0]!;
    clusters.push({
      dup_cluster_id,
      bucket_id: representative.analysis?.bucket_id ?? '',
      bucket_label: representative.bucket_label ?? 'Unsorted',
      representative,
      duplicates: ranked.slice(1),
      // The story is worth exactly what its best post is worth — that is the one
      // the reader opens. Averaging across members would penalise a good story
      // for being widely reposted, which is precisely backwards.
      score: representative.analysis?.usefulness ?? 0,
    });
  }

  return clusters.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.duplicates.length - a.duplicates.length;
  });
}

export async function getDigest(day: string, threshold: number): Promise<DigestDay> {
  const { start, end } = dayBounds(day);
  const rows = await queryRows<PostRow>(
    `SELECT ${POST_SELECT} ${POST_FROM}
     WHERE p.first_seen_at >= ? AND p.first_seen_at < ?
     ORDER BY p.first_seen_at DESC`,
    [start, end],
  );
  const posts = rows.map(rowToAnalyzedPost);
  const clusters = buildClusters(posts);

  const byBucket = new Map<string, DigestBucket>();
  for (const cluster of clusters) {
    const id = cluster.bucket_id || 'unsorted';
    let bucket = byBucket.get(id);
    if (!bucket) {
      bucket = {
        bucket_id: id,
        label: cluster.bucket_label || 'Unsorted',
        description: '',
        clusters: [],
      };
      byBucket.set(id, bucket);
    }
    bucket.clusters.push(cluster);
  }

  const descriptions = new Map(
    (await getBuckets()).map((b) => [b.bucket_id, b.description] as const),
  );
  for (const bucket of byBucket.values()) {
    bucket.description = descriptions.get(bucket.bucket_id) ?? '';
  }

  // Unsorted always sinks to the bottom; otherwise best average score first.
  const buckets = [...byBucket.values()].sort((a, b) => {
    if ((a.bucket_id === 'unsorted') !== (b.bucket_id === 'unsorted')) {
      return a.bucket_id === 'unsorted' ? 1 : -1;
    }
    const aBest = a.clusters[0]?.score ?? 0;
    const bBest = b.clusters[0]?.score ?? 0;
    return bBest - aBest;
  });

  return {
    day,
    post_count: posts.length,
    cluster_count: clusters.length,
    duplicate_count: posts.length - clusters.length,
    worth_reading_count: clusters.filter((c) => c.score >= threshold).length,
    unanalyzed_count: posts.filter((p) => !p.analysis).length,
    buckets,
  };
}

/* ------------------------------------------------------------------ topics */

/**
 * Topics over a window of the archive.
 *
 * Defaults to everything, because a topic that stopped being active is still a
 * topic and the shape of the whole collection is the point. `from` narrows it —
 * which is also the answer to "why does this show far more than the digest": the
 * digest is one day, this is the archive.
 */
export async function getTopics(
  limit: number,
  from: string | null = null,
  now = Date.now(),
): Promise<TopicsOverview> {
  const where = from ? `WHERE p.first_seen_at >= ${dayBounds(from).start}` : '';
  const rows = await queryRows<TopicRow>(
    `SELECT p.post_id, p.text, p.author_name, p.first_seen_at, p.source, b.label AS bucket_label
     FROM posts p
     LEFT JOIN post_analysis a ON a.post_id = p.post_id
     LEFT JOIN buckets b ON b.bucket_id = a.bucket_id
     ${where}
     ORDER BY p.first_seen_at DESC`,
  );
  const topics = extractTopics(
    rows.map((r) => ({ post_id: r.post_id, text: r.text, bucket_label: r.bucket_label })),
    { limit },
  );
  return summariseTopics(rows, topics, now);
}

/**
 * Everything in one topic, newest first.
 *
 * `knownIds` is the fast path: the Topics page already received the post ids
 * with the summary, so opening a card does not have to re-derive every topic in
 * the archive just to resolve one id. Without it a click cost as much as
 * loading the whole page a second time.
 */
export async function getTopicPosts(
  topicId: string,
  limit: number,
  knownIds?: string[],
): Promise<SearchResult> {
  let postIds = knownIds ?? [];

  if (postIds.length === 0) {
    const rows = await queryRows<TopicRow>(
      `SELECT p.post_id, p.text, p.author_name, p.first_seen_at, p.source, b.label AS bucket_label
       FROM posts p
       LEFT JOIN post_analysis a ON a.post_id = p.post_id
       LEFT JOIN buckets b ON b.bucket_id = a.bucket_id
       ORDER BY p.first_seen_at DESC`,
    );
    const topics = extractTopics(
      rows.map((r) => ({ post_id: r.post_id, text: r.text, bucket_label: r.bucket_label })),
      { limit: 400 },
    );
    postIds = topics.find((t) => t.topic_id === topicId)?.post_ids ?? [];
  }
  if (postIds.length === 0) return { rows: [], total: 0 };

  const ids = postIds.slice(0, Math.max(1, Math.min(400, limit)));
  const placeholders = ids.map(() => '?').join(',');
  const full = await queryRows<PostRow>(
    `SELECT ${POST_SELECT} ${POST_FROM}
     WHERE p.post_id IN (${placeholders})
     ORDER BY p.first_seen_at DESC`,
    ids,
  );
  return { rows: full.map(rowToAnalyzedPost), total: postIds.length };
}

export async function getDays(): Promise<DayIndexEntry[]> {
  const rows = await queryRows<{ ms: number; analyzed: number }>(
    `SELECT p.first_seen_at AS ms, CASE WHEN a.post_id IS NULL THEN 0 ELSE 1 END AS analyzed
     FROM posts p LEFT JOIN post_analysis a ON a.post_id = p.post_id`,
  );
  const byDay = new Map<string, DayIndexEntry>();
  for (const row of rows) {
    const day = dayKey(row.ms);
    const entry = byDay.get(day) ?? { day, post_count: 0, analyzed_count: 0 };
    entry.post_count++;
    entry.analyzed_count += row.analyzed;
    byDay.set(day, entry);
  }
  return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Escapes LIKE metacharacters so a user searching for "50%" finds "50%". */
function escapeLike(term: string): string {
  return term.replace(/([\\%_!])/g, '!$1');
}

export async function search(q: SearchQuery): Promise<SearchResult> {
  const where: string[] = [];
  const params: unknown[] = [];

  for (const term of q.q.split(/\s+/).filter(Boolean).slice(0, 8)) {
    const like = `%${escapeLike(term)}%`;
    where.push(
      `(p.text ILIKE ? ESCAPE '!' OR p.author_name ILIKE ? ESCAPE '!' OR p.author_headline ILIKE ? ESCAPE '!')`,
    );
    params.push(like, like, like);
  }
  if (q.author) {
    where.push(`p.author_name ILIKE ? ESCAPE '!'`);
    params.push(`%${escapeLike(q.author)}%`);
  }
  if (q.bucket_id) {
    where.push(`a.bucket_id = ?`);
    params.push(q.bucket_id);
  }
  if (q.from) {
    where.push(`p.first_seen_at >= ?`);
    params.push(dayBounds(q.from).start);
  }
  if (q.to) {
    where.push(`p.first_seen_at < ?`);
    params.push(dayBounds(q.to).end);
  }
  if (q.min_usefulness !== null) {
    where.push(`a.usefulness >= ?`);
    params.push(q.min_usefulness);
  }
  if (q.has_links) where.push(`p.links_json <> '[]'`);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const orderSql = {
    recent: 'p.first_seen_at DESC',
    oldest: 'p.first_seen_at ASC',
    useful: 'COALESCE(a.usefulness, -1) DESC, p.first_seen_at DESC',
    reactions: 'COALESCE(p.reactions, -1) DESC, p.first_seen_at DESC',
  }[q.sort];

  const total = Number(
    (await queryOne<{ n: number }>(`SELECT COUNT(*) AS n ${POST_FROM} ${whereSql}`, params))?.n ?? 0,
  );

  const rows = await queryRows<PostRow>(
    `SELECT ${POST_SELECT} ${POST_FROM} ${whereSql}
     ORDER BY ${orderSql}
     LIMIT ${Math.max(1, Math.min(200, q.limit))} OFFSET ${Math.max(0, q.offset)}`,
    params,
  );

  return { rows: rows.map(rowToAnalyzedPost), total };
}

export async function getBuckets(): Promise<Bucket[]> {
  return queryRows<Bucket>(`SELECT * FROM buckets ORDER BY label`);
}

export async function getStats(): Promise<CaptureStats> {
  const row = await queryOne<{
    total_posts: number;
    first_capture_at: number | null;
    last_capture_at: number | null;
    reseen_posts: number;
    linked_posts: number;
  }>(`SELECT COUNT(*) AS total_posts,
             MIN(first_seen_at) AS first_capture_at,
             MAX(captured_at) AS last_capture_at,
             COUNT(*) FILTER (WHERE seen_count > 1) AS reseen_posts,
             COUNT(*) FILTER (WHERE COALESCE(post_url, '') <> '') AS linked_posts
      FROM posts`);

  const activityRow = await queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM activity`);
  const analyzedRow = await queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM post_analysis`);

  return {
    total_posts: Number(row?.total_posts ?? 0),
    total_activity: Number(activityRow?.n ?? 0),
    analyzed_posts: Number(analyzedRow?.n ?? 0),
    first_capture_at: row?.first_capture_at ?? null,
    last_capture_at: row?.last_capture_at ?? null,
    reseen_posts: Number(row?.reseen_posts ?? 0),
    linked_posts: Number(row?.linked_posts ?? 0),
    db_bytes: await databaseBytes(),
  };
}

export async function getRecentActivity(limit: number): Promise<ActivityRow[]> {
  return queryRows<ActivityRow>(
    `SELECT act.type, act.target_post_id, act.target_author, act.my_comment_text,
            act.dwell_ms, act."at",
            COALESCE(p.text, '') AS post_text,
            COALESCE(p.author_name, act.target_author) AS post_author
     FROM activity act
     LEFT JOIN posts p ON p.post_id = act.target_post_id
     ORDER BY act."at" DESC
     LIMIT ${Math.max(1, Math.min(500, limit))}`,
  );
}

export async function pendingAnalysisCount(): Promise<number> {
  const row = await queryOne<{ n: number }>(
    `SELECT COUNT(*) AS n FROM posts p
     LEFT JOIN post_analysis a ON a.post_id = p.post_id
     WHERE a.post_id IS NULL`,
  );
  return Number(row?.n ?? 0);
}

/** Posts the organize pass hasn't judged yet, oldest first so nothing starves. */
export async function getPendingPosts(limit: number | null): Promise<Post[]> {
  const rows = await queryRows<PostRow>(
    `SELECT ${POST_SELECT} ${POST_FROM}
     WHERE a.post_id IS NULL
     ORDER BY p.first_seen_at ASC
     ${limit === null ? '' : `LIMIT ${Math.max(1, limit)}`}`,
  );
  return rows.map(rowToAnalyzedPost);
}

/**
 * Cluster ids already assigned to the given content hashes. Lets a new pass
 * join yesterday's cluster instead of forking a second one for the same story.
 */
export async function getClusterIdsByContentHash(
  hashes: string[],
): Promise<Map<string, string>> {
  if (hashes.length === 0) return new Map();
  const placeholders = hashes.map(() => '?').join(',');
  const rows = await queryRows<{ content_hash: string; dup_cluster_id: string }>(
    `SELECT p.content_hash, MIN(a.dup_cluster_id) AS dup_cluster_id
     FROM posts p JOIN post_analysis a ON a.post_id = p.post_id
     WHERE p.content_hash IN (${placeholders})
     GROUP BY p.content_hash`,
    hashes,
  );
  return new Map(rows.map((r) => [r.content_hash, r.dup_cluster_id] as const));
}

/**
 * Everything the profile pass reasons from: what the reader engaged with, and
 * who fills their feed. Bounded so the prompt stays cheap.
 */
export async function getProfileEvidence(since: number, limit = 40) {
  const engaged = await queryRows<{
    type: string;
    my_comment_text: string;
    author_name: string;
    text: string;
    dwell_ms: number | null;
  }>(
    `SELECT act.type, act.my_comment_text,
            COALESCE(p.author_name, act.target_author) AS author_name,
            COALESCE(p.text, '') AS text,
            act.dwell_ms
     FROM activity act
     LEFT JOIN posts p ON p.post_id = act.target_post_id
     WHERE act."at" >= ?
     ORDER BY act."at" DESC
     LIMIT ${limit * 3}`,
    [since],
  );

  const topAuthors = await queryRows<{ author: string; headline: string; count: number }>(
    `SELECT author_name AS author,
            ANY_VALUE(author_headline) AS headline,
            COUNT(*) AS count
     FROM posts
     WHERE first_seen_at >= ? AND author_name <> ''
     GROUP BY author_name
     ORDER BY count DESC
     LIMIT 15`,
    [since],
  );

  const take = <T>(rows: T[]) => rows.slice(0, limit);
  return {
    likedPosts: take(
      engaged
        .filter((r) => r.type === 'like' && r.text)
        .map((r) => ({ author: r.author_name, text: r.text })),
    ),
    commentedPosts: take(
      engaged
        .filter((r) => r.type === 'comment')
        .map((r) => ({ author: r.author_name, text: r.text, comment: r.my_comment_text })),
    ),
    // A long pause on a post is a weaker signal than a like, so ask for less of it.
    dwelledPosts: take(
      engaged
        .filter((r) => r.type === 'dwell' && (r.dwell_ms ?? 0) > 8000 && r.text)
        .map((r) => ({ author: r.author_name, text: r.text })),
    ).slice(0, 15),
    topAuthors: topAuthors.map((a) => ({
      author: a.author,
      headline: a.headline ?? '',
      count: Number(a.count),
    })),
  };
}

export async function saveAnalysis(
  analyses: PostAnalysis[],
  buckets: Bucket[],
): Promise<{ count: number }> {
  const { conn } = await getDb();
  await transaction(async () => {
    if (buckets.length > 0) {
      const stmt = await conn.prepare(
        `INSERT INTO buckets (bucket_id, label, description, created_by, created_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT (bucket_id) DO UPDATE SET
           label = excluded.label,
           description = CASE WHEN length(excluded.description) > 0
                              THEN excluded.description ELSE buckets.description END`,
      );
      try {
        for (const b of buckets) {
          await stmt.query(b.bucket_id, b.label, b.description, b.created_by, b.created_at);
        }
      } finally {
        await stmt.close();
      }
    }

    if (analyses.length > 0) {
      const stmt = await conn.prepare(
        `INSERT INTO post_analysis (
           post_id, bucket_id, dup_cluster_id, usefulness, authenticity, uniqueness,
           claim_flags_json, rationale, analyzed_at, model
         ) VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (post_id) DO UPDATE SET
           bucket_id = excluded.bucket_id,
           dup_cluster_id = excluded.dup_cluster_id,
           usefulness = excluded.usefulness,
           authenticity = excluded.authenticity,
           uniqueness = excluded.uniqueness,
           claim_flags_json = excluded.claim_flags_json,
           rationale = excluded.rationale,
           analyzed_at = excluded.analyzed_at,
           model = excluded.model`,
      );
      try {
        for (const a of analyses) {
          await stmt.query(
            a.post_id,
            a.bucket_id,
            a.dup_cluster_id,
            a.usefulness,
            a.authenticity,
            a.uniqueness,
            JSON.stringify(a.claim_flags ?? []),
            a.rationale,
            a.analyzed_at,
            a.model,
          );
        }
      } finally {
        await stmt.close();
      }
    }
  });

  await checkpoint();
  return { count: analyses.length };
}

/** Everything, as JSON. Local-first only means anything if you can walk away with it. */
export async function exportAll(): Promise<string> {
  const [posts, activity, buckets, analysis] = await Promise.all([
    queryRows<Record<string, unknown>>(`SELECT * FROM posts ORDER BY first_seen_at`),
    queryRows<Record<string, unknown>>(`SELECT * FROM activity ORDER BY "at"`),
    queryRows<Record<string, unknown>>(`SELECT * FROM buckets ORDER BY label`),
    queryRows<Record<string, unknown>>(`SELECT * FROM post_analysis ORDER BY analyzed_at`),
  ]);
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      schema_version: (await getDb()).schema_version,
      counts: {
        posts: posts.length,
        activity: activity.length,
        buckets: buckets.length,
        analysis: analysis.length,
      },
      posts,
      activity,
      buckets,
      post_analysis: analysis,
    },
    null,
    2,
  );
}

export async function wipe(): Promise<void> {
  const { conn } = await getDb();
  for (const table of ['post_analysis', 'buckets', 'activity', 'posts']) {
    await conn.query(`DELETE FROM ${table}`);
  }
  await checkpoint();
}
