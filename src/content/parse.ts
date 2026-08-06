/**
 * DOM -> Post.
 *
 * Pure and side-effect free so it can be unit-tested against saved fixtures,
 * which is the only sane way to keep up with LinkedIn's markup churn.
 */
import type { Post, PostSource } from '@/common/types';
import { cleanDisplayText, contentHash, extractLinks, parseCount } from '@/common/text';
import { SELECTORS, pick, pickAll, pickText } from './selectors';

const HTML_SNIPPET_LIMIT = 4000;

/** Screen-reader duplicates that would otherwise double every post's text. */
const A11Y_NOISE = '.visually-hidden, [class*="visually-hidden"], .a11y-text, [aria-hidden="false"] + .visually-hidden';

/**
 * Controls and icons that sit inside the text but are not part of it — the
 * "…more" truncation toggle above all, which LinkedIn nests *within* the body
 * span.
 */
const NOT_PROSE = 'button, svg, [role="button"]';

/**
 * Reads user-visible text, preserving the line breaks LinkedIn renders as
 * `<br>` — post structure carries meaning, and the LLM scores formatting.
 */
export function readableText(el: Element | null): string {
  if (!el) return '';
  const clone = el.cloneNode(true) as Element;
  for (const noisy of clone.querySelectorAll(A11Y_NOISE)) noisy.remove();
  for (const control of clone.querySelectorAll(NOT_PROSE)) control.remove();
  for (const br of clone.querySelectorAll('br')) br.replaceWith('\n');
  for (const block of clone.querySelectorAll('p, div, li')) block.append('\n');
  return cleanDisplayText(clone.textContent ?? '');
}

/**
 * The canonical share URL LinkedIn's own "Copy link to post" produces:
 * `/posts/<author-slug>_<title-slug>-activity-<id>-<hash>`.
 *
 * This is the form a permalink actually takes in the wild, and it was being
 * ignored entirely — a card carrying only this link came out with no URN, a
 * content-hash id, and an empty `post_url`, which for an archive means the post
 * is saved but no longer openable.
 */
const POSTS_PERMALINK = /\/posts\/[^/?#]*?-activity-(\d+)/i;

/** LinkedIn's activity URN, from wherever this version of the DOM keeps it. */
export function extractUrn(el: Element, body: Element | null = null): string | null {
  for (const attr of ['data-urn', 'data-id', 'data-activity-urn']) {
    const value = el.getAttribute(attr);
    if (value?.includes('urn:li:')) return value;
  }
  const nested = el.querySelector('[data-urn*="urn:li:"], [data-id*="urn:li:"]');
  for (const attr of ['data-urn', 'data-id']) {
    const value = nested?.getAttribute(attr);
    if (value?.includes('urn:li:')) return value;
  }
  // The permalink in the post's own control menu.
  const update = el.querySelector<HTMLAnchorElement>('a[href*="/feed/update/urn:li:"]');
  const match = update?.getAttribute('href')?.match(/urn:li:[a-zA-Z]+:\d+/);
  if (match) return match[0];

  // The share-link form, which carries the activity id in its slug.
  const posts = findPostsPermalink(el, body);
  const id = posts?.match(POSTS_PERMALINK)?.[1];
  if (id) return `urn:li:activity:${id}`;

  return scanForUrn(el);
}

const URN_ANYWHERE = /urn:li:(?:activity|ugcPost|share):\d+/g;

/**
 * Last resort: find the URN anywhere in the card's own markup.
 *
 * On the server-driven feed none of the documented attributes exist and the
 * "Copy link" anchor only renders once the overflow menu is opened — so a post
 * could be archived with no permalink at all, which makes the archive a dead
 * end at exactly the moment it is supposed to pay off. The id does still tend
 * to appear *somewhere*: a tracking attribute, a media URL, a nested control.
 *
 * Guarded against the obvious way this goes wrong. A card that embeds a second
 * post — a reshare, or a link to somebody else's update — contains more than one
 * URN, and picking one at random would file this post under a stranger's id.
 * Ambiguity therefore yields nothing: a missing link is recoverable, a
 * confidently wrong one is not.
 */
export function scanForUrn(el: Element): string | null {
  const found = el.outerHTML.match(URN_ANYWHERE);
  if (!found) return null;
  const distinct = [...new Set(found)];
  return distinct.length === 1 ? distinct[0]! : null;
}

/**
 * A `/posts/` link that belongs to *this* card rather than one it mentions.
 *
 * The distinction matters: a post linking to somebody else's post puts exactly
 * the same URL shape in its body, and treating that as this post's permalink
 * would file the card under a stranger's id. Anything inside the body block is
 * therefore excluded — it is a link the author shared, and `readLinks` already
 * captures it as one.
 */
function findPostsPermalink(el: Element, body: Element | null): string | null {
  for (const anchor of el.querySelectorAll<HTMLAnchorElement>('a[href*="/posts/"]')) {
    if (body && (body === anchor || body.contains(anchor))) continue;
    const href = anchor.getAttribute('href') ?? '';
    if (POSTS_PERMALINK.test(href)) return href;
  }
  return null;
}

/**
 * Where this post lives, preferring the link LinkedIn itself would hand you.
 *
 * `/posts/…` is canonical, human-readable, and survives being pasted anywhere;
 * `/feed/update/<urn>/` is the reconstruction used when the card doesn't carry a
 * share link. Both resolve, so the nicer one wins when it is available.
 */
export function extractPostUrl(
  el: Element,
  urn: string | null,
  body: Element | null = null,
): string {
  const shared = findPostsPermalink(el, body);
  if (shared) {
    try {
      return new URL(shared, 'https://www.linkedin.com').toString();
    } catch {
      /* fall through to the URN form */
    }
  }
  return urn ? `https://www.linkedin.com/feed/update/${urn}/` : '';
}

/**
 * A count, preferring the accessibility label over rendered text.
 *
 * The label is both exact and stable ("1,234 reactions"), where the rendered
 * text is abbreviated ("1.2K") — and on the current feed the spans *inside* the
 * button are per-reaction-type icon counts, so reading the nearest text gives a
 * wrong, plausible-looking small number. Hence the walk up to whichever
 * ancestor actually carries the label.
 */
/**
 * A count, read from any accessibility label in the card that pairs a number
 * with the right noun — "431 reactions", "8 comments".
 *
 * Positional selectors are the wrong tool here. On some cards the counts and
 * the action buttons share one row, so "the first element matching
 * `button[aria-label*=comment]`" can be the *Comment* action (no number at
 * all), and a composer prompt labelled "0 comments" can shadow the real total.
 * Scanning labels and taking the largest fixes both: a stray zero loses to the
 * genuine count, and an unnumbered control never matches.
 */
function readLabelledCount(card: Element, noun: RegExp): number | null {
  let best: number | null = null;
  for (const el of card.querySelectorAll('[aria-label], [title]')) {
    const label = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '';
    if (!noun.test(label)) continue;
    // The number has to belong to the noun, not merely share a label with it.
    if (!new RegExp(`\\d[\\d.,]*\\s*[KMB]?\\s*${noun.source}`, 'i').test(label)) continue;
    const parsed = parseCount(label);
    if (parsed !== null && (best === null || parsed > best)) best = parsed;
  }
  return best;
}

/** Falls back to the selector list when no label carries the count. */
function readCount(root: ParentNode, candidates: string[]): number | null {
  for (const el of pickAll(root, candidates)) {
    for (let node: Element | null = el; node && node !== root; node = node.parentElement) {
      const label = node.getAttribute('aria-label') ?? node.getAttribute('title');
      const parsed = label ? parseCount(label) : null;
      if (parsed !== null) return parsed;
      if (node.tagName === 'BUTTON') break;
    }
    const fromText = parseCount(el.textContent ?? '');
    if (fromText !== null) return fromText;
  }
  return null;
}

const LINKEDIN_HOST = /^https?:\/\/([a-z0-9-]+\.)*linkedin\.com(\/|$)/i;

/**
 * LinkedIn paths that are a *thing someone wrote*, not chrome.
 *
 * The blanket "drop every linkedin.com link" rule was too broad: it also threw
 * away LinkedIn's own long-form articles, which are among the most substantial
 * things the feed ever links to. Hashtags, mentions, profiles and search remain
 * navigation and stay excluded.
 */
const LINKEDIN_CONTENT_PATH = /^\/(?:pulse|newsletters|events|learning|posts)\//i;

/**
 * Absolute form of an href as written in the DOM.
 *
 * LinkedIn renders plenty of its own links relatively (`/pulse/…`), and those
 * were being dropped on the floor: the old check rejected anything not starting
 * with `http`, so a relative link to a LinkedIn article never reached the
 * archive at all. Resolved against linkedin.com rather than against
 * `document.baseURI`, so the result does not depend on which page the parser
 * happens to be running on.
 */
function absoluteHref(href: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith('#') || /^(?:javascript|mailto|tel):/i.test(raw)) return null;
  try {
    const url = new URL(raw, 'https://www.linkedin.com');
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function isSharedLink(url: string): boolean {
  if (!LINKEDIN_HOST.test(url)) return true; // lnkd.in and the open web
  try {
    return LINKEDIN_CONTENT_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function readLinks(textEl: Element | null, text: string): string[] {
  const links = new Set<string>();
  for (const found of extractLinks(text)) {
    const url = absoluteHref(found);
    if (url && isSharedLink(url)) links.add(url);
  }
  for (const anchor of textEl?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []) {
    const url = absoluteHref(anchor.getAttribute('href') ?? '');
    if (url && isSharedLink(url)) links.add(url);
  }
  return [...links].slice(0, 20);
}

const REPOST_PHRASE = /^(.{1,80}?)\s+(?:reposted|shared)\s+this\b/i;

/**
 * "Jane Doe reposted this" — distinct from "Jane Doe commented on this", and
 * from the Repost *button*, which says only "Repost".
 *
 * Falls back to scanning short text nodes for the phrase, because on the
 * server-driven feed the header has no class to select.
 */
function readRepostHeader(el: Element): string {
  const header = pickText(el, SELECTORS.repostHeader);
  const classMatch = header.match(REPOST_PHRASE);
  if (classMatch?.[1]) return classMatch[1].trim();

  for (const node of el.querySelectorAll('span, div, p')) {
    // Long blocks are the post body, which may well discuss reposting.
    const text = (node.textContent ?? '').trim();
    if (text.length > 90 || node.querySelector('button')) continue;
    const match = text.match(REPOST_PHRASE);
    if (match?.[1]) return match[1].trim();
  }
  return '';
}


/* ------------------------------------------------------ structural fallbacks */

/**
 * When class selectors fail, read the card by its shape instead.
 *
 * LinkedIn's server-driven feed hashes its class names per build, so a
 * class-based selector cannot survive a deploy. These fallbacks lean only on
 * things that carry meaning: a link to a profile is the author, accessibility
 * labels carry the counts, and the post body is simply the largest block of
 * text in the card that isn't part of the author line and holds no controls.
 */

const PROFILE_LINK = 'a[href*="/in/"], a[href*="/company/"]';

/**
 * "Naiyarah Hussain likes this" — LinkedIn wrapping somebody else's post in a
 * header naming the connection who interacted with it. The connection is not
 * the author, and the header is not the post.
 */
const SOCIAL_PROOF =
  /\b(?:likes?|liked|loves?|celebrates?|supports?|finds? this insightful|commented on|reacted to|reposted|shared|follows?)\s+this\b/i;

/** "• 2nd", "1st", "Following" — connection metadata, not content. */
const CONNECTION_DEGREE = /(?:^|[•·|\s])(?:1st|2nd|3rd\+?|Following)(?:$|[•·|\s])/i;

/** True when this link sits inside a social-proof header rather than the byline. */
function isSocialProof(link: Element, card: Element): boolean {
  let node: Element | null = link.parentElement;
  for (let i = 0; node && node !== card && i < 3; i++, node = node.parentElement) {
    const text = (node.textContent ?? '').trim();
    // Short, because the phrase can legitimately appear inside a long post body.
    if (text.length <= 160 && SOCIAL_PROOF.test(text)) return true;
  }
  return false;
}

/** "View Alice Example’s profile" -> "Alice Example". */
function cleanProfileLabel(label: string): string {
  return label
    .replace(/^\s*view\s+/i, '')
    .replace(/[’']s\s+profile\s*$/i, '')
    .replace(/\s*[•·|]\s*.*$/, '')
    .trim();
}

/**
 * The author, read structurally.
 *
 * The first profile link in a card is the *avatar*, which contains an image and
 * no text — taking its `textContent` yields an empty string, which is why every
 * post showed up as "Unknown". So: prefer a profile link that actually has
 * text, and fall back to the avatar's `alt` or the link's own label, both of
 * which carry the name for screen readers.
 */
function findAuthor(card: Element): { link: HTMLAnchorElement | null; name: string } {
  const all = [...card.querySelectorAll<HTMLAnchorElement>(PROFILE_LINK)];
  // Drop the "X likes this" header's link: it names a connection, not the
  // author. Keep it as a last resort in case the byline has no link at all.
  const byline = all.filter((link) => !isSocialProof(link, card));
  const candidates = byline.length > 0 ? byline : all;

  const first = candidates[0];
  if (!first) return { link: null, name: '' };

  // Identity comes from the *first* link's href, not from the first link that
  // happens to have text. The byline's avatar link has no text, and a post that
  // @-mentions somebody contains their profile link further down — reading the
  // first link with text would credit the post to the person it mentions.
  const href = (first.getAttribute('href') ?? '').split('?')[0];
  const samePerson = candidates.filter(
    (link) => (link.getAttribute('href') ?? '').split('?')[0] === href,
  );

  for (const link of samePerson) {
    const text = (link.textContent ?? '').trim();
    if (text) return { link, name: text };
  }
  // Avatar-only byline: the name lives on the image's alt or the link's label,
  // both of which exist for screen readers.
  for (const link of samePerson) {
    const alt = link.querySelector('img')?.getAttribute('alt')?.trim();
    if (alt) return { link, name: alt };
    const label = link.getAttribute('aria-label')?.trim();
    if (label) return { link, name: cleanProfileLabel(label) };
  }
  return { link: first, name: '' };
}

const AGE_ANYWHERE = /(?:^|[\s•·|])(\d+\s*(?:s|m|h|d|w|mo|yr)|\d+\s+\w+\s+ago)(?:$|[\s•·|])/i;

/**
 * The byline block: the smallest region around the author's link that also
 * carries the post's timestamp.
 *
 * Worth isolating because it is *long* — name, connection degree, a headline
 * that can run to 150 characters, and an edited-at stamp. On a post with a
 * short body it beats the body at "largest block of text", which is exactly how
 * a captured post came out reading "Anitha Senthilnathan • 2nd • AI & Cloud
 * Solutions Architect …" instead of what she wrote.
 */
function findActorRegion(card: Element, authorLink: Element | null): Element | null {
  if (!authorLink) return null;

  let node: Element | null = authorLink.parentElement;
  for (let i = 0; node && node !== card && i < 6; i++, node = node.parentElement) {
    const text = (node.textContent ?? '').trim();
    // Cap the size so we stop at the byline rather than walking out to the card.
    if (text.length > 500) break;
    if (AGE_ANYWHERE.test(text) || CONNECTION_DEGREE.test(text)) return node;
  }

  // Never return the card: excluding it would exclude the post along with the
  // byline. When the author's link hangs directly off the card there is no
  // byline block to speak of, so only the link itself is metadata.
  const parent = authorLink.parentElement;
  return parent && parent !== card && card.contains(parent) ? parent : authorLink;
}

/**
 * The author's headline, read out of the byline: the longest line there that
 * isn't their name, their connection degree, or the timestamp.
 */
function findHeadline(actor: Element | null, authorName: string): string {
  if (!actor) return '';
  let best = '';
  for (const el of actor.querySelectorAll('p, span, div')) {
    if (el.querySelector('a, img, button')) continue;
    const text = (el.textContent ?? '').trim();
    if (text.length <= best.length) continue;
    if (!text || text === authorName || authorName.includes(text)) continue;
    if (CONNECTION_DEGREE.test(text) || AGE_ANYWHERE.test(text)) continue;
    best = text;
  }
  return best;
}

function depthWithin(card: Element, el: Element): number {
  let depth = 0;
  for (let n: Element | null = el; n && n !== card; n = n.parentElement) depth++;
  return depth;
}

/**
 * The largest block of text in the card that contains no controls.
 *
 * Excluding any subtree containing a `button` prunes the action bar and every
 * wrapper around it, which leaves the body as the biggest thing left. Among
 * near-equal candidates the *deepest* wins, so we get the tight commentary
 * element rather than an outer wrapper that also swallows the author line.
 *
 * Profile links are deliberately not excluded: a post that @-mentions someone
 * contains one in its body, and excluding them would throw the body away.
 */
function findTextBlock(card: Element, exclude: (Element | null)[] = []): Element | null {
  const skip = exclude.filter((el): el is Element => el !== null);
  const candidates: { el: Element; length: number }[] = [];

  for (const el of card.querySelectorAll('*')) {
    // Controls themselves are never the body.
    if (el.tagName === 'BUTTON' || el.closest(NOT_PROSE)) continue;
    // The byline and the social-proof header are metadata, not the post.
    if (skip.some((region) => region === el || region.contains(el) || el.contains(region))) continue;

    // Measured with controls stripped out. Ranking on raw text length and
    // skipping anything containing a button was the earlier approach, and it
    // discarded the post entirely whenever LinkedIn nested its "…more" toggle
    // inside the body span — which it does.
    const length = readableText(el).length;
    if (length > 0) candidates.push({ el, length });
  }
  if (candidates.length === 0) return null;

  // The floor is deliberately low. It used to be 25 characters, standing in for
  // "this is a headline, not a post" — but now that the byline is excluded
  // outright, that job is done properly and a genuinely short post ("Short
  // body.") must not be thrown away. Whether a card is a post at all is decided
  // by `looksLikePost`, not by how much its author wrote.
  const longest = Math.max(...candidates.map((c) => c.length));
  if (longest < 3) return null;

  return candidates
    .filter((c) => c.length >= longest * 0.9)
    .sort((a, b) => depthWithin(card, b.el) - depthWithin(card, a.el))[0]!.el;
}

/**
 * Evidence that a card is somebody's post rather than page furniture.
 *
 * Replaces an earlier text-length heuristic, which conflated "short" with "not
 * a post" and silently dropped brief updates. A post has an author to attribute
 * it to, or controls to act on it with, or a permalink; an ad slot, a
 * "people you may know" rail, or an unhydrated placeholder has none of those.
 */
function looksLikePost(card: Element): boolean {
  return Boolean(
    card.querySelector(PROFILE_LINK) ||
      card.querySelector('button[aria-label^="React" i], button[aria-label*="comment" i]') ||
      card.querySelector('a[href*="/feed/update/"]'),
  );
}

/**
 * Media that isn't an avatar or a button icon.
 *
 * Position does nearly all the work: avatars sit inside the profile link and
 * icons sit inside controls, so excluding both leaves post media. Size is
 * checked only via the declared `width` *attribute*, never the rendered one —
 * a lazily-loaded post image reports a rendered width of 0 or 1 until it
 * arrives, which would make real media look like an icon.
 */
function hasStructuralMedia(card: Element): boolean {
  for (const el of card.querySelectorAll('img, video')) {
    if (el.closest(PROFILE_LINK) || el.closest('button')) continue;
    const declared = Number(el.getAttribute('width') ?? '');
    if (Number.isFinite(declared) && declared > 0 && declared < 40) continue;
    return true;
  }
  return false;
}

const RELATIVE_AGE = /^\s*(\d+\s*(?:s|m|h|d|w|mo|yr)|\d+\s+\w+\s+ago)\b/i;

/** A short node near the author reading like "3h" or "2 days ago". */
/**
 * The age, from whatever element happens to hold it.
 *
 * Deliberately not a tag whitelist. This used to look only at `span, time, p`,
 * which quietly returned nothing on any surface that renders the byline as
 * `div`s — including the saved-posts page, where the age is the *only*
 * timestamp LinkedIn shows at all. Assuming a tag is the same mistake as
 * assuming a class name, just less obvious.
 *
 * The narrowest match wins: a container holding "1mo · Public" and a child
 * holding "1mo" both match, and the child is the one that means it.
 */
function findRelativeAge(card: Element): string {
  let best: string | null = null;
  let bestLength = Infinity;
  for (const el of card.querySelectorAll('*')) {
    if (el.querySelector('button, a, svg')) continue; // a byline, not a control
    const text = (el.textContent ?? '').trim();
    if (!text || text.length > 24 || text.length >= bestLength) continue;
    const match = text.match(RELATIVE_AGE);
    if (match) {
      best = match[1]!.trim();
      bestLength = text.length;
    }
  }
  return best ?? '';
}

export interface ParseOptions {
  now: number;
  keepHtml: boolean;
  /** Which LinkedIn surface this card was rendered on. Defaults to the feed. */
  source?: PostSource;
}

export function parsePost(
  el: Element,
  { now, keepHtml, source = 'feed' }: ParseOptions,
): Post | null {
  const author = findAuthor(el);
  const actorRegion = findActorRegion(el, author.link);
  const proofHeader = [...el.querySelectorAll<HTMLAnchorElement>(PROFILE_LINK)]
    .filter((link) => isSocialProof(link, el))
    .map((link) => link.parentElement)[0] ?? null;

  // Class selectors first; shape when they miss. On the current server-driven
  // feed the second path is the one that runs.
  const textEl = pick(el, SELECTORS.text) ?? findTextBlock(el, [actorRegion, proofHeader]);
  const text = readableText(textEl);
  const mediaPresent = pick(el, SELECTORS.media) !== null || hasStructuralMedia(el);

  // Nothing to record, or nothing that identifies this as a post: an ad slot, a
  // "people you may know" carousel, or a card LinkedIn hasn't hydrated yet.
  if (!text && !mediaPresent) return null;
  if (!looksLikePost(el)) return null;

  const authorName = pickText(el, SELECTORS.authorName) || author.name;

  const urn = extractUrn(el, textEl);
  const hash = contentHash(authorName, text);
  const repostedBy = readRepostHeader(el);

  return {
    post_id: urn ?? `hash:${hash}`,
    content_hash: hash,
    author_name: authorName,
    author_headline:
      pickText(el, SELECTORS.authorHeadline) || findHeadline(actorRegion, author.name),
    author_url: author.link?.href?.split('?')[0] ?? '',
    post_url: extractPostUrl(el, urn, textEl),
    text,
    links: readLinks(textEl, text),
    media_present: mediaPresent,
    reactions: readLabelledCount(el, /reactions?/) ?? readCount(el, SELECTORS.reactionsCount),
    comments_count: readLabelledCount(el, /comments?/) ?? readCount(el, SELECTORS.commentsCount),
    reposts: readLabelledCount(el, /reposts?/) ?? readCount(el, SELECTORS.repostsCount),
    posted_at_text: extractPostedAt(el),
    is_repost: repostedBy.length > 0,
    reposted_by: repostedBy,
    captured_at: now,
    first_seen_at: now,
    raw_html_snippet: keepHtml ? el.outerHTML.slice(0, HTML_SNIPPET_LIMIT) : '',
    source,
  };
}

/**
 * LinkedIn's relative age ("2d", "3 hours ago"), captured verbatim. It is not
 * parsed into a timestamp on purpose — it is rounded, sometimes reflects edit
 * time, and `first_seen_at` is the honest number for "when did this reach me".
 */
export function extractPostedAt(el: Element): string {
  const sub = el.querySelector('.update-components-actor__sub-description');
  const raw = sub?.textContent ?? '';
  const match = raw.match(/(\d+\s*(?:s|m|h|d|w|mo|yr)\b|\d+\s+\w+\s+ago)/i);
  return match?.[0]?.trim() ?? findRelativeAge(el);
}
