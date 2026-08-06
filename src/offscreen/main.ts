/**
 * The offscreen document: sole owner of the DuckDB connection, and the only
 * place that talks to an LLM provider.
 *
 * It answers `target: 'offscreen'` messages forwarded by the service worker and
 * ignores everything else, so the SW's own inbound traffic doesn't bounce back.
 */
import {
  isFeedOrgMessage,
  type BroadcastMessage,
  type DbApi,
  type DbMethod,
  type DbRequest,
  type OrganizeProgress,
} from '@/common/messages';
import { errorMessage, log } from '@/common/log';
import * as dao from '@/db/dao';
import { getDb } from '@/db/duck';
import { runOrganizePass } from '@/llm/organize';
import { bootstrapProfile, refineProfile } from '@/llm/profile';

/** Progress ticks are best-effort: no listener is a normal, quiet state. */
export function broadcastProgress(progress: OrganizeProgress): void {
  const msg: BroadcastMessage = {
    __feedorg: true,
    target: 'broadcast',
    kind: 'organize-progress',
    progress,
  };
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function broadcastDataChanged(): void {
  const msg: BroadcastMessage = {
    __feedorg: true,
    target: 'broadcast',
    kind: 'data-changed',
  };
  chrome.runtime.sendMessage(msg).catch(() => {});
}

const handlers: { [M in DbMethod]: (params: DbApi[M]['params']) => Promise<DbApi[M]['result']> } = {
  async init() {
    const { persisted, schema_version } = await getDb();
    return { persisted, schema_version };
  },

  async ingest({ posts, activity, keep_html }) {
    const result = await dao.ingest(posts, activity, keep_html);
    if (result.inserted > 0) broadcastDataChanged();
    return result;
  },

  digest: ({ day, worth_reading_threshold }) => dao.getDigest(day, worth_reading_threshold),
  days: () => dao.getDays(),
  topics: ({ limit, from }) => dao.getTopics(limit, from),
  topicPosts: ({ topic_id, limit, post_ids }) => dao.getTopicPosts(topic_id, limit, post_ids),
  search: (q) => dao.search(q),
  stats: () => dao.getStats(),
  buckets: () => dao.getBuckets(),
  recentActivity: ({ limit }) => dao.getRecentActivity(limit),

  async pendingAnalysisCount() {
    return { count: await dao.pendingAnalysisCount() };
  },

  async saveAnalysis({ analyses, buckets }) {
    const result = await dao.saveAnalysis(analyses, buckets);
    broadcastDataChanged();
    return result;
  },

  async organize({ settings, limit }) {
    const result = await runOrganizePass(settings, limit, broadcastProgress);
    broadcastDataChanged();
    return result;
  },

  bootstrapProfile: ({ settings, seed }) => bootstrapProfile(settings, seed),
  refineProfile: ({ settings }) => refineProfile(settings),

  async exportAll() {
    return { json: await dao.exportAll() };
  },

  async wipe() {
    await dao.wipe();
    broadcastDataChanged();
    return { ok: true as const };
  },
};

async function dispatch(req: DbRequest): Promise<unknown> {
  const handler = handlers[req.method] as
    | ((params: unknown) => Promise<unknown>)
    | undefined;
  if (!handler) throw new Error(`Unknown DB method: ${req.method}`);
  return handler(req.params);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!isFeedOrgMessage(msg) || msg.target !== 'offscreen' || msg.kind !== 'db') return;

  dispatch(msg as DbRequest)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => {
      log.error(`db.${(msg as DbRequest).method} failed`, err);
      sendResponse({ ok: false, error: errorMessage(err) });
    });
  return true; // keep the channel open for the async reply
});

// Warm the database as soon as the document exists, so the first real call
// doesn't also pay for wasm instantiation.
getDb().catch((err) => log.error('database bootstrap failed', err));
