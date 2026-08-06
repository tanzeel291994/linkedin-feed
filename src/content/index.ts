/**
 * The capture layer. Runs inside linkedin.com.
 *
 * Rules it must never break:
 *   - Passive only. It reads the DOM the user already scrolled to. It does not
 *     scroll, click, fetch, post, or follow anything. Every listener is
 *     `passive` and read-only; nothing here dispatches a synthetic event.
 *   - Silent failure. Anything that throws is swallowed. A missing headline is
 *     acceptable; a broken LinkedIn is not.
 */
import type { Activity, Post, PostSource } from '@/common/types';
import type { CaptureSummary } from './hud';
import {
  isFeedOrgMessage,
  type CaptureRequest,
  type ContentCommandRequest,
  type DiagnosticsRequest,
} from '@/common/messages';
import { attempt, log } from '@/common/log';
import { getSettings, onSettingsChanged } from '@/common/settings';
import { SELECTORS, closestAny, pick, pickAll, selectorHealth } from './selectors';
import { collectDiagnostics, formatDiagnostics } from './diagnostics';
import { parsePost } from './parse';
import { hideIndicator, reportCapture, reportNoMatches, setIndicatorPaused } from './hud';

/** How often the pending batch is handed to the service worker. */
const FLUSH_INTERVAL_MS = 2000;
/** Send early if the user is scrolling fast. */
const FLUSH_AT_COUNT = 25;
/** Debounce for DOM churn; LinkedIn mutates constantly while scrolling. */
const SCAN_DEBOUNCE_MS = 400;
/** Don't re-read the same card more often than this. */
const REPARSE_INTERVAL_MS = 45_000;
/** Below this, a post scrolled past rather than got read. */
const MIN_DWELL_MS = 2000;
/**
 * How long to wait on a feed page before concluding the selectors are wrong.
 * Long enough for LinkedIn's lazy-loaded feed to render, short enough that a
 * user watching for signs of life gets an answer.
 */
const DIAGNOSE_AFTER_MS = 8000;

interface ElementState {
  postId: string;
  textLength: number;
  parsedAt: number;
}

const parsedElements = new WeakMap<Element, ElementState>();
const pendingPosts = new Map<string, Post>();
const pendingActivity: Activity[] = [];
const reportedActivity = new Set<string>();

let captureEnabled = true;
let keepHtml = true;
let showHud = true;
/** Distinct posts seen since this tab loaded — what the on-page pill counts. */
const seenThisSession = new Set<string>();
let scanTimer: number | undefined;
let diagnosed = false;
let feedRoot: Element | null = null;
let observer: MutationObserver | null = null;

/* --------------------------------------------------------------- dwell time */

interface DwellState {
  postId: string;
  author: string;
  visibleSince: number | null;
  total: number;
}

const dwellByElement = new Map<Element, DwellState>();

const dwellObserver =
  typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(
        (entries) => {
          const now = Date.now();
          for (const entry of entries) {
            const state = dwellByElement.get(entry.target);
            if (!state) continue;
            if (entry.isIntersecting) {
              state.visibleSince ??= now;
            } else if (state.visibleSince !== null) {
              state.total += now - state.visibleSince;
              state.visibleSince = null;
              flushDwell(entry.target, state);
            }
          }
        },
        { threshold: 0.5 },
      );

function flushDwell(el: Element, state: DwellState): void {
  if (state.total < MIN_DWELL_MS || !state.postId) return;
  queueActivity({
    type: 'dwell',
    target_post_id: state.postId,
    target_author: state.author,
    my_comment_text: '',
    dwell_ms: state.total,
    at: Date.now(),
  });
  state.total = 0;
  dwellObserver?.unobserve(el);
  dwellByElement.delete(el);
}

function flushAllDwell(): void {
  const now = Date.now();
  for (const [el, state] of [...dwellByElement]) {
    if (state.visibleSince !== null) {
      state.total += now - state.visibleSince;
      state.visibleSince = now;
    }
    flushDwell(el, state);
  }
}

/* ------------------------------------------------------------------ capture */

function queueActivity(activity: Activity): void {
  // An interaction we can't attribute to a post teaches the profile nothing,
  // and would otherwise collapse every such event into one row.
  if (!activity.target_post_id) return;

  // One row per real-world fact; re-observing the same like is not new news.
  const key = `${activity.type}|${activity.target_post_id}|${
    activity.type === 'comment' ? activity.my_comment_text.slice(0, 60) : ''
  }`;
  if (activity.type !== 'dwell' && reportedActivity.has(key)) return;
  reportedActivity.add(key);
  pendingActivity.push(activity);
}

/**
 * What the on-page panel shows for a post, including how much of it parsed.
 * The field count is the honest signal: if LinkedIn's markup shifts and the
 * headline or counts stop coming through, it shows up here while you scroll
 * rather than as a quietly thinner archive weeks later.
 */
function summarise(post: Post): CaptureSummary {
  const essential = [post.author_name, post.text, post.post_url, post.author_headline];
  return {
    id: post.post_id,
    author: post.author_name,
    text: post.text,
    reactions: post.reactions,
    comments: post.comments_count,
    links: post.links.length,
    media: post.media_present,
    repost: post.is_repost,
    parsed: essential.filter((field) => field.length > 0).length,
    essential: essential.length,
  };
}

function capturePost(el: Element, now: number): void {
  const previous = parsedElements.get(el);
  if (previous && now - previous.parsedAt < REPARSE_INTERVAL_MS) return;

  const source = surfaceOf(location.pathname);
  const post = parsePost(el, { now, keepHtml, source });
  if (!post) return;

  // Re-reads keep the fullest text ("…see more" expanded) and the newest counts.
  const existing = pendingPosts.get(post.post_id);
  pendingPosts.set(
    post.post_id,
    existing && existing.text.length > post.text.length
      ? { ...post, text: existing.text, links: existing.links }
      : post,
  );
  parsedElements.set(el, { postId: post.post_id, textLength: post.text.length, parsedAt: now });

  const firstSightingThisSession = !seenThisSession.has(post.post_id);
  if (firstSightingThisSession) {
    seenThisSession.add(post.post_id);
    if (showHud) reportCapture(summarise(post), seenThisSession.size, !captureEnabled);
  }

  // Reading the saved-posts page is reading a list of decisions the user already
  // made. Recording that is not inferring interest — it is transcribing it.
  // Checked against the flag, not the set: the set has already been added to.
  if (source === 'saved' && firstSightingThisSession) {
    queueActivity({
      type: 'save',
      target_post_id: post.post_id,
      target_author: post.author_name,
      my_comment_text: '',
      dwell_ms: null,
      at: now,
    });
  }

  // A react button already pressed means the user liked this before we saw it.
  const reactButton = pick(el, SELECTORS.reactButton);
  if (reactButton?.getAttribute('aria-pressed') === 'true') {
    queueActivity({
      type: 'like',
      target_post_id: post.post_id,
      target_author: post.author_name,
      my_comment_text: '',
      dwell_ms: null,
      at: now,
    });
  }

  if (dwellObserver && !dwellByElement.has(el)) {
    dwellByElement.set(el, {
      postId: post.post_id,
      author: post.author_name,
      visibleSince: null,
      total: 0,
    });
    dwellObserver.observe(el);
  }

  if (pendingPosts.size >= FLUSH_AT_COUNT) void flush();
}

/**
 * Which LinkedIn surface this page is.
 *
 * The content script has always run on every linkedin.com page — only the
 * diagnostics were gated to the feed. Naming the surface is what lets the
 * archive say *where* a post came from, and the one that matters is `saved`:
 * `/my-items/saved-posts` is a list of things the reader deliberately kept, so
 * reading it once produces both a real archive and the strongest taste signal
 * LinkedIn offers, on day one instead of after three weeks of scrolling.
 *
 * Nothing about capture changes per surface. It is still the same rule
 * everywhere: read what is already on screen, never fetch, never scroll.
 */
export function surfaceOf(path: string): PostSource {
  if (path === '/' || path.startsWith('/feed')) return 'feed';
  if (/^\/my-items\/saved-posts/.test(path)) return 'saved';
  // `/in/<me>/recent-activity/...` — the reader's own posts and comments.
  if (/^\/in\/[^/]+\/recent-activity/.test(path)) return 'activity';
  if (path.startsWith('/search/results/content')) return 'search';
  return 'other';
}

/** Pages where finding zero posts is genuinely a problem, not just normal. */
function isCapturablePage(): boolean {
  return surfaceOf(location.pathname) !== 'other';
}

/**
 * Explains a silent failure.
 *
 * LinkedIn's markup is obfuscated and reshuffles regularly, and the failure is
 * quiet: no error, no exception, just an archive that never fills up. If we are
 * sitting on a feed page and have read nothing, say which selectors missed and
 * what classes are actually on the page instead.
 */
export function diagnose(force = false): string {
  const reports = selectorHealth(document);
  const text = formatDiagnostics(collectDiagnostics());
  if (force || (!diagnosed && showHud)) {
    diagnosed = true;
    reportNoMatches(reports, text);
  }
  // Always print: the console copy survives a clipboard permission refusal.
  console.log(text);

  // And hand it to the worker, so Settings can show it without DevTools —
  // a real console has other extensions' errors in it.
  const message: DiagnosticsRequest = {
    __feedorg: true,
    target: 'sw',
    kind: 'diagnostics',
    report: text,
    url: location.pathname,
  };
  void chrome.runtime.sendMessage(message).catch(() => {});

  return text;
}

function maybeDiagnose(): void {
  if (diagnosed || !captureEnabled || !showHud) return;
  if (seenThisSession.size > 0) return; // it's working; nothing to explain
  if (!isCapturablePage()) return;
  attempt(() => diagnose(), undefined, 'diagnose');
}

function scan(): void {
  if (!captureEnabled) return;
  attempt(
    () => {
      const now = Date.now();
      const root = resolveFeedRoot();
      for (const el of pickAll(root, SELECTORS.post)) capturePost(el, now);
    },
    undefined,
    'scan',
  );
}

function scheduleScan(): void {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(scan, SCAN_DEBOUNCE_MS) as unknown as number;
}

/* -------------------------------------------------------------- transmission */

async function flush(): Promise<void> {
  if (pendingPosts.size === 0 && pendingActivity.length === 0) return;

  const posts = [...pendingPosts.values()];
  const activity = [...pendingActivity];
  pendingPosts.clear();
  pendingActivity.length = 0;

  const message: CaptureRequest = {
    __feedorg: true,
    target: 'sw',
    kind: 'capture',
    posts,
    activity,
  };

  try {
    await chrome.runtime.sendMessage(message);
    log.debug(`sent ${posts.length} posts, ${activity.length} activity`);
  } catch (err) {
    // The worker was asleep or the extension reloaded. Put it back; the next
    // flush retries, and the database upserts make redelivery harmless.
    for (const post of posts) pendingPosts.set(post.post_id, post);
    pendingActivity.unshift(...activity);
    log.debug('flush failed, will retry', err);
  }
}

/* --------------------------------------------------------- user interactions */

/**
 * Observes the user's own clicks. Nothing here dispatches events — it reads
 * what the user did and records that they did it.
 */
function onDocumentClick(event: Event): void {
  attempt(
    () => {
      if (!captureEnabled) return;
      const target = event.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;

      const postEl = closestAny(target, SELECTORS.post);

      const reactButton = closestAny(target, SELECTORS.reactButton);
      if (reactButton && postEl) {
        // aria-pressed is read *before* LinkedIn flips it, so "true" means the
        // click is an un-like and shouldn't be recorded as a like.
        if (reactButton.getAttribute('aria-pressed') !== 'true') {
          const state = parsedElements.get(postEl);
          queueActivity({
            type: 'like',
            target_post_id: state?.postId ?? '',
            target_author: readAuthor(postEl),
            my_comment_text: '',
            dwell_ms: null,
            at: Date.now(),
          });
        }
        return;
      }

      const submit = closestAny(target, SELECTORS.commentSubmit);
      if (submit && postEl) {
        const box = submit.closest('form, [class*="comments-comment-box"]') ?? postEl;
        const editor = pick(box, SELECTORS.commentEditor);
        const comment = editor?.textContent?.trim() ?? '';
        if (comment) {
          const state = parsedElements.get(postEl);
          queueActivity({
            type: 'comment',
            target_post_id: state?.postId ?? '',
            target_author: readAuthor(postEl),
            my_comment_text: comment.slice(0, 4000),
            dwell_ms: null,
            at: Date.now(),
          });
        }
        return;
      }

      const follow = closestAny(target, SELECTORS.followButton);
      if (follow && postEl && /^follow\b/i.test(follow.textContent?.trim() ?? '')) {
        queueActivity({
          type: 'follow',
          target_post_id: parsedElements.get(postEl)?.postId ?? '',
          target_author: readAuthor(postEl),
          my_comment_text: '',
          dwell_ms: null,
          at: Date.now(),
        });
      }
    },
    undefined,
    'click',
  );
}

function readAuthor(postEl: Element): string {
  return pick(postEl, SELECTORS.authorName)?.textContent?.trim() ?? '';
}

/* ----------------------------------------------------------------- lifecycle */

function resolveFeedRoot(): ParentNode {
  if (feedRoot?.isConnected) return feedRoot;
  feedRoot = pick(document, SELECTORS.feedRoot);
  attachObserver();
  return feedRoot ?? document;
}

function attachObserver(): void {
  observer?.disconnect();
  const target = feedRoot ?? document.body;
  if (!target) return;
  observer = new MutationObserver(scheduleScan);
  observer.observe(target, { childList: true, subtree: true });
}

async function start(): Promise<void> {
  const settings = await getSettings();
  captureEnabled = settings.capture_enabled;
  keepHtml = settings.keep_html_snippets;
  showHud = settings.show_capture_indicator;

  onSettingsChanged((next) => {
    captureEnabled = next.capture_enabled;
    keepHtml = next.keep_html_snippets;
    showHud = next.show_capture_indicator;

    if (!captureEnabled) {
      pendingPosts.clear();
      pendingActivity.length = 0;
    }
    // Reflect the change immediately rather than at the next capture — a
    // toggle that appears to do nothing reads as a bug.
    if (!showHud) hideIndicator();
    else setIndicatorPaused(!captureEnabled);
  });

  // Lets the Settings page ask this tab for a fresh structure report.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!isFeedOrgMessage(msg) || msg.target !== 'content') return;
    if ((msg as ContentCommandRequest).command === 'diagnose') {
      attempt(() => diagnose(true), undefined, 'requested diagnose');
    }
  });

  // Read-only, passive listeners: they cannot preventDefault and cannot block
  // scrolling, so they can't degrade the page they're watching.
  document.addEventListener('click', onDocumentClick, { capture: true, passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushAllDwell();
      void flush();
    }
  });
  window.addEventListener('pagehide', () => {
    flushAllDwell();
    void flush();
  });

  setInterval(() => {
    void flush();
  }, FLUSH_INTERVAL_MS);

  resolveFeedRoot();
  scan();
  setTimeout(maybeDiagnose, DIAGNOSE_AFTER_MS);
  log.info('capture active');
}

// LinkedIn is a single-page app: the feed container is swapped out on
// navigation, so the root is re-resolved rather than captured once.
void start().catch((err) => log.error('failed to start capture', err));

// Exposed for the Settings page's "is capture working?" check, and for anyone
// debugging selector drift from the console.
Object.defineProperty(window, '__feedOrganizer', {
  value: {
    scan,
    flush,
    /** Always reports, even when capture is working — for pasting into a bug. */
    diagnose: () => diagnose(true),
    captured: () => seenThisSession.size,
    pending: () => ({ posts: pendingPosts.size, activity: pendingActivity.length }),
  },
  configurable: true,
});

export {};
