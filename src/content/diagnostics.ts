/**
 * Structural reconnaissance of whatever LinkedIn is actually serving.
 *
 * The selector list is a guess about someone else's markup, and when that guess
 * is wrong the useful question is not "which of my selectors failed" but "what
 * is the page actually made of". This answers that without presupposing any of
 * it — no assumed class names, no assumed data attributes.
 *
 * The method: certain leaf elements are reliably identifiable regardless of
 * LinkedIn's churn, because they are described by accessibility attributes
 * rather than by CSS classes — the React button, the reactions count, a link to
 * a profile. Walk *up* from those and the repeated ancestor they share is the
 * post card, whatever it happens to be called this month.
 *
 * The report carries structure only: tag names, class names, attribute names,
 * and text *lengths*. No post text, no author names, no URLs. It is meant to be
 * pasteable into a bug report, so it must not carry the feed with it.
 */

/** Leaves that survive markup churn because a11y attributes describe them. */
const SIGNAL_SELECTORS = [
  'button[aria-label^="React" i]',
  'button[aria-label*="reaction" i]',
  'button[aria-label*="comment" i]',
  'button[aria-label*="repost" i]',
  'a[href*="/in/"]',
  'a[href*="/feed/update/"]',
];

const MAX_WALK_UP = 14;
const SKELETON_DEPTH = 5;
const SKELETON_CHILDREN = 8;

export interface CandidateSignature {
  signature: string;
  /** How many distinct elements on the page share this signature. */
  elements: number;
  /** Mean number of signal leaves contained by each of them. */
  signalsEach: number;
  /**
   * How many *different kinds* of signal it contains. This is what separates a
   * post card from the action bar inside it: the bar holds only buttons, the
   * card holds buttons and profile links and counts.
   */
  variety: number;
  /** Typical distance above a signal leaf. */
  depth: number;
}

export interface DiagnosticsReport {
  url: string;
  title: string;
  attributeValues: { attribute: string; values: { value: string; count: number }[] }[];
  signals: { selector: string; count: number }[];
  dataAttributes: { name: string; count: number; sample: string }[];
  candidates: CandidateSignature[];
  /** Structure-only outline of the best post-card candidate. */
  skeleton: string[];
  landmarks: { selector: string; count: number }[];
  notes: string[];
}

function classesOf(el: Element): string[] {
  return [...el.classList]
    // Utility/state classes are noise; long semantic names are the signal.
    .filter((c) => c.length > 2 && !/^(is-|has-|js-)/.test(c))
    .sort();
}

function signatureOf(el: Element): string {
  const classes = classesOf(el).slice(0, 5);
  const tag = el.tagName.toLowerCase();
  return classes.length > 0 ? `${tag}.${classes.join('.')}` : tag;
}

function safeQueryAll(root: ParentNode, selector: string): Element[] {
  try {
    return [...root.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

/**
 * Every `data-*` attribute name on the page, with counts and a shape-only
 * sample. This is usually the single most diagnostic thing available: whatever
 * LinkedIn uses to key a post shows up here even when the class names have all
 * been rewritten.
 */
function collectDataAttributes(): DiagnosticsReport['dataAttributes'] {
  const seen = new Map<string, { count: number; sample: string }>();
  for (const el of safeQueryAll(document, '[class],[id],div,span,article,li')) {
    for (const attr of el.attributes) {
      if (!attr.name.startsWith('data-')) continue;
      const entry = seen.get(attr.name) ?? { count: 0, sample: '' };
      entry.count++;
      if (!entry.sample && attr.value) {
        // Digits are redacted: an activity id is an identifier, not structure.
        entry.sample = attr.value.slice(0, 60).replace(/\d{4,}/g, '<digits>');
      }
      seen.set(attr.name, entry);
    }
  }
  return [...seen.entries()]
    .map(([name, v]) => ({ name, count: v.count, sample: v.sample }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 25);
}

/**
 * Finds the repeated ancestor shared by the signal leaves — the post card.
 * Ranked by how many instances exist, since a feed has many cards and only one
 * of anything else.
 */
function findCandidates(signals: { el: Element; family: string }[]): CandidateSignature[] {
  interface Bucket {
    elements: Set<Element>;
    families: Set<string>;
    signals: number;
    depthSum: number;
    depthCount: number;
  }
  const buckets = new Map<string, Bucket>();

  for (const { el, family } of signals) {
    let node: Element | null = el.parentElement;
    for (let depth = 1; node && depth <= MAX_WALK_UP; depth++, node = node.parentElement) {
      if (node === document.body) break;
      const sig = signatureOf(node);
      // An ancestor with no classes at all is almost never the card, and
      // matching on bare tags would drown the report.
      if (!sig.includes('.')) continue;

      const bucket = buckets.get(sig) ?? {
        elements: new Set<Element>(),
        families: new Set<string>(),
        signals: 0,
        depthSum: 0,
        depthCount: 0,
      };
      bucket.elements.add(node);
      bucket.families.add(family);
      bucket.signals++;
      bucket.depthSum += depth;
      bucket.depthCount++;
      buckets.set(sig, bucket);
    }
  }

  return [...buckets.entries()]
    .map(([signature, b]) => ({
      signature,
      elements: b.elements.size,
      families: b.families,
      variety: b.families.size,
      signalsEach: Number((b.signals / Math.max(1, b.elements.size)).toFixed(1)),
      depth: Math.round(b.depthSum / Math.max(1, b.depthCount)),
    }))
    // A card repeats. One-offs are the page chrome around the feed.
    .filter((c) => c.elements >= 2)
    .sort(
      (a, b) =>
        // Variety first: an action bar repeats exactly as often as the card it
        // sits in and is shallower, so element count and depth alone would pick
        // the bar. Only the card contains every kind of signal.
        b.variety - a.variety ||
        b.elements - a.elements ||
        a.depth - b.depth,
    )
    .slice(0, 12)
    .map(({ families: _families, ...rest }) => rest);
}

/**
 * Structure-only outline of one element: tags, classes, attribute names, and
 * text lengths. Never text, never hrefs — the shape is what needs fixing, and
 * the content is nobody's business.
 */
function skeletonOf(el: Element, depth = 0, lines: string[] = []): string[] {
  if (depth > SKELETON_DEPTH) return lines;

  const attrs = [...el.attributes]
    .map((a) => a.name)
    .filter((n) => n !== 'class' && n !== 'style')
    .slice(0, 6);
  const ownText = [...el.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => (n.textContent ?? '').trim())
    .join(' ')
    .trim();

  lines.push(
    `${'  '.repeat(depth)}${signatureOf(el)}` +
      (attrs.length ? ` [${attrs.join(' ')}]` : '') +
      (ownText ? ` «${ownText.length} chars»` : ''),
  );

  const children = [...el.children].slice(0, SKELETON_CHILDREN);
  for (const child of children) skeletonOf(child, depth + 1, lines);
  if (el.children.length > SKELETON_CHILDREN) {
    lines.push(`${'  '.repeat(depth + 1)}… ${el.children.length - SKELETON_CHILDREN} more siblings`);
  }
  return lines;
}

/**
 * Distinct values of the attributes that carry meaning on a server-driven page.
 * `componentkey` and `role` name what a node *is*, which is exactly what a
 * durable selector should key on — unlike the class names, which are build
 * hashes.
 */
const VALUED_ATTRIBUTES = ['componentkey', 'role', 'data-testid', 'data-component-type'];

function collectAttributeValues(): DiagnosticsReport['attributeValues'] {
  return VALUED_ATTRIBUTES.map((attribute) => {
    const counts = new Map<string, number>();
    for (const el of safeQueryAll(document, `[${attribute}]`)) {
      const value = el.getAttribute(attribute) ?? '';
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return {
      attribute,
      values: [...counts.entries()]
        .map(([value, count]) => ({ value: value.slice(0, 60), count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 20),
    };
  }).filter((a) => a.values.length > 0);
}

/**
 * Build-hash class names look like `_620c85ec` or `c698a394`: hex, no words.
 * If most of the page looks like that, class-based selectors are not merely
 * broken — they cannot be fixed, because they change on the next deploy.
 */
function classesLookHashed(): { hashed: number; total: number } {
  let hashed = 0;
  let total = 0;
  for (const el of safeQueryAll(document, '[class]').slice(0, 2000)) {
    for (const cls of el.classList) {
      total++;
      if (/^_?[0-9a-f]{6,10}$/i.test(cls)) hashed++;
    }
  }
  return { hashed, total };
}

/** Broad structural landmarks, to locate the feed container. */
const LANDMARKS = [
  'main',
  'main [role="list"]',
  'main [role="list"] > [role="listitem"]',
  '[role="listitem"]',
  '[componentkey]',
  '[data-sdui-screen]',
  '[role="feed"]',
  '[role="article"]',
  'article',
  '[aria-label*="feed" i]',
  '[data-view-name]',
  '[data-urn]',
  '[data-id]',
  '[data-finite-scroll-hotkey-item]',
];

export function collectDiagnostics(): DiagnosticsReport {
  const notes: string[] = [];

  const signals: { selector: string; count: number }[] = [];
  const signalElements: { el: Element; family: string }[] = [];
  for (const selector of SIGNAL_SELECTORS) {
    const found = safeQueryAll(document, selector);
    signals.push({ selector, count: found.length });
    for (const el of found) signalElements.push({ el, family: selector });
  }

  const candidates = findCandidates(signalElements);

  // Pick the card: the most-repeated candidate that still contains signals.
  const best = candidates.find((c) => c.signalsEach >= 1 && c.elements >= 3) ?? candidates[0];
  let skeleton: string[] = [];
  if (best) {
    const example = safeQueryAll(
      document,
      best.signature
        .split('.')
        .map((part, i) => (i === 0 ? part : `.${CSS.escape(part)}`))
        .join(''),
    )[0];
    if (example) skeleton = skeletonOf(example);
    else notes.push(`Could not re-select the best candidate "${best.signature}".`);
  } else {
    notes.push('No repeated ancestor found above any signal element.');
  }

  if (signalElements.length === 0) {
    notes.push(
      'No signal elements at all — the feed may not have rendered yet, or this is not a feed page.',
    );
  }

  const { hashed, total } = classesLookHashed();
  if (total > 0 && hashed / total > 0.5) {
    notes.push(
      `${Math.round((hashed / total) * 100)}% of class names look like build hashes — ` +
        'class-based selectors cannot survive here; prefer roles and componentkey.',
    );
  }

  return {
    url: location.pathname,
    title: document.title.slice(0, 80),
    attributeValues: collectAttributeValues(),
    signals,
    dataAttributes: collectDataAttributes(),
    candidates,
    skeleton,
    landmarks: LANDMARKS.map((selector) => ({
      selector,
      count: safeQueryAll(document, selector).length,
    })),
    notes,
  };
}

/** Renders the report as pasteable plain text. */
export function formatDiagnostics(report: DiagnosticsReport): string {
  const lines: string[] = [
    '### Feed Organizer — page structure report',
    `path: ${report.url}`,
    `title: ${report.title}`,
    '',
    '## signal leaves (a11y-described, survive class churn)',
    ...report.signals.map((s) => `  ${String(s.count).padStart(4)}  ${s.selector}`),
    '',
    '## data-* attributes present (name, count, shape-only sample)',
    ...report.dataAttributes.map(
      (d) => `  ${String(d.count).padStart(4)}  ${d.name}${d.sample ? ` = ${d.sample}` : ''}`,
    ),
    '',
    '## semantic attribute values (durable selector material)',
    ...report.attributeValues.flatMap((a) => [
      `  ${a.attribute}:`,
      ...a.values.map((v) => `    ${String(v.count).padStart(4)}  ${v.value}`),
    ]),
    '',
    '## repeated ancestors of those leaves (post-card candidates)',
    ...report.candidates.map(
      (c) =>
        `  ${String(c.elements).padStart(4)}x  ${c.variety} kinds  depth ${c.depth}  ~${c.signalsEach} each  ${c.signature}`,
    ),
    '',
    '## structural landmarks',
    ...report.landmarks.map((l) => `  ${String(l.count).padStart(4)}  ${l.selector}`),
    '',
    '## best candidate, structure only (no text, no urls)',
    ...(report.skeleton.length ? report.skeleton.map((l) => `  ${l}`) : ['  (none)']),
  ];
  if (report.notes.length) {
    lines.push('', '## notes', ...report.notes.map((n) => `  - ${n}`));
  }
  return lines.join('\n');
}
