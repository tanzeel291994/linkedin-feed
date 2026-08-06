/**
 * Every LinkedIn selector in the extension lives here.
 *
 * Each field is a *list* of candidates tried in order. The ordering is not
 * arbitrary — it goes from most durable to least:
 *
 *   1. **ARIA roles and accessibility attributes.** `[role="listitem"]`,
 *      `button[aria-label^="React"]`. These describe meaning, are load-bearing
 *      for screen readers, and therefore survive redesigns.
 *   2. **Semantic data attributes.** `data-urn` and friends, where they exist.
 *      Note there are deliberately no `componentkey="…"` selectors here: the
 *      attribute is present on the live feed but its values were never
 *      observed, and guessing them would be the same mistake as guessing class
 *      names.
 *   3. **Class names.** Last, and only ever as a fallback.
 *
 * That order is a direct consequence of what LinkedIn actually serves now: the
 * feed is server-driven UI whose class names are per-build hashes
 * (`_620c85ec`, `c698a394`), so a class-based selector is not merely fragile —
 * it is guaranteed to break on the next deploy. The legacy class selectors are
 * kept because older or A/B-tested surfaces still use them, but nothing depends
 * on them.
 *
 * Nothing in this file may throw. A miss returns null, and the caller drops the
 * field. Breaking somebody's LinkedIn is a far worse failure than missing a
 * headline.
 */

export interface SelectorSet {
  /** The repeated feed card. */
  post: string[];
  authorName: string[];
  authorHeadline: string[];
  authorLink: string[];
  text: string[];
  seeMoreButton: string[];
  reactionsCount: string[];
  commentsCount: string[];
  repostsCount: string[];
  media: string[];
  repostHeader: string[];
  reactButton: string[];
  commentSubmit: string[];
  commentEditor: string[];
  followButton: string[];
  feedRoot: string[];
}

export const SELECTORS: SelectorSet = {
  post: [
    // Server-driven UI: the feed is an ARIA list and each post is an item.
    'main [role="list"] > [role="listitem"]',
    '[role="main"] [role="list"] > [role="listitem"]',
    '[data-sdui-screen*="feed" i] [role="listitem"]',
    // Legacy surfaces, still live in places.
    'div.feed-shared-update-v2',
    'div[data-id^="urn:li:activity"]',
    'div[data-urn^="urn:li:activity"]',
    'div.fie-impression-container',
  ],
  authorName: [
    '.update-components-actor__title span[aria-hidden="true"]',
    '.update-components-actor__title',
    '.update-components-actor__name',
    'span.feed-shared-actor__name',
    '[class*="actor__title"]',
  ],
  authorHeadline: [
    '.update-components-actor__description span[aria-hidden="true"]',
    '.update-components-actor__description',
    'span.feed-shared-actor__description',
    '[class*="actor__description"]',
  ],
  authorLink: [
    'a.update-components-actor__meta-link',
    '.update-components-actor__container a[href*="/in/"]',
    '.update-components-actor__container a[href*="/company/"]',
    'a[href*="/in/"]',
  ],
  text: [
    '.update-components-text .break-words',
    '.update-components-update-v2__commentary',
    '.feed-shared-update-v2__description',
    '.update-components-text',
    '[class*="update-components-text"]',
  ],
  seeMoreButton: [
    'button.feed-shared-inline-show-more-text__see-more-less-toggle',
    'button[class*="see-more"]',
  ],
  reactionsCount: [
    '.social-details-social-counts__reactions-count',
    'button[aria-label*="reaction"] span',
    '[class*="social-counts__reactions"]',
  ],
  commentsCount: [
    'li.social-details-social-counts__comments button',
    'button[aria-label*="comment"]',
    '[class*="social-counts__comments"]',
  ],
  repostsCount: ['button[aria-label*="repost"]', '[class*="social-counts__item"] button'],
  media: [
    '.update-components-image',
    '.update-components-linkedin-video',
    '.update-components-video',
    '.update-components-article',
    '.update-components-document',
    '.feed-shared-image',
    '[class*="update-components-"][class*="image"]',
  ],
  repostHeader: [
    '.update-components-header__text-view',
    '.update-components-header',
    '[class*="update-components-header"]',
  ],
  reactButton: [
    'button.react-button__trigger',
    '.reactions-react-button button',
    'button[aria-label^="React"]',
    'button[class*="react-button"]',
  ],
  commentSubmit: [
    'button.comments-comment-box__submit-button--cr',
    'button.comments-comment-box__submit-button',
    'button[class*="comments-comment-box__submit"]',
  ],
  commentEditor: ['.ql-editor', '[contenteditable="true"][role="textbox"]', '[class*="editor"] p'],
  followButton: ['button.follow', 'button[aria-label^="Follow"]'],
  feedRoot: [
    'main [role="list"]',
    '[role="main"] [role="list"]',
    'div.scaffold-finite-scroll__content',
    'main.scaffold-layout__main',
    'div.core-rail',
    'main',
  ],
};

/** First matching descendant, or null. Never throws on a malformed selector. */
export function pick(root: ParentNode, candidates: string[]): Element | null {
  for (const selector of candidates) {
    try {
      const found = root.querySelector(selector);
      if (found) return found;
    } catch {
      /* a selector that this browser rejects is simply skipped */
    }
  }
  return null;
}

export function pickAll(root: ParentNode, candidates: string[]): Element[] {
  const out: Element[] = [];
  const seen = new Set<Element>();
  for (const selector of candidates) {
    try {
      for (const el of root.querySelectorAll(selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    } catch {
      /* skip */
    }
  }
  return out;
}

export function pickText(root: ParentNode, candidates: string[]): string {
  return pick(root, candidates)?.textContent?.trim() ?? '';
}

/** Nearest ancestor (inclusive) matching any candidate — for click attribution. */
export function closestAny(start: Element | null, candidates: string[]): Element | null {
  if (!start) return null;
  for (const selector of candidates) {
    try {
      const found = start.closest(selector);
      if (found) return found;
    } catch {
      /* skip */
    }
  }
  return null;
}

export interface SelectorReport {
  field: string;
  /** The first candidate that matched, or null if none did. */
  matched: string | null;
  /** How many elements that candidate found. */
  count: number;
  /** Every candidate tried, so a failure names what was looked for. */
  tried: number;
}

/**
 * Reports which selector families currently match the page, and which exact
 * candidate did the matching.
 *
 * LinkedIn's markup is obfuscated and reshuffles regularly, and the failure
 * mode is silent: capture quietly finds nothing and the archive just stays
 * empty. This turns that into a specific, reportable answer — which is also
 * exactly what someone needs to paste into a bug report to get the selectors
 * fixed.
 */
export function selectorHealth(root: ParentNode = document): SelectorReport[] {
  const reports: SelectorReport[] = [];
  for (const [field, candidates] of Object.entries(SELECTORS)) {
    let matched: string | null = null;
    let count = 0;
    for (const selector of candidates) {
      try {
        const found = root.querySelectorAll(selector);
        if (found.length > 0) {
          matched = selector;
          count = found.length;
          break;
        }
      } catch {
        /* a selector this browser rejects is simply skipped */
      }
    }
    reports.push({ field, matched, count, tried: candidates.length });
  }
  return reports;
}
