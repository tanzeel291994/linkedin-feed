/**
 * Topics, derived from the posts themselves.
 *
 * No fixed vocabulary and no model. The labels come out of what your feed
 * actually contains — hashtags people wrote, and phrases that keep recurring
 * across different posts — which means the archive organises itself from the
 * first post captured, with no key configured and nothing sent anywhere.
 *
 * The organize pass improves on this when it runs: an LLM bucket label is a
 * better name than a bigram. But it is an *upgrade*, never the entry fee. A tool
 * whose main screen is empty until you configure an API key has no main screen.
 *
 * Quality over quantity, deliberately. A bad topic makes the whole page look
 * stupid, so everything here errs toward emitting fewer, surer topics: a phrase
 * has to recur across several *different* posts, single words lose to the
 * two-word phrases that contain them, and a long list of stopwords keeps
 * LinkedIn's ambient filler ("excited to share", "grateful", "team") out.
 */
import { truncate } from './text';
import { stem } from './taste';
import type { TopicSummary, TopicsOverview } from './types';

/** A topic and the posts that put it there. */
export interface Topic {
  /** Stem-based slug; stable across casing, plurals and punctuation. */
  topic_id: string;
  /** Best human rendering seen in the data. */
  label: string;
  /** Distinct posts mentioning it. */
  post_ids: string[];
  /** Someone wrote it as `#hashtag` — a topic the author named themselves. */
  from_hashtag: boolean;
  /** An LLM bucket label, which outranks anything found lexically. */
  from_model: boolean;
}

export interface TopicOptions {
  /**
   * Distinct posts a phrase needs before it counts. Two is enough to be a
   * pattern rather than a one-off; below that everything becomes a topic and
   * nothing is.
   */
  minPosts?: number;
  /** Upper bound on how many topics come back. */
  limit?: number;
}

/**
 * Words that carry no topic. Mostly ordinary English, plus the specific ambient
 * vocabulary of LinkedIn — the words that appear in every third post and mean
 * nothing about what the post is about.
 */
const STOP = new Set([
  'a', 'able', 'about', 'above', 'across', 'after', 'again', 'against', 'agree', 'ago', 'all',
  'almost', 'also', 'always', 'am', 'among', 'an', 'and', 'announce', 'announced', 'announcement',
  'another', 'any', 'anyone', 'anything', 'are', 'around', 'as', 'ask', 'at', 'back', 'be',
  'because', 'been', 'before', 'being', 'below', 'best', 'better', 'between', 'big', 'both',
  'build', 'building', 'built', 'business', 'but', 'by', 'call', 'can', 'career', 'come',
  'coming', 'comment', 'community', 'company', 'congrats', 'congratulations', 'could', 'day',
  'days', 'did', 'different', 'do', 'does', 'doing', 'don', 'done', 'down', 'during', 'each',
  'else', 'even', 'ever', 'every', 'everyone', 'everything', 'excited', 'exciting', 'experience',
  'few', 'find', 'first', 'for', 'friends', 'from', 'get', 'getting', 'give', 'go', 'going',
  'good', 'got', 'grateful', 'great', 'group', 'had', 'happy', 'has', 'have', 'having', 'he',
  'help', 'her', 'here', 'hers', 'him', 'his', 'honoured', 'honored', 'how', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'job', 'jobs', 'join', 'joined', 'joining', 'just', 'keep', 'know',
  'last', 'learn', 'learned', 'learning', 'less', 'let', 'life', 'like', 'link', 'linkedin',
  'little', 'll', 'long', 'look', 'looking', 'lot', 'love', 'made', 'make', 'making', 'many',
  'may', 'me', 'means', 'might', 'more', 'most', 'much', 'must', 'my', 'need', 'never', 'new',
  'news', 'next', 'nice', 'no', 'not', 'now', 'of', 'off', 'often', 'on', 'once', 'one', 'only',
  'open', 'or', 'other', 'others', 'our', 'out', 'over', 'own', 'part', 'people', 'per', 'place',
  'please', 'post', 'posts', 'proud', 'put', 'read', 'really', 'right', 're', 's', 'said', 'same',
  'saw', 'say', 'see', 'seen', 'set', 'share', 'shared', 'sharing', 'she', 'should', 'show',
  'since', 'so', 'some', 'someone', 'something', 'soon', 'start', 'started', 'still', 'stuff',
  'such', 'take', 'team', 'tell', 'than', 'thank', 'thanks', 'that', 'the', 'their', 'them',
  'then', 'there', 'these', 'they', 'thing', 'things', 'think', 'this', 'those', 'though',
  'thought', 'thoughts', 'three', 'through', 'time', 'times', 'to', 'today', 'together', 'too',
  'took', 'top', 'true', 'try', 'turn', 'two', 'under', 'until', 'up', 'us', 'use', 'used',
  'using', 've', 'very', 'via', 'want', 'was', 'way', 'we', 'week', 'weeks', 'welcome', 'well',
  'went', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will', 'with',
  'without', 'work', 'worked', 'working', 'world', 'would', 'year', 'years', 'yesterday', 'yet',
  'you', 'your', 'yours',
  // Ordinary verbs and adjectives. Without these the counter cheerfully offers
  // "cut", "matters" and "keeps" as subjects you are interested in.
  'add', 'added', 'adding', 'allow', 'became', 'become', 'believe', 'bring', 'change', 'changed',
  'changing', 'check', 'choose', 'clear', 'cut', 'cuts', 'decide', 'drop', 'dropped', 'easy',
  'end', 'ended', 'expect', 'expected', 'fast', 'feel', 'follow', 'full', 'gave', 'grow', 'hard',
  'happen', 'happened', 'hear', 'heard', 'high', 'hope', 'included', 'including', 'keeps', 'kept',
  'kind', 'lead', 'leave', 'left', 'level', 'live', 'low', 'mean', 'meant', 'matter', 'matters',
  'move', 'moved', 'moving', 'old', 'plan', 'point', 'ran', 'reason', 'result', 'results', 'run',
  'running', 'seem', 'sense', 'simple', 'small', 'sort', 'sound', 'stop', 'sure', 'talk', 'thanks',
  'told', 'turned', 'wait', 'watch', 'whole', 'won', 'write', 'writing', 'wrote',
]);

const HASHTAG = /#([A-Za-z][A-Za-z0-9_]{1,29})/g;

/** `#MachineLearning` and `#machine_learning` both read back as words. */
export function humanizeHashtag(tag: string): string {
  const spaced = tag
    .replace(/_+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
  // All-caps acronyms stay as they are: RAG, LLM, GRPO.
  if (/^[A-Z0-9]+$/.test(spaced)) return spaced;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function slugOf(phrase: string): string {
  return phrase
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter(Boolean)
    .map(stem)
    .join('-');
}

interface Token {
  word: string;
  /**
   * First word of a sentence, where a capital says nothing about the word.
   *
   * Without this, "Applications are open for…" makes *Applications* look like a
   * proper noun and it gets promoted on evidence it does not have.
   */
  sentenceStart: boolean;
}

/** Words as they appear, with punctuation and casing preserved for labelling. */
function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let boundary = true;
  for (const piece of text.replace(HASHTAG, ' ').split(/(\s+|[.!?;:\n]+)/)) {
    if (!piece) continue;
    if (/^[.!?;:\n]+$/.test(piece)) {
      boundary = true;
      continue;
    }
    if (/^\s+$/.test(piece)) continue;
    const word = piece.replace(/[^A-Za-z0-9+#'’-]/g, '').replace(/^[-']+|[-']+$/g, '');
    if (word) {
      out.push({ word, sentenceStart: boundary });
      boundary = false;
    }
  }
  return out;
}

/**
 * A capital that means something: a mid-sentence capital, or an acronym.
 * `RAG`, `ClickHouse` and `Postgres` qualify; a sentence-initial `Applications`
 * does not.
 */
function looksProper(token: Token): boolean {
  if (/^[A-Z0-9+#]{2,}$/.test(token.word)) return true;
  return !token.sentenceStart && /^[A-Z]/.test(token.word);
}

function isCandidateWord(word: string): boolean {
  const lower = word.toLowerCase();
  if (STOP.has(lower)) return false;
  if (/^\d+$/.test(word)) return false;
  // Two letters is only a topic when it's shouted: AI, ML, UX.
  if (word.length < 3) return /^[A-Z0-9+#]{2,}$/.test(word);
  return word.length <= 28;
}

interface Accumulator {
  labels: Map<string, number>;
  posts: Set<string>;
  hashtag: boolean;
  model: boolean;
  /** Seen capitalised somewhere it counts — a name rather than a word. */
  proper: boolean;
}

function bump(
  into: Map<string, Accumulator>,
  slug: string,
  label: string,
  postId: string,
  kind: { hashtag?: boolean; model?: boolean; proper?: boolean } = {},
): void {
  let entry = into.get(slug);
  if (!entry) {
    entry = { labels: new Map(), posts: new Set(), hashtag: false, model: false, proper: false };
    into.set(slug, entry);
  }
  entry.labels.set(label, (entry.labels.get(label) ?? 0) + 1);
  entry.posts.add(postId);
  entry.hashtag ||= kind.hashtag ?? false;
  entry.model ||= kind.model ?? false;
  entry.proper ||= kind.proper ?? false;
}

/** The rendering most people used, ties broken toward the one with capitals. */
function bestLabel(labels: Map<string, number>): string {
  let best = '';
  let bestScore = -1;
  for (const [label, count] of labels) {
    const score = count * 10 + (/[A-Z]/.test(label) ? 1 : 0);
    if (score > bestScore) {
      best = label;
      bestScore = score;
    }
  }
  return best;
}

export interface TopicInput {
  post_id: string;
  text: string;
  /** The organize pass's label for this post, when it has run. */
  bucket_label?: string | null;
}

/**
 * Reads topics out of a set of posts.
 *
 * Three sources, in descending order of trust: the organize pass's own labels,
 * hashtags the author wrote, and phrases that recur across posts.
 */
export function extractTopics(posts: TopicInput[], options: TopicOptions = {}): Topic[] {
  const minPosts = options.minPosts ?? 2;
  const limit = options.limit ?? 60;
  const found = new Map<string, Accumulator>();

  for (const post of posts) {
    if (!post.post_id) continue;

    if (post.bucket_label) {
      const slug = slugOf(post.bucket_label);
      if (slug) bump(found, slug, post.bucket_label, post.post_id, { model: true });
    }

    const text = post.text ?? '';
    for (const match of text.matchAll(HASHTAG)) {
      const label = humanizeHashtag(match[1]!);
      const slug = slugOf(label);
      if (slug && !STOP.has(label.toLowerCase())) {
        bump(found, slug, label, post.post_id, { hashtag: true });
      }
    }

    // Phrases, per post, deduplicated so one post repeating a word 20 times
    // still only votes once for it.
    const seenHere = new Set<string>();
    const tokens = tokenize(text);
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (!isCandidateWord(token.word)) continue;

      const unigram = slugOf(token.word);
      if (unigram && !seenHere.has(unigram)) {
        seenHere.add(unigram);
        bump(found, unigram, token.word, post.post_id, { proper: looksProper(token) });
      }

      const next = tokens[i + 1];
      if (next && isCandidateWord(next.word)) {
        const phrase = `${token.word} ${next.word}`;
        const bigram = slugOf(phrase);
        if (bigram && !seenHere.has(bigram)) {
          seenHere.add(bigram);
          bump(found, bigram, phrase, post.post_id, {
            proper: looksProper(token) || looksProper(next),
          });
        }
      }
    }
  }

  const topics: Topic[] = [];
  for (const [topic_id, entry] of found) {
    const trusted = entry.model || entry.hashtag;
    if (!trusted && entry.posts.size < minPosts) continue;
    // A bare lowercase word is the weakest possible evidence of a topic, so it
    // has to clear a higher bar than a phrase or a name does. "latency" needs
    // three posts; "ClickHouse" and "vector databases" need two.
    const bare = !trusted && !entry.proper && !topic_id.includes('-');
    if (bare && entry.posts.size < minPosts + 1) continue;
    topics.push({
      topic_id,
      label: bestLabel(entry.labels),
      post_ids: [...entry.posts],
      from_hashtag: entry.hashtag,
      from_model: entry.model,
    });
  }

  return rank(absorbUnigrams(topics), limit);
}

/**
 * Drops a single word when a two-word phrase containing it explains most of its
 * posts.
 *
 * "Learning" and "machine learning" both surface from the same sentences, and
 * only one of them is a topic. The threshold is deliberately high: "model" and
 * "language model" should both survive when "model" also shows up on its own
 * elsewhere.
 */
export function absorbUnigrams(topics: Topic[], threshold = 0.8): Topic[] {
  const multi = topics.filter((t) => t.topic_id.includes('-'));
  const drop = new Set<string>();

  for (const single of topics) {
    if (single.topic_id.includes('-')) continue;
    for (const phrase of multi) {
      if (!phrase.topic_id.split('-').includes(single.topic_id)) continue;
      const covered = single.post_ids.filter((id) => phrase.post_ids.includes(id)).length;
      if (covered / single.post_ids.length >= threshold) {
        drop.add(single.topic_id);
        break;
      }
    }
  }
  return topics.filter((t) => !drop.has(t.topic_id));
}

function rank(topics: Topic[], limit: number): Topic[] {
  return topics
    .sort((a, b) => {
      // A name somebody chose beats a phrase a counter noticed.
      const trust = Number(b.from_model) * 2 + Number(b.from_hashtag)
        - (Number(a.from_model) * 2 + Number(a.from_hashtag));
      if (trust !== 0) return trust;
      if (b.post_ids.length !== a.post_ids.length) return b.post_ids.length - a.post_ids.length;
      return a.label.localeCompare(b.label);
    })
    .slice(0, limit);
}

/* --------------------------------------------------------------- shaping */

const WEEK_MS = 7 * 86_400_000;

export interface TopicRow {
  post_id: string;
  text: string;
  author_name: string;
  first_seen_at: number;
  source: string | null;
  bucket_label: string | null;
}

/**
 * Turns extracted topics into what the page renders.
 *
 * Separated from the query so the shaping — which topics survive, what counts as
 * new, which authors represent a topic — is testable without a database, the
 * same way `buildClusters` is.
 */
export function summariseTopics(
  rows: TopicRow[],
  topics: Topic[],
  now: number,
): TopicsOverview {
  const byId = new Map(rows.map((r) => [r.post_id, r] as const));
  const covered = new Set<string>();
  // Two topics drawn from one post showed the same sentence twice, side by side,
  // which reads as a rendering bug even though both are correct. Later topics
  // reach further down their own list for a line nobody has used yet.
  const usedPreviews = new Set<string>();

  const summaries: TopicSummary[] = [];
  for (const topic of topics) {
    const posts = topic.post_ids
      .map((id) => byId.get(id))
      .filter((r): r is TopicRow => r !== undefined)
      .sort((a, b) => b.first_seen_at - a.first_seen_at);
    if (posts.length === 0) continue;
    for (const post of posts) covered.add(post.post_id);

    // A handful of distinct names, most recent first — enough to recognise the
    // topic by the company it keeps.
    const authors: string[] = [];
    for (const post of posts) {
      const name = post.author_name.trim();
      if (name && !authors.includes(name)) authors.push(name);
      if (authors.length === 3) break;
    }

    const newest = posts[0]!;
    let preview = '';
    for (const post of posts) {
      const line = truncate((post.text.split('\n').find((l) => l.trim()) ?? '').trim(), 120);
      if (!line) continue;
      preview ||= line; // a fallback, in case every line is taken
      if (!usedPreviews.has(line)) {
        preview = line;
        break;
      }
    }
    if (preview) usedPreviews.add(preview);

    summaries.push({
      topic_id: topic.topic_id,
      post_ids: topic.post_ids,
      label: topic.label,
      post_count: posts.length,
      new_count: posts.filter((p) => now - p.first_seen_at <= WEEK_MS).length,
      saved_count: posts.filter((p) => p.source === 'saved').length,
      last_seen_at: newest.first_seen_at,
      from_model: topic.from_model,
      from_hashtag: topic.from_hashtag,
      authors,
      preview,
    });
  }

  return {
    topics: summaries,
    total_posts: rows.length,
    total_saved: rows.filter((r) => r.source === 'saved').length,
    new_posts: rows.filter((r) => now - r.first_seen_at <= WEEK_MS).length,
    first_capture_at: rows.length ? Math.min(...rows.map((r) => r.first_seen_at)) : null,
    untopiced: rows.filter((r) => !covered.has(r.post_id)).length,
    covered: covered.size,
  };
}

