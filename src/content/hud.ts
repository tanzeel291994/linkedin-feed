/**
 * The on-page capture indicator.
 *
 * Collapsed it is a small counter pill. Clicked, it opens a panel listing the
 * posts it has just read, with the fields it managed to pull off each one — so
 * "is it working?" and "is it reading this correctly?" are both answerable at a
 * glance, without opening the digest or the console.
 *
 * It is built so it cannot disturb the page it sits on:
 *   - A closed shadow root on one appended element. Nothing leaks either way,
 *     and LinkedIn's own DOM queries can't reach inside it.
 *   - Styles arrive via `adoptedStyleSheets`, constructed in the isolated
 *     world. A `<style>` element would be parsed in the page's context and can
 *     be refused by LinkedIn's CSP; a constructed sheet cannot.
 *   - `position: fixed`, zero light-DOM children, so it contributes nothing to
 *     layout and can't push the page around.
 *   - Every entry point is wrapped: a failure here is silent, never fatal.
 */
import { attempt } from '@/common/log';
import { truncate } from '@/common/text';
import type { CommandRequest } from '@/common/messages';
import type { SelectorReport } from './selectors';
import { setSettings } from '@/common/settings';

const HOST_ID = 'feed-organizer-indicator';
/** Above the feed, below LinkedIn's own modals. */
const Z_INDEX = 8000;
const IDLE_FADE_MS = 4000;
const RECENT_LIMIT = 12;

/** What the panel shows for each post it just read. */
export interface CaptureSummary {
  id: string;
  author: string;
  text: string;
  reactions: number | null;
  comments: number | null;
  links: number;
  media: boolean;
  repost: boolean;
  /** Fields successfully parsed, of the ones we consider essential. */
  parsed: number;
  essential: number;
}

const CSS = `
  :host { all: initial; }

  .root {
    position: fixed;
    right: 16px;
    bottom: 16px;
    z-index: ${Z_INDEX};
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    font: 400 12.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .pill {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 12px 7px 10px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(17, 24, 39, 0.92);
    color: #e6edf3;
    font-weight: 500;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
    cursor: pointer;
    opacity: 0.28;
    transition: opacity 0.35s ease, transform 0.2s ease;
    user-select: none;
  }
  .pill:hover { opacity: 1; transform: translateY(-1px); }
  .root.awake .pill, .root.open .pill { opacity: 0.96; }
  .root.paused .pill { background: rgba(80, 25, 25, 0.92); }

  .dot { width: 7px; height: 7px; border-radius: 50%; background: #4ade80; flex: none; }
  .root.paused .dot { background: #f87171; }
  .pill.pulse .dot { animation: pulse 0.6s ease-out; }
  @keyframes pulse {
    0%   { box-shadow: 0 0 0 0 rgba(74, 222, 128, 0.6); }
    100% { box-shadow: 0 0 0 7px rgba(74, 222, 128, 0); }
  }

  .count { font-variant-numeric: tabular-nums; font-weight: 650; }
  .label { opacity: 0.72; }
  .chev { opacity: 0.55; font-size: 10px; }

  .panel {
    display: none;
    flex-direction: column;
    width: 330px;
    max-height: min(60vh, 460px);
    border-radius: 12px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(13, 17, 23, 0.97);
    color: #e6edf3;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.4);
    overflow: hidden;
  }
  .root.open .panel { display: flex; }

  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 11px 13px 9px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
  .head h1 { margin: 0; font-size: 12.5px; font-weight: 640; letter-spacing: 0.01em; }
  .head .sub { margin-left: auto; font-size: 11.5px; opacity: 0.6; font-variant-numeric: tabular-nums; }

  .list { overflow-y: auto; overscroll-behavior: contain; padding: 4px 0; }
  .empty { padding: 18px 14px; opacity: 0.6; font-size: 12px; }

  .item { padding: 8px 13px; border-bottom: 1px solid rgba(255, 255, 255, 0.05); }
  .item:last-child { border-bottom: none; }
  .item .who { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 12px; }
  .item .snippet { margin-top: 2px; opacity: 0.72; font-size: 11.5px; }
  .item .facts { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px 6px; font-size: 10.5px; opacity: 0.62; }
  .tag {
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.07);
    white-space: nowrap;
  }
  .tag.warn { background: rgba(251, 191, 36, 0.16); color: #fcd34d; }

  .foot {
    display: flex;
    gap: 6px;
    padding: 9px 11px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.02);
  }
  .foot button {
    flex: 1;
    padding: 6px 9px;
    border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 11.5px;
    font-weight: 550;
    cursor: pointer;
  }
  .foot button:hover { background: rgba(255, 255, 255, 0.09); }
  .foot button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
  .foot button.primary:hover { background: #1d4fd8; }

  .diag { padding: 10px 13px; font-size: 11.5px; }
  .diag p { margin: 0 0 8px; opacity: 0.75; line-height: 1.5; }
  .diag table { width: 100%; border-collapse: collapse; }
  .diag td { padding: 2px 0; vertical-align: top; }
  .diag td.name { opacity: 0.62; white-space: nowrap; padding-right: 8px; }
  .diag td.val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; word-break: break-all; }
  .ok { color: #4ade80; }
  .no { color: #f87171; }
  .guess { margin-top: 9px; padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.08); }
  .guess code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; opacity: 0.8; }

  @media (prefers-reduced-motion: reduce) {
    .pill { transition: none; }
    .pill.pulse .dot { animation: none; }
  }
`;

interface Hud {
  push(summary: CaptureSummary, total: number): void;
  setPaused(paused: boolean): void;
  showDiagnostic(reports: SelectorReport[], report: string): void;
  destroy(): void;
}

let hud: Hud | null = null;

function sendCommand(command: CommandRequest['command']): void {
  attempt(
    () => {
      const message: CommandRequest = { __feedorg: true, target: 'sw', kind: 'command', command };
      void chrome.runtime.sendMessage(message);
    },
    undefined,
    'hud command',
  );
}

function compactCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

function renderItem(summary: CaptureSummary): HTMLElement {
  const item = document.createElement('div');
  item.className = 'item';

  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = summary.author || 'Unknown author';
  item.append(who);

  if (summary.text) {
    const snippet = document.createElement('div');
    snippet.className = 'snippet';
    snippet.textContent = truncate(summary.text.replace(/\s+/g, ' '), 110);
    item.append(snippet);
  }

  const facts = document.createElement('div');
  facts.className = 'facts';
  const add = (text: string, warn = false) => {
    const tag = document.createElement('span');
    tag.className = warn ? 'tag warn' : 'tag';
    tag.textContent = text;
    facts.append(tag);
  };

  if (summary.reactions !== null) add(`${compactCount(summary.reactions)} reactions`);
  if (summary.comments !== null) add(`${compactCount(summary.comments)} comments`);
  if (summary.links > 0) add(`${summary.links} link${summary.links === 1 ? '' : 's'}`);
  if (summary.media) add('media');
  if (summary.repost) add('repost');
  // Surfacing a partial read is the point: it turns silent selector drift into
  // something visible while you scroll.
  if (summary.parsed < summary.essential) {
    add(`read ${summary.parsed}/${summary.essential} fields`, true);
  }
  if (facts.childElementCount > 0) item.append(facts);

  return item;
}

/**
 * Puts the report on the clipboard, and says so if it can't.
 *
 * Three layers, because a button that silently does nothing is worse than no
 * button: the async clipboard API (needs the `clipboardWrite` permission and a
 * focused document), then the legacy `execCommand` path, and finally a
 * pre-selected textarea so the user can always press Cmd+C themselves.
 */
async function copyReport(
  report: string,
  button: HTMLButtonElement,
  container: HTMLElement,
): Promise<void> {
  // The console copy always works, whatever the clipboard does.
  // eslint-disable-next-line no-console
  console.log(report);

  const done = (label: string) => {
    button.textContent = label;
    setTimeout(() => (button.textContent = 'Copy report'), 3000);
  };

  try {
    await navigator.clipboard.writeText(report);
    done('Copied \u2713');
    return;
  } catch {
    /* fall through — usually a permission or focus problem */
  }

  const area = document.createElement('textarea');
  area.value = report;
  area.setAttribute('readonly', '');
  area.style.cssText =
    'width:100%;height:120px;margin-top:8px;font:11px ui-monospace,Menlo,monospace;' +
    'background:#0b0f14;color:#e6edf3;border:1px solid rgba(255,255,255,0.15);border-radius:6px;padding:6px;';
  container.append(area);
  area.focus();
  area.select();

  try {
    if (document.execCommand('copy')) {
      done('Copied \u2713');
      area.remove();
      return;
    }
  } catch {
    /* fall through to the manual path */
  }

  // Leave it on screen, selected, with instructions.
  done('Press \u2318C');
}

function build(): Hud | null {
  if (document.getElementById(HOST_ID)) return null;

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all: initial; position: static;';
  const root = host.attachShadow({ mode: 'closed' });

  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } catch {
    // Ancient engines only. A <style> risks the page CSP, but an unstyled HUD
    // is worse than one that might not paint.
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style);
  }

  const shell = document.createElement('div');
  shell.className = 'root awake';

  /* ---------------------------------------------------------------- panel */
  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Feed Organizer capture activity');

  const head = document.createElement('div');
  head.className = 'head';
  const title = document.createElement('h1');
  title.textContent = 'Reading your feed';
  const sub = document.createElement('span');
  sub.className = 'sub';
  head.append(title, sub);

  const list = document.createElement('div');
  list.className = 'list';
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = 'Nothing read yet — scroll the feed and posts will appear here.';
  list.append(empty);

  const diag = document.createElement('div');
  diag.className = 'diag';

  const foot = document.createElement('div');
  foot.className = 'foot';
  const openBtn = document.createElement('button');
  openBtn.className = 'primary';
  openBtn.type = 'button';
  openBtn.textContent = 'Open digest';
  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.textContent = 'Pause';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = 'Copy report';
  copyBtn.style.display = 'none';
  foot.append(openBtn, pauseBtn, copyBtn);

  panel.append(head, list, foot);

  /* ----------------------------------------------------------------- pill */
  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.setAttribute('role', 'button');
  pill.setAttribute('tabindex', '0');
  pill.setAttribute('aria-expanded', 'false');
  pill.title = 'Feed Organizer — click to see what it is reading';

  const dot = document.createElement('span');
  dot.className = 'dot';
  const count = document.createElement('span');
  count.className = 'count';
  count.textContent = '0';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = 'captured';
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.textContent = '▲';
  pill.append(dot, count, label, chev);

  shell.append(panel, pill);
  root.append(shell);
  document.body.append(host);

  /* -------------------------------------------------------------- behaviour */
  let fadeTimer: number | undefined;
  let open = false;
  let paused = false;

  const wake = () => {
    shell.classList.add('awake');
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      if (!open) shell.classList.remove('awake');
    }, IDLE_FADE_MS) as unknown as number;
  };

  const setOpen = (next: boolean) => {
    open = next;
    shell.classList.toggle('open', open);
    pill.setAttribute('aria-expanded', String(open));
    chev.textContent = open ? '▼' : '▲';
    wake();
  };

  pill.addEventListener('click', () => setOpen(!open));
  pill.addEventListener('keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      setOpen(!open);
    } else if (key === 'Escape' && open) {
      setOpen(false);
    }
  });

  openBtn.addEventListener('click', () => sendCommand('open-digest'));
  pauseBtn.addEventListener('click', () => {
    // Writing the setting is enough: the content script watches storage and
    // reacts, so this stays a single source of truth.
    void attempt(() => setSettings({ capture_enabled: paused }), undefined, 'hud pause');
  });

  wake();

  return {
    push(summary, total) {
      count.textContent = String(total);
      label.textContent = total === 1 ? 'post captured' : 'captured';
      sub.textContent = `${total} this tab`;

      empty.remove();
      list.prepend(renderItem(summary));
      while (list.childElementCount > RECENT_LIMIT) list.lastElementChild?.remove();

      pill.classList.remove('pulse');
      void pill.offsetWidth; // restart the animation on every capture
      pill.classList.add('pulse');
      wake();
    },
    showDiagnostic(reports, report) {
      const failed = reports.filter((r) => r.matched === null);
      title.textContent = 'Not finding any posts';
      sub.textContent = `${failed.length}/${reports.length} selectors missed`;

      diag.replaceChildren();
      const intro = document.createElement('p');
      intro.textContent =
        'The capture script is running, but LinkedIn\u2019s markup does not match what it looks ' +
        'for. Press Copy report and paste it into a bug report \u2014 it contains page structure ' +
        'only: tag and class names, attribute names, text lengths. No post text, names or links. ' +
        'It is also printed to this tab\u2019s console.';
      diag.append(intro);

      const table = document.createElement('table');
      for (const r of reports) {
        const row = document.createElement('tr');
        const name = document.createElement('td');
        name.className = 'name';
        name.textContent = r.field;
        const val = document.createElement('td');
        val.className = 'val';
        const mark = document.createElement('span');
        if (r.matched) {
          mark.className = 'ok';
          mark.textContent = `\u2713 ${r.count} `;
          val.append(mark, document.createTextNode(r.matched));
        } else {
          mark.className = 'no';
          mark.textContent = `\u2717 none of ${r.tried}`;
          val.append(mark);
        }
        row.append(name, val);
        table.append(row);
      }
      diag.append(table);

      list.replaceChildren(diag);

      copyBtn.style.display = '';
      copyBtn.onclick = () => void copyReport(report, copyBtn, diag);

      // Diagnostics are the only useful thing to show in this state.
      setOpen(true);
    },
    setPaused(next) {
      paused = next;
      shell.classList.toggle('paused', paused);
      pauseBtn.textContent = paused ? 'Resume capture' : 'Pause';
      title.textContent = paused ? 'Capture is paused' : 'Reading your feed';
      pill.title = paused
        ? 'Feed Organizer — capture is paused'
        : 'Feed Organizer — click to see what it is reading';
      if (paused) label.textContent = 'paused';
      wake();
    },
    destroy() {
      clearTimeout(fadeTimer);
      host.remove();
    },
  };
}

/** Records one freshly-read post. Creates the indicator on first call. */
export function reportCapture(summary: CaptureSummary, total: number, paused: boolean): void {
  attempt(
    () => {
      if (!document.body) return;
      hud ??= build();
      hud?.setPaused(paused);
      hud?.push(summary, total);
    },
    undefined,
    'hud report',
  );
}

/**
 * Shows why nothing is being captured. Creates the indicator if the first
 * capture never happened — which is exactly the case worth explaining.
 */
export function reportNoMatches(reports: SelectorReport[], report: string): void {
  attempt(
    () => {
      if (!document.body) return;
      hud ??= build();
      hud?.showDiagnostic(reports, report);
    },
    undefined,
    'hud diagnostic',
  );
}

export function setIndicatorPaused(paused: boolean): void {
  attempt(() => hud?.setPaused(paused), undefined, 'hud pause state');
}

export function hideIndicator(): void {
  attempt(
    () => {
      hud?.destroy();
      hud = null;
    },
    undefined,
    'hud hide',
  );
}
