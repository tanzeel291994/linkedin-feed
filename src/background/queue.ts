/**
 * Write-ahead queue for captures.
 *
 * The content script hands posts to the service worker, which can be torn down
 * at any moment, and the database lives in an offscreen document that may not
 * exist yet. Parking captures in `chrome.storage.local` first means a worker
 * restart mid-scroll costs nothing.
 */
import type { Activity, Post } from '@/common/types';
import { log } from '@/common/log';

const QUEUE_KEY = 'capture_queue';
/** Bounded so a runaway page can't fill the profile's disk quota. */
const MAX_QUEUED_POSTS = 5000;
const MAX_QUEUED_ACTIVITY = 5000;

export interface QueueState {
  posts: Post[];
  activity: Activity[];
}

async function read(): Promise<QueueState> {
  const stored = await chrome.storage.local.get(QUEUE_KEY);
  const q = stored[QUEUE_KEY] as QueueState | undefined;
  return { posts: q?.posts ?? [], activity: q?.activity ?? [] };
}

async function write(state: QueueState): Promise<void> {
  await chrome.storage.local.set({ [QUEUE_KEY]: state });
}

/**
 * Appends to the queue, collapsing repeat sightings of the same post within the
 * queue itself — scrolling past the same card three times before a flush should
 * not cost three rows of work.
 */
export async function enqueue(posts: Post[], activity: Activity[]): Promise<number> {
  const state = await read();

  const byId = new Map(state.posts.map((p) => [p.post_id, p] as const));
  for (const post of posts) {
    const existing = byId.get(post.post_id);
    if (existing) {
      // Keep the fullest rendering and the freshest engagement counts.
      byId.set(post.post_id, {
        ...existing,
        ...post,
        text: post.text.length > existing.text.length ? post.text : existing.text,
        links: post.text.length > existing.text.length ? post.links : existing.links,
        first_seen_at: Math.min(existing.first_seen_at, post.first_seen_at),
      });
    } else {
      byId.set(post.post_id, post);
    }
  }

  const next: QueueState = {
    posts: [...byId.values()].slice(-MAX_QUEUED_POSTS),
    activity: [...state.activity, ...activity].slice(-MAX_QUEUED_ACTIVITY),
  };
  await write(next);
  return next.posts.length + next.activity.length;
}

/**
 * Hands the whole queue to `sink`. The queue is cleared only after the sink
 * resolves, and anything that arrived meanwhile is preserved — at-least-once
 * delivery, which the database's upserts make idempotent.
 */
export async function drain(
  sink: (batch: QueueState) => Promise<void>,
): Promise<{ posts: number; activity: number }> {
  const batch = await read();
  if (batch.posts.length === 0 && batch.activity.length === 0) {
    return { posts: 0, activity: 0 };
  }

  await sink(batch);

  const sentPosts = new Set(batch.posts.map((p) => p.post_id));
  const current = await read();
  await write({
    posts: current.posts.filter((p) => !sentPosts.has(p.post_id)),
    activity: current.activity.slice(batch.activity.length),
  });

  log.debug(`flushed ${batch.posts.length} posts, ${batch.activity.length} activity`);
  return { posts: batch.posts.length, activity: batch.activity.length };
}

export async function depth(): Promise<number> {
  const state = await read();
  return state.posts.length + state.activity.length;
}

export async function clear(): Promise<void> {
  await chrome.storage.local.remove(QUEUE_KEY);
}
