/**
 * Schema and migrations.
 *
 * Deliberately boring: an integer version in a table, an ordered list of
 * migrations, apply everything newer than what's on disk. List-typed columns are
 * stored as JSON strings rather than DuckDB `VARCHAR[]` — it keeps the
 * prepared-statement binding trivial and survives round-tripping through export.
 */

export const SCHEMA_VERSION = 3;

export interface Migration {
  version: number;
  statements: string[];
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS posts (
         post_id          VARCHAR PRIMARY KEY,
         content_hash     VARCHAR NOT NULL,
         author_name      VARCHAR NOT NULL DEFAULT '',
         author_headline  VARCHAR NOT NULL DEFAULT '',
         author_url       VARCHAR NOT NULL DEFAULT '',
         post_url         VARCHAR NOT NULL DEFAULT '',
         text             VARCHAR NOT NULL DEFAULT '',
         links_json       VARCHAR NOT NULL DEFAULT '[]',
         media_present    BOOLEAN NOT NULL DEFAULT FALSE,
         reactions        INTEGER,
         comments_count   INTEGER,
         reposts          INTEGER,
         posted_at_text   VARCHAR NOT NULL DEFAULT '',
         is_repost        BOOLEAN NOT NULL DEFAULT FALSE,
         reposted_by      VARCHAR NOT NULL DEFAULT '',
         captured_at      BIGINT  NOT NULL,
         first_seen_at    BIGINT  NOT NULL,
         seen_count       INTEGER NOT NULL DEFAULT 1,
         raw_html_snippet VARCHAR NOT NULL DEFAULT ''
       )`,
      `CREATE INDEX IF NOT EXISTS idx_posts_first_seen ON posts (first_seen_at)`,
      `CREATE INDEX IF NOT EXISTS idx_posts_hash ON posts (content_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_posts_author ON posts (author_name)`,

      // "at" is a reserved word in DuckDB (time-travel syntax), so it is quoted
      // here and at every reference. The column keeps the name the data model
      // specifies rather than being renamed around the parser.
      `CREATE TABLE IF NOT EXISTS activity (
         activity_id     VARCHAR PRIMARY KEY,
         type            VARCHAR NOT NULL,
         target_post_id  VARCHAR NOT NULL DEFAULT '',
         target_author   VARCHAR NOT NULL DEFAULT '',
         my_comment_text VARCHAR NOT NULL DEFAULT '',
         dwell_ms        INTEGER,
         "at"            BIGINT  NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_activity_at ON activity ("at")`,
      `CREATE INDEX IF NOT EXISTS idx_activity_target ON activity (target_post_id)`,

      `CREATE TABLE IF NOT EXISTS buckets (
         bucket_id   VARCHAR PRIMARY KEY,
         label       VARCHAR NOT NULL,
         description VARCHAR NOT NULL DEFAULT '',
         created_by  VARCHAR NOT NULL DEFAULT 'llm',
         created_at  BIGINT  NOT NULL
       )`,

      `CREATE TABLE IF NOT EXISTS post_analysis (
         post_id          VARCHAR PRIMARY KEY,
         bucket_id        VARCHAR NOT NULL,
         dup_cluster_id   VARCHAR NOT NULL,
         usefulness       INTEGER NOT NULL,
         authenticity     INTEGER NOT NULL,
         uniqueness       INTEGER NOT NULL,
         claim_flags_json VARCHAR NOT NULL DEFAULT '[]',
         rationale        VARCHAR NOT NULL DEFAULT '',
         analyzed_at      BIGINT  NOT NULL,
         model            VARCHAR NOT NULL DEFAULT ''
       )`,
      `CREATE INDEX IF NOT EXISTS idx_analysis_cluster ON post_analysis (dup_cluster_id)`,
      `CREATE INDEX IF NOT EXISTS idx_analysis_bucket ON post_analysis (bucket_id)`,
    ],
  },
  {
    // Which LinkedIn surface a post was read from.
    //
    // Everything used to be assumed to come from the feed. It doesn't: the
    // content script runs on every linkedin.com page, and the most valuable
    // surface turns out to be `/my-items/saved-posts` — a post you deliberately
    // saved is a stronger statement of interest than a like, and reading that
    // page once seeds an archive that would otherwise take weeks of scrolling
    // to accumulate.
    //
    // Existing rows predate the distinction and are backfilled to 'feed', which
    // is what they almost certainly were.
    // Added bare and backfilled in a second statement: DuckDB rejects
    // `ADD COLUMN … NOT NULL DEFAULT` outright — "Adding columns with
    // constraints not yet supported". Readers coalesce a NULL to 'feed'
    // anyway, so the backfill is tidiness rather than correctness.
    version: 2,
    statements: [
      `ALTER TABLE posts ADD COLUMN IF NOT EXISTS source VARCHAR`,
      `UPDATE posts SET source = 'feed' WHERE source IS NULL`,
      `CREATE INDEX IF NOT EXISTS idx_posts_source ON posts (source)`,
    ],
  },
  {
    // Recover permalinks the parser missed.
    //
    // Early versions only looked for a URN in a handful of named attributes, and
    // the server-driven feed exposes none of them — so posts were archived with
    // an empty `post_url` and no way back to the original. The URN is usually
    // still sitting in the HTML snippet kept for exactly this kind of recovery.
    //
    // Only when the snippet contains exactly one distinct URN. A card that
    // embeds a reshare holds two, and guessing between them would point the row
    // at a stranger's post — a confidently wrong link is worse than none.
    version: 3,
    statements: [
      `UPDATE posts
          SET post_url = 'https://www.linkedin.com/feed/update/'
                      || list_distinct(regexp_extract_all(
                           raw_html_snippet, 'urn:li:(?:activity|ugcPost|share):[0-9]+'))[1]
                      || '/'
        WHERE COALESCE(post_url, '') = ''
          AND COALESCE(raw_html_snippet, '') <> ''
          AND length(list_distinct(regexp_extract_all(
                raw_html_snippet, 'urn:li:(?:activity|ugcPost|share):[0-9]+'))) = 1`,
    ],
  },
];

export const BOOTSTRAP_SQL = `CREATE TABLE IF NOT EXISTS schema_version (
   version    INTEGER PRIMARY KEY,
   applied_at BIGINT NOT NULL
 )`;
