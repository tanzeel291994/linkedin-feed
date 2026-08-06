/**
 * Service worker: router, offscreen-document lifecycle, and capture flushing.
 *
 * It holds no state worth losing. Everything durable is either in
 * `chrome.storage.local` (settings, capture queue) or in DuckDB behind the
 * offscreen document.
 */
import {
  isFeedOrgMessage,
  type AnyRequest,
  type ContentCommandRequest,
  type StoredDiagnostics,
  type DbApi,
  type DbMethod,
  type DbRequest,
  type Response,
} from '@/common/messages';
import { errorMessage, log } from '@/common/log';
import { getSettings } from '@/common/settings';
import { dayKey } from '@/common/time';
import * as queue from './queue';

const OFFSCREEN_URL = 'offscreen/index.html';
const DIGEST_URL = 'pages/digest/index.html';
const ORGANIZE_ALARM = 'auto-organize';
const FLUSH_ALARM = 'flush-queue';
const BADGE_KEY = 'badge_counter';
const DIAGNOSTICS_KEY = 'last_diagnostics';

let creatingOffscreen: Promise<unknown> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  // getContexts is the supported check on Chrome 116+; hasDocument is older.
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification:
        'Hosts the local DuckDB-WASM database, which needs a Web Worker and OPFS — neither is available to a service worker.',
    })
    .catch((err: unknown) => {
      // A concurrent caller may have won the race; that's a success for us.
      if (!errorMessage(err).includes('Only a single offscreen document')) throw err;
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

/** Forwards a DB call to the offscreen document, creating it if necessary. */
async function callOffscreen<M extends DbMethod>(
  method: M,
  params: DbApi[M]['params'],
): Promise<DbApi[M]['result']> {
  await ensureOffscreen();
  const req: DbRequest<M> = { __feedorg: true, target: 'offscreen', kind: 'db', method, params };

  let lastError = '';
  // The document can be mid-load right after creation, or have been reclaimed
  // between our check and our send. Both look like "no receiving end".
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = (await chrome.runtime.sendMessage(req)) as
        | Response<DbApi[M]['result']>
        | undefined;
      if (!res) throw new Error('offscreen document did not respond');
      if (!res.ok) throw new Error(res.error);
      return res.data;
    } catch (err) {
      lastError = errorMessage(err);
      if (!/Receiving end does not exist|did not respond|message port closed/i.test(lastError)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
      await ensureOffscreen();
    }
  }
  throw new Error(`Storage host unreachable: ${lastError}`);
}

/**
 * Toolbar badge: how many new posts were archived today.
 *
 * Kept as a counter in storage rather than queried from the database, so
 * updating it after every flush costs nothing. It resets on the local day
 * boundary, which is the same boundary the digest uses.
 */
async function bumpBadge(inserted: number): Promise<void> {
  const today = dayKey(Date.now());
  const stored = (await chrome.storage.local.get(BADGE_KEY))[BADGE_KEY] as
    | { day: string; count: number }
    | undefined;
  const count = (stored?.day === today ? stored.count : 0) + inserted;
  await chrome.storage.local.set({ [BADGE_KEY]: { day: today, count } });
  await paintBadge(count);
}

async function paintBadge(count: number): Promise<void> {
  const settings = await getSettings();
  if (!settings.capture_enabled) {
    await chrome.action.setBadgeText({ text: '❚❚' });
    await chrome.action.setBadgeBackgroundColor({ color: '#8a5a1e' });
    await chrome.action.setTitle({ title: 'Feed Organizer — capture is paused' });
    return;
  }
  await chrome.action.setBadgeText({ text: count > 0 ? String(Math.min(count, 9999)) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
  await chrome.action.setTitle({
    title: count > 0 ? `Feed Organizer — ${count} posts captured today` : 'Open digest',
  });
}

async function refreshBadge(): Promise<void> {
  const stored = (await chrome.storage.local.get(BADGE_KEY))[BADGE_KEY] as
    | { day: string; count: number }
    | undefined;
  await paintBadge(stored?.day === dayKey(Date.now()) ? stored.count : 0);
}

let flushing: Promise<unknown> = Promise.resolve();

/** Serialised so two capture bursts can't interleave a drain. */
function scheduleFlush(): Promise<unknown> {
  flushing = flushing
    .catch(() => {})
    .then(async () => {
      const settings = await getSettings();
      await queue.drain(async (batch) => {
        const result = await callOffscreen('ingest', {
          posts: batch.posts,
          activity: batch.activity,
          keep_html: settings.keep_html_snippets,
        });
        if (result.inserted > 0) await bumpBadge(result.inserted);
      });
    })
    .catch((err) => log.warn('flush failed; captures stay queued', err));
  return flushing;
}

async function handleRequest(req: AnyRequest): Promise<unknown> {
  switch (req.kind) {
    case 'capture': {
      const settings = await getSettings();
      if (!settings.capture_enabled) return { queued: 0 };
      const queued = await queue.enqueue(req.posts, req.activity);
      void scheduleFlush();
      return { queued };
    }

    case 'db':
      return callOffscreen(req.method, req.params);

    case 'diagnostics': {
      const stored: StoredDiagnostics = { report: req.report, url: req.url, at: Date.now() };
      await chrome.storage.local.set({ [DIAGNOSTICS_KEY]: stored });
      return { ok: true };
    }

    case 'command':
      switch (req.command) {
        case 'flush':
          await scheduleFlush();
          return { ok: true };
        case 'queue-depth':
          return { depth: await queue.depth() };
        case 'open-digest':
          await openDigest();
          return { ok: true };
        case 'settings-changed':
          await syncAlarms();
          await refreshBadge();
          return { ok: true };
        case 'get-diagnostics':
          return (await chrome.storage.local.get(DIAGNOSTICS_KEY))[DIAGNOSTICS_KEY] ?? null;
        case 'run-diagnostics':
          return { asked: await askTabsToDiagnose() };
      }
  }
  throw new Error('Unhandled request');
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!isFeedOrgMessage(msg) || msg.target !== 'sw') return;

  handleRequest(msg as AnyRequest)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => {
      log.warn('request failed', (msg as AnyRequest).kind, err);
      sendResponse({ ok: false, error: errorMessage(err) });
    });
  return true; // async response
});

async function openDigest(): Promise<void> {
  const url = chrome.runtime.getURL(DIGEST_URL);
  const existing = await chrome.tabs.query({ url });
  if (existing[0]?.id !== undefined) {
    await chrome.tabs.update(existing[0].id, { active: true });
    if (existing[0].windowId !== undefined) {
      await chrome.windows.update(existing[0].windowId, { focused: true });
    }
    return;
  }
  await chrome.tabs.create({ url });
}

chrome.action.onClicked.addListener(() => {
  void openDigest();
});

async function syncAlarms(): Promise<void> {
  // A minute-granularity backstop: if a flush was lost to a worker teardown,
  // the queue still drains without the user touching anything.
  await chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });

  const settings = await getSettings();
  if (settings.auto_organize) {
    await chrome.alarms.create(ORGANIZE_ALARM, { periodInMinutes: 60 * 6 });
  } else {
    await chrome.alarms.clear(ORGANIZE_ALARM);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void queue.depth().then((d) => {
      if (d > 0) void scheduleFlush();
    });
    return;
  }

  if (alarm.name === ORGANIZE_ALARM) {
    void (async () => {
      const settings = await getSettings();
      if (!settings.auto_organize) return;
      const key = settings.provider === 'anthropic' ? settings.anthropic_api_key : settings.openai_api_key;
      if (!key.trim()) return;
      try {
        await scheduleFlush();
        await callOffscreen('organize', { settings, limit: settings.batch_size * 10 });
      } catch (err) {
        log.warn('scheduled organize pass failed', err);
      }
    })();
  }
});

/**
 * Chrome does not inject content scripts into tabs that were already open when
 * an extension is installed or reloaded. Without this, a user who had LinkedIn
 * open sees capture silently do nothing until they happen to reload the tab —
 * which reads exactly like a broken extension.
 */
/**
 * Asks every open LinkedIn tab to re-run its page-structure report. Lets the
 * Settings page collect diagnostics without the user opening DevTools.
 */
async function askTabsToDiagnose(): Promise<number> {
  const msg: ContentCommandRequest = {
    __feedorg: true,
    target: 'content',
    kind: 'command',
    command: 'diagnose',
  };
  let asked = 0;
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.linkedin.com/*' });
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, msg);
        asked++;
      } catch (err) {
        // A tab with no live content script — the usual "reload the tab" case.
        log.debug('tab did not accept the diagnose request', tab.id, err);
      }
    }
  } catch (err) {
    log.warn('could not reach any LinkedIn tab', err);
  }
  return asked;
}

async function injectIntoOpenTabs(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.linkedin.com/*' });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) return;
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content.js'],
          });
          log.info(`injected capture into already-open tab ${tab.id}`);
        } catch (err) {
          // A tab mid-navigation, or one we can't script — not worth surfacing.
          log.debug('could not inject into tab', tab.id, err);
        }
      }),
    );
  } catch (err) {
    log.debug('tab injection sweep failed', err);
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  void syncAlarms();
  void injectIntoOpenTabs();
  if (details.reason === 'install') void chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(() => {
  void syncAlarms();
});

// Keep the badge honest when capture is toggled from the Settings page.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) void refreshBadge();
});

// Cover the case where the worker was revived by an event that isn't onStartup.
void syncAlarms();
void refreshBadge();
