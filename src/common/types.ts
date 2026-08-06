/** Core data model. Shared by the content script, the DB layer, and the UI. */

/** A post as scraped from the rendered feed. Never fetched, only read off-screen. */
export interface Post {
  /** LinkedIn URN when the DOM exposes one, else `hash:<content hash>`. */
  post_id: string;
  /** Stable hash of author + text. Catches the same story reposted under new URNs. */
  content_hash: string;
  author_name: string;
  author_headline: string;
  author_url: string;
  /** Canonical permalink, when derivable from the URN. */
  post_url: string;
  text: string;
  /** Outbound links found in the post body. */
  links: string[];
  media_present: boolean;
  /** Non-null only when LinkedIn rendered a count; 0 and "absent" are different. */
  reactions: number | null;
  comments_count: number | null;
  reposts: number | null;
  /** LinkedIn's relative timestamp as displayed, e.g. "2d". Not parsed — it lies. */
  posted_at_text: string;
  is_repost: boolean;
  /** For reposts, the account that pressed repost (the original author is `author_name`). */
  reposted_by: string;
  /** Milliseconds since epoch. */
  captured_at: number;
  first_seen_at: number;
  /** Optional truncated outerHTML, kept for selector-drift recovery. */
  raw_html_snippet: string;
  /** The page it was read from. Defaults to `feed` for anything captured before v2. */
  source: PostSource;
}

/**
 * `save` is the strongest interest signal LinkedIn produces — stronger than a
 * like, because saving is an act of intent rather than of politeness. It is read
 * off the saved-posts page rather than observed at the moment of saving, so it
 * arrives in bulk the first time that page is visited.
 */
export type ActivityType = 'like' | 'comment' | 'follow' | 'dwell' | 'save';

/**
 * Which LinkedIn surface a post was read from.
 *
 * `saved` is the one that matters: reading `/my-items/saved-posts` gives an
 * archive on day one instead of after three weeks of scrolling, and turns the
 * pitch from a promise into a payoff.
 */
export type PostSource = 'feed' | 'saved' | 'activity' | 'search' | 'other';

/** Something the user did, observed passively. Never something we did for them. */
export interface Activity {
  type: ActivityType;
  target_post_id: string;
  /** Author of the post acted on — lets the profile pass reason about people. */
  target_author: string;
  /** Only populated for `comment`, and only from the user's own composer. */
  my_comment_text: string;
  /** For `dwell`, milliseconds the post was ≥50% visible. */
  dwell_ms: number | null;
  at: number;
}

export interface Bucket {
  bucket_id: string;
  label: string;
  description: string;
  created_by: 'llm' | 'user';
  created_at: number;
}

/** LLM verdict for one post. One row per post per model run. */
export interface PostAnalysis {
  post_id: string;
  bucket_id: string;
  /** Posts telling the same story share a cluster id. Singletons get their own. */
  dup_cluster_id: string;
  /** All three are 1–10. */
  usefulness: number;
  authenticity: number;
  uniqueness: number;
  /** Specific factual claims the model thinks a reader should verify. */
  claim_flags: string[];
  /** One-line reason, shown in the digest so the ranking isn't a black box. */
  rationale: string;
  analyzed_at: number;
  model: string;
}

/** A post joined with its analysis, as the digest consumes it. */
export interface AnalyzedPost extends Post {
  analysis: PostAnalysis | null;
  bucket_label: string | null;
}

/** One deduplicated story: the best post plus everything that echoed it. */
export interface Cluster {
  dup_cluster_id: string;
  bucket_id: string;
  bucket_label: string;
  /** Highest-scoring member — the one worth reading. */
  representative: AnalyzedPost;
  duplicates: AnalyzedPost[];
  /** Mean usefulness across members, used to order the digest. */
  score: number;
}

export interface DigestBucket {
  bucket_id: string;
  label: string;
  description: string;
  clusters: Cluster[];
}

export interface DigestDay {
  /** `YYYY-MM-DD` in the user's local timezone. */
  day: string;
  post_count: number;
  cluster_count: number;
  duplicate_count: number;
  worth_reading_count: number;
  buckets: DigestBucket[];
  /** Posts captured that day that the organize pass hasn't seen yet. */
  unanalyzed_count: number;
}

/* ------------------------------------------------------------------ topics */

/** One self-organized bucket, as the Topics page consumes it. */
export interface TopicSummary {
  topic_id: string;
  /** The posts behind it, so a caller can fetch them without re-deriving. */
  post_ids: string[];
  label: string;
  post_count: number;
  /** Posts first seen in the last seven days — what makes a topic feel alive. */
  new_count: number;
  /** Posts you saved on LinkedIn. Intent, not politeness. */
  saved_count: number;
  /** Most recent capture in this topic, ms epoch. */
  last_seen_at: number;
  /** Named by the organize pass rather than found lexically. */
  from_model: boolean;
  /** Written as a hashtag by an author. */
  from_hashtag: boolean;
  /** A few authors who post about it, for the card's second line. */
  authors: string[];
  /** Opening line of the most recent post, for the card's preview. */
  preview: string;
}

export interface TopicsOverview {
  topics: TopicSummary[];
  total_posts: number;
  total_saved: number;
  /** Posts captured in the last seven days. */
  new_posts: number;
  first_capture_at: number | null;
  /** Posts that matched no topic at all. */
  untopiced: number;
  /**
   * Posts in at least one topic.
   *
   * Deliberately not the sum of the card counts, which is larger: a post about
   * fine-tuning an LLM with GRPO belongs in all three of those topics, and
   * counting it once per topic is correct. Adding the cards up and comparing to
   * the archive total is the obvious thing a reader does, so the page has to say
   * which number is which.
   */
  covered: number;
}

export type LlmProviderId = 'anthropic' | 'openai' | 'ollama';

/** Ollama runs on the user's own machine: no key, no egress, no cost. */
export const LOCAL_PROVIDERS: ReadonlySet<LlmProviderId> = new Set<LlmProviderId>(['ollama']);

export function isLocalProvider(provider: LlmProviderId): boolean {
  return LOCAL_PROVIDERS.has(provider);
}

export interface Settings {
  provider: LlmProviderId;
  anthropic_api_key: string;
  openai_api_key: string;
  /** Where the local Ollama server is listening. */
  ollama_base_url: string;
  /** Model id string. Defaults to a Haiku-class model to hit the cost target. */
  model: string;
  /** Posts per LLM request. 25–50 keeps cost down without blowing the context. */
  batch_size: number;
  /** Human-readable, user-editable taste model. The opposite of a black box. */
  profile_md: string;
  /** Capture toggle — flipping this off makes the content script inert. */
  capture_enabled: boolean;
  /** Keep a truncated HTML snippet per post for selector-drift recovery. */
  keep_html_snippets: boolean;
  /** Show the small capture pill in the corner of LinkedIn. */
  show_capture_indicator: boolean;
  /** Minimum usefulness for a cluster to land in "worth reading". */
  worth_reading_threshold: number;
  /** ms epoch of the last completed organize pass. */
  last_organized_at: number;
  /** Ask before every organize pass rather than running on a schedule. */
  auto_organize: boolean;
}

export const DEFAULT_MODEL: Record<LlmProviderId, string> = {
  // Haiku-class keeps a normal day of use well under the $0.05 target.
  anthropic: 'claude-haiku-4-5',
  openai: 'gpt-4.1-mini',
  // Whatever the user has pulled; Settings can list what's actually installed.
  ollama: 'qwen2.5:7b',
};

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export const DEFAULT_SETTINGS: Settings = {
  provider: 'anthropic',
  anthropic_api_key: '',
  openai_api_key: '',
  ollama_base_url: DEFAULT_OLLAMA_URL,
  model: DEFAULT_MODEL.anthropic,
  batch_size: 30,
  profile_md: '',
  capture_enabled: true,
  keep_html_snippets: true,
  show_capture_indicator: true,
  worth_reading_threshold: 7,
  last_organized_at: 0,
  auto_organize: false,
};

export interface CaptureStats {
  total_posts: number;
  total_activity: number;
  analyzed_posts: number;
  first_capture_at: number | null;
  last_capture_at: number | null;
  /** Posts seen more than once — the raw repetition rate of the feed. */
  reseen_posts: number;
  /** Posts with a permalink back to the original. */
  linked_posts: number;
  db_bytes: number | null;
}
