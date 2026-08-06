/**
 * Typed message protocol.
 *
 * Topology: the DuckDB instance lives in a single offscreen document, because an
 * MV3 service worker cannot spawn Web Workers and OPFS sync access handles are
 * exclusive — one writer only. Everything else (pages, content script) talks to
 * it through the service worker, which acts as router and keeps the offscreen
 * document alive for the duration of a call.
 *
 *   content script ─┐
 *   digest page    ─┼─▶ service worker ─▶ offscreen document ─▶ DuckDB ─▶ OPFS
 *   archive page   ─┤        (router)
 *   settings page  ─┘
 */
import type {
  Activity,
  AnalyzedPost,
  Bucket,
  CaptureStats,
  DigestDay,
  Post,
  PostAnalysis,
  Settings,
  TopicsOverview,
} from './types';

export interface SearchQuery {
  /** Free text, matched against post text, author, and headline. */
  q: string;
  author: string | null;
  bucket_id: string | null;
  /** Inclusive `YYYY-MM-DD` bounds, local time. */
  from: string | null;
  to: string | null;
  min_usefulness: number | null;
  has_links: boolean;
  sort: 'recent' | 'oldest' | 'useful' | 'reactions';
  limit: number;
  offset: number;
}

export interface SearchResult {
  rows: AnalyzedPost[];
  total: number;
}

export interface DayIndexEntry {
  day: string;
  post_count: number;
  analyzed_count: number;
}

export interface ActivityRow extends Activity {
  post_text: string;
  post_author: string;
}

export interface IngestResult {
  inserted: number;
  /** Re-seen posts. The gap between this and `inserted` is the feed's echo rate. */
  updated: number;
  activity: number;
  /** Old hash-keyed rows folded into a post that has since gained a permalink. */
  merged: number;
}

export interface OrganizeProgress {
  phase: 'idle' | 'collecting' | 'analyzing' | 'saving' | 'done' | 'error';
  batches_total: number;
  batches_done: number;
  posts_total: number;
  message: string;
  /** Running cost estimate in USD for this pass. */
  cost_usd: number;
}

export interface OrganizeResult {
  analyzed: number;
  buckets: number;
  clusters: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  model: string;
  errors: string[];
}

export interface ProfileProposal {
  /** Full proposed replacement text, so the user can diff and edit it. */
  proposed_md: string;
  /** Human-readable summary of what changed and why. */
  changes: string[];
  based_on_activity: number;
  based_on_posts: number;
}

/** Every DB/LLM operation the offscreen document exposes. */
export interface DbApi {
  init: { params: Record<string, never>; result: { schema_version: number; persisted: boolean } };
  ingest: { params: { posts: Post[]; activity: Activity[]; keep_html: boolean }; result: IngestResult };
  digest: { params: { day: string; worth_reading_threshold: number }; result: DigestDay };
  days: { params: Record<string, never>; result: DayIndexEntry[] };
  topics: { params: { limit: number; from: string | null }; result: TopicsOverview };
  topicPosts: {
    params: { topic_id: string; limit: number; post_ids?: string[] };
    result: SearchResult;
  };
  search: { params: SearchQuery; result: SearchResult };
  stats: { params: Record<string, never>; result: CaptureStats };
  buckets: { params: Record<string, never>; result: Bucket[] };
  recentActivity: { params: { limit: number }; result: ActivityRow[] };
  pendingAnalysisCount: { params: Record<string, never>; result: { count: number } };
  saveAnalysis: { params: { analyses: PostAnalysis[]; buckets: Bucket[] }; result: { count: number } };
  organize: { params: { settings: Settings; limit: number | null }; result: OrganizeResult };
  bootstrapProfile: { params: { settings: Settings; seed: string }; result: ProfileProposal };
  refineProfile: { params: { settings: Settings }; result: ProfileProposal };
  exportAll: { params: Record<string, never>; result: { json: string } };
  wipe: { params: Record<string, never>; result: { ok: true } };
}

export type DbMethod = keyof DbApi;

export interface DbRequest<M extends DbMethod = DbMethod> {
  __feedorg: true;
  target: 'sw' | 'offscreen';
  kind: 'db';
  method: M;
  params: DbApi[M]['params'];
}

/** Content script -> service worker. Fire-and-forget; the SW owns the durability. */
export interface CaptureRequest {
  __feedorg: true;
  target: 'sw';
  kind: 'capture';
  posts: Post[];
  activity: Activity[];
}

export interface CommandRequest {
  __feedorg: true;
  target: 'sw';
  kind: 'command';
  command:
    | 'flush'
    | 'open-digest'
    | 'settings-changed'
    | 'queue-depth'
    | 'get-diagnostics'
    | 'run-diagnostics';
}

/**
 * The content script handing its page-structure report to the worker.
 *
 * Diagnostics travel to the Settings page rather than only to the console:
 * a real browser has other extensions logging into the same console, and a
 * report you have to find among somebody else's stack traces is a report that
 * gets lost.
 */
export interface DiagnosticsRequest {
  __feedorg: true;
  target: 'sw';
  kind: 'diagnostics';
  report: string;
  url: string;
}

export interface StoredDiagnostics {
  report: string;
  url: string;
  at: number;
}

/** Service worker -> content script, to re-run diagnostics on demand. */
export interface ContentCommandRequest {
  __feedorg: true;
  target: 'content';
  kind: 'command';
  command: 'diagnose';
}

export type AnyRequest = DbRequest | CaptureRequest | CommandRequest | DiagnosticsRequest;

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

/** Offscreen -> everyone. Progress ticks during a long organize pass. */
export interface BroadcastMessage {
  __feedorg: true;
  target: 'broadcast';
  kind: 'organize-progress' | 'data-changed';
  progress?: OrganizeProgress;
}

export function isFeedOrgMessage(
  msg: unknown,
): msg is AnyRequest | BroadcastMessage | ContentCommandRequest {
  return typeof msg === 'object' && msg !== null && (msg as { __feedorg?: unknown }).__feedorg === true;
}

/**
 * Calls the DB from a page or the content script. Always goes through the
 * service worker so the offscreen document gets created on demand.
 */
export async function callDb<M extends DbMethod>(
  method: M,
  params: DbApi[M]['params'],
): Promise<DbApi[M]['result']> {
  const req: DbRequest<M> = { __feedorg: true, target: 'sw', kind: 'db', method, params };
  const res = (await chrome.runtime.sendMessage(req)) as Response<DbApi[M]['result']> | undefined;
  if (!res) throw new Error('No response from background worker (it may have been restarted).');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

export async function sendCommand(command: CommandRequest['command']): Promise<unknown> {
  const req: CommandRequest = { __feedorg: true, target: 'sw', kind: 'command', command };
  const res = (await chrome.runtime.sendMessage(req)) as Response<unknown> | undefined;
  if (!res) throw new Error('No response from background worker.');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
