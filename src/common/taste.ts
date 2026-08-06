/**
 * Reading `profile.md` as structure rather than as prose.
 *
 * The profile is the taste model, and it is deliberately a markdown file a
 * human writes. That means anything that wants to *use* it — the graph's
 * labelling, the interest highlighting — has to parse it back. This module is
 * that parser, and it is intentionally forgiving: the file is hand-edited, so
 * every heading it looks for is optional and a profile it cannot understand
 * degrades to "no opinion" rather than to a wrong opinion.
 *
 * No LLM here. Deciding whether a bucket matches a stated interest is a lexical
 * question, and answering it locally means the graph labels itself with no key
 * configured and no request leaving the machine.
 */

/** Words too common to carry topic meaning. Kept short on purpose. */
const STOPWORDS = new Set([
  'a', 'about', 'actually', 'agree', 'all', 'am', 'an', 'and', 'any', 'anything', 'are', 'as',
  'at', 'be', 'been', 'being', 'but', 'by', 'can', 'do', 'does', 'doing', 'else', 'every', 'for',
  'from', 'get', 'good', 'happened', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it',
  'its', 'just', 'like', 'looks', 'me', 'more', 'my', 'no', 'not', 'of', 'on', 'one', 'or',
  'other', 'out', 'over', 'own', 'post', 'posts', 'really', 'said', 'same', 'someone', 'something',
  'stuff', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'thing',
  'things', 'this', 'those', 'to', 'up', 'use', 'very', 'was', 'what', 'when', 'which', 'who',
  'why', 'will', 'with', 'without', 'work', 'working', 'would', 'you', 'your',
]);

/** A profile.md, understood. Empty fields mean "the profile did not say". */
export interface TasteProfile {
  /** First real sentence of the identity section — the graph's subtitle. */
  identity: string;
  /** Bullet lines under an "interests" heading, verbatim. */
  interests: string[];
  /** Bullet lines under an "anti-interests" / "not interested" heading. */
  antiInterests: string[];
  /** Lower-cased significant stems drawn from `interests`. */
  interestTerms: Set<string>;
  antiTerms: Set<string>;
  /** True when there is enough here to have an opinion about a topic. */
  hasOpinion: boolean;
}

/**
 * A profile with no opinions. A factory rather than a shared constant, because it
 * holds Sets — one caller mutating a shared default would poison every other
 * "no profile configured" read in the session.
 */
export function emptyTaste(): TasteProfile {
  return {
    identity: '',
    interests: [],
    antiInterests: [],
    interestTerms: new Set(),
    antiTerms: new Set(),
    hasOpinion: false,
  };
}

/** How a topic sits relative to the profile. */
export type Alignment = 'interest' | 'anti' | 'neutral';

interface Section {
  heading: string;
  lines: string[];
}

function splitSections(md: string): Section[] {
  const sections: Section[] = [{ heading: '', lines: [] }];
  for (const raw of md.split(/\r?\n/)) {
    const heading = raw.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (heading) sections.push({ heading: heading[1]!.trim(), lines: [] });
    else sections[sections.length - 1]!.lines.push(raw);
  }
  return sections;
}

function bullets(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const bullet = line.match(/^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/);
    const text = (bullet ? bullet[1]! : '').replace(/\*\*|__|`/g, '').trim();
    if (text) out.push(text);
  }
  return out;
}

function prose(lines: string[]): string {
  return lines
    .filter((l) => !/^\s*(?:[-*+•]|\d+[.)])\s+/.test(l))
    .join(' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reduces a word to a comparison key. Chopping a trailing "s"/"es"/"ing" makes
 * "migration" and "migrations" match, which is the whole point; it is a stem,
 * not a lemma, and it does not need to be linguistically defensible.
 */
export function stem(word: string): string {
  const w = word.toLowerCase().replace(/[^a-z0-9+#]/g, '');
  if (w.length <= 4) return w;
  return w
    .replace(/(?:ies)$/, 'y')
    .replace(/(?:ing|ies|ed|es|s)$/, '');
}

/**
 * Significant stems in a phrase: no stopwords, nothing shorter than 3 chars —
 * except a token carrying `+` or `#`, because "C#" and "C++" are exactly the
 * kind of term a profile is written to name and a length floor would eat them.
 */
export function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().split(/[^a-z0-9+#]+/)) {
    if (!word || STOPWORDS.has(word)) continue;
    const s = stem(word);
    if (s.length >= 3 || /[+#]/.test(s)) out.add(s);
  }
  return out;
}

const INTEREST_HEADING = /interest|care about|want|like to read|looking for|topics/i;
const ANTI_HEADING = /anti|not interested|don'?t|dislike|avoid|noise|mute|less of/i;
const IDENTITY_HEADING = /who i am|about me|me\b|background|role|context/i;

export function parseProfile(md: string): TasteProfile {
  if (!md.trim()) return emptyTaste();

  const sections = splitSections(md);
  const interests: string[] = [];
  const antiInterests: string[] = [];
  let identity = '';

  for (const section of sections) {
    // Anti first: "Anti-interests" also matches the interest pattern.
    if (ANTI_HEADING.test(section.heading)) antiInterests.push(...bullets(section.lines));
    else if (INTEREST_HEADING.test(section.heading)) interests.push(...bullets(section.lines));
    else if (!identity && IDENTITY_HEADING.test(section.heading)) identity = prose(section.lines);
  }

  // A profile with no headings at all is still a description of somebody.
  if (!identity) identity = prose(sections[0]!.lines);
  if (interests.length === 0 && antiInterests.length === 0) {
    interests.push(...bullets(sections.flatMap((s) => s.lines)));
  }

  const firstSentence = identity.match(/^(.{0,220}?[.!?])(?:\s|$)/);
  const interestTerms = new Set<string>();
  for (const line of interests) for (const t of terms(line)) interestTerms.add(t);
  const antiTerms = new Set<string>();
  for (const line of antiInterests) for (const t of terms(line)) antiTerms.add(t);
  // A term stated on both sides is ambiguous, and the profile is the authority
  // on nothing here — drop it rather than let ordering decide.
  for (const t of interestTerms) if (antiTerms.has(t)) antiTerms.delete(t), interestTerms.delete(t);

  return {
    identity: firstSentence ? firstSentence[1]!.trim() : identity,
    interests,
    antiInterests,
    interestTerms,
    antiTerms,
    hasOpinion: interestTerms.size > 0 || antiTerms.size > 0,
  };
}

/**
 * Which side of the profile a piece of text falls on.
 *
 * Anti-interests win ties: the profile calling something out by name is a
 * stronger, more deliberate signal than a topic word happening to overlap.
 */
export function alignmentOf(text: string, taste: TasteProfile): Alignment {
  if (!taste.hasOpinion) return 'neutral';
  const found = terms(text);
  let interest = 0;
  let anti = 0;
  for (const t of found) {
    if (taste.antiTerms.has(t)) anti++;
    if (taste.interestTerms.has(t)) interest++;
  }
  if (anti > 0 && anti >= interest) return 'anti';
  if (interest > 0) return 'interest';
  return 'neutral';
}

/**
 * Where a written-out interest stops being a topic and starts being a
 * qualification: "Concrete numbers *from* real production rollouts".
 */
const TOPIC_TAIL = /\s+(?:from|about|with|within|in|for|on|by|that|when|where|written)\s+/i;

/**
 * The graph's own label, drawn from the profile.
 *
 * Interest bullets are written as sentences ("Storage engines, query planners,
 * and migration war stories"), so the headline takes the leading noun phrase of
 * each rather than the whole line — a title has to fit on one line to work.
 */
export function graphLabel(taste: TasteProfile, max = 3): { title: string; subtitle: string } {
  const topics = taste.interests
    .map((line) => line.split(/[,;:—–(]|\s+-\s+/)[0]!.split(TOPIC_TAIL)[0]!.trim())
    .filter((t) => t.length > 2)
    .map((t) => (t.length > 44 ? `${t.slice(0, 43).trimEnd()}…` : t))
    .slice(0, max);

  return {
    title: topics.length > 0 ? topics.join(' · ') : 'Everything you have read',
    subtitle: taste.identity,
  };
}
