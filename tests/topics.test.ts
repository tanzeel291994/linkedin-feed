import { describe, expect, it } from 'vitest';
import {
  absorbUnigrams,
  extractTopics,
  humanizeHashtag,
  summariseTopics,
  type TopicInput,
} from '@/common/topics';

let seq = 0;
const p = (text: string, bucket_label: string | null = null): TopicInput => ({
  post_id: `p${++seq}`,
  text,
  bucket_label,
});

const labels = (topics: { label: string }[]) => topics.map((t) => t.label);

describe('humanizeHashtag', () => {
  it('splits camel case into words', () => {
    expect(humanizeHashtag('MachineLearning')).toBe('Machine Learning');
    expect(humanizeHashtag('machine_learning')).toBe('Machine learning');
  });

  it('leaves acronyms alone — RAG is not R A G', () => {
    expect(humanizeHashtag('RAG')).toBe('RAG');
    expect(humanizeHashtag('LLM')).toBe('LLM');
  });

  it('handles an acronym followed by a word', () => {
    expect(humanizeHashtag('LLMOps')).toBe('LLM Ops');
    expect(humanizeHashtag('AIAgents')).toBe('AI Agents');
  });
});

describe('extractTopics', () => {
  it('takes hashtags as topics, because the author named them', () => {
    const topics = extractTopics([p('Notes on chunking #RAG #LLM')]);
    expect(labels(topics)).toContain('RAG');
    expect(labels(topics)).toContain('LLM');
  });

  it('trusts a single hashtag but needs a phrase to recur', () => {
    // One hashtag is a deliberate act of labelling. One occurrence of a phrase
    // is a coincidence.
    const single = extractTopics([p('A post about #Fellowships and vector databases')]);
    expect(labels(single)).toContain('Fellowships');
    expect(labels(single)).not.toContain('vector databases');
  });

  it('finds a phrase that recurs across different posts', () => {
    const topics = extractTopics([
      p('Notes on vector databases and recall'),
      p('More on vector databases at scale'),
    ]);
    expect(labels(topics)).toContain('vector databases');
  });

  it('does not let one post vote twice for the same phrase', () => {
    const topics = extractTopics([
      p('vector databases, vector databases, vector databases everywhere'),
    ]);
    expect(labels(topics)).not.toContain('vector databases');
  });

  it('groups the same topic across casing and plurals', () => {
    const topics = extractTopics([
      p('Thoughts on Vector Databases'),
      p('thoughts on vector database design'),
    ]);
    const vector = topics.find((t) => t.topic_id.startsWith('vector'));
    expect(vector).toBeDefined();
    expect(vector!.post_ids).toHaveLength(2);
  });

  it('keeps the capitalised rendering when both appear', () => {
    const topics = extractTopics([
      p('Vector Databases are hard'),
      p('Vector Databases at scale'),
      p('vector databases again'),
    ]);
    expect(labels(topics)).toContain('Vector Databases');
  });

  it('ignores LinkedIn filler', () => {
    const topics = extractTopics([
      p('Excited to share that I am joining a great team. Grateful!'),
      p('Excited to share this news with my team. So grateful.'),
    ]);
    for (const noise of ['Excited', 'excited to', 'team', 'grateful', 'share']) {
      expect(labels(topics)).not.toContain(noise);
    }
  });

  it('prefers the model label over anything lexical', () => {
    const topics = extractTopics([
      p('vector databases and recall', 'Retrieval systems'),
      p('vector databases at scale', 'Retrieval systems'),
    ]);
    expect(topics[0]!.label).toBe('Retrieval systems');
    expect(topics[0]!.from_model).toBe(true);
  });

  it('keeps a shouted two-letter topic', () => {
    // No bigram forms here: "is" is a stopword and "AI" ends the sentence, so
    // this tests the length rule rather than the absorption rule.
    const topics = extractTopics([p('Everything now is AI'), p('The whole industry is AI')]);
    expect(labels(topics)).toContain('AI');
  });

  it('does not make a topic of an ordinary short word', () => {
    const topics = extractTopics([p('It went by so fast'), p('It went by so fast again')]);
    expect(labels(topics)).not.toContain('by');
    expect(labels(topics)).not.toContain('so');
  });

  it('folds a shouted word into the phrase that contains it', () => {
    // "AI" and "AI stack" come from the same two posts, so only the phrase is a
    // topic. This is absorption doing its job, not the length rule failing.
    const topics = extractTopics([
      p('The AI stack keeps changing'),
      p('The AI stack is settling'),
    ]);
    expect(labels(topics)).toContain('AI stack');
    expect(labels(topics)).not.toContain('AI');
  });

  it('returns nothing for an empty archive rather than throwing', () => {
    expect(extractTopics([])).toEqual([]);
    expect(extractTopics([p('')])).toEqual([]);
  });

  it('never emits a topic with no posts behind it', () => {
    for (const topic of extractTopics([p('#RAG chunking'), p('more #RAG work')])) {
      expect(topic.post_ids.length).toBeGreaterThan(0);
    }
  });

  it('respects the limit', () => {
    const posts = Array.from({ length: 40 }, (_, i) =>
      p(`Subject number ${i} about #Topic${i} and #Topic${i}b`),
    );
    expect(extractTopics(posts, { limit: 5 })).toHaveLength(5);
  });
});

describe('absorbUnigrams', () => {
  const topic = (id: string, label: string, posts: string[]) => ({
    topic_id: id,
    label,
    post_ids: posts,
    from_hashtag: false,
    from_model: false,
  });

  it('drops the bare word when the phrase explains it', () => {
    const kept = absorbUnigrams([
      topic('learn', 'learning', ['a', 'b']),
      topic('machine-learn', 'machine learning', ['a', 'b']),
    ]);
    expect(kept.map((t) => t.topic_id)).toEqual(['machine-learn']);
  });

  it('keeps the bare word when it lives its own life elsewhere', () => {
    const kept = absorbUnigrams([
      topic('model', 'model', ['a', 'b', 'c', 'd']),
      topic('languag-model', 'language model', ['a']),
    ]);
    expect(kept.map((t) => t.topic_id).sort()).toEqual(['languag-model', 'model']);
  });

  it('leaves an unrelated phrase alone', () => {
    const kept = absorbUnigrams([
      topic('rag', 'RAG', ['a', 'b']),
      topic('vector-databas', 'vector databases', ['a', 'b']),
    ]);
    expect(kept).toHaveLength(2);
  });
});

describe('what stops a word becoming a topic', () => {
  it('does not promote a word just because it starts a sentence', () => {
    // "Applications are open…" made *Applications* look like a proper noun and
    // it got promoted on evidence it did not have.
    const topics = extractTopics([
      p('Applications are open now'),
      p('Applications close in March'),
    ]);
    expect(labels(topics)).not.toContain('Applications');
  });

  it('does promote a capital that appears mid-sentence', () => {
    const topics = extractTopics([
      p('We moved to ClickHouse last quarter'),
      p('Our ClickHouse cluster is stable'),
    ]);
    expect(labels(topics)).toContain('ClickHouse');
  });

  it('always trusts an acronym, wherever it sits', () => {
    const topics = extractTopics([p('RAG is the topic'), p('More about RAG')]);
    expect(labels(topics)).toContain('RAG');
  });

  it('makes a bare lowercase word clear a higher bar than a phrase', () => {
    const twice = [p('notes on latency budgets'), p('more on latency here')];
    expect(labels(extractTopics(twice))).not.toContain('latency');

    const thrice = [...twice, p('latency again, third time')];
    expect(labels(extractTopics(thrice))).toContain('latency');
  });

  it('lets a two-word phrase through on two posts', () => {
    const topics = extractTopics([
      p('building an evals harness properly'),
      p('more evals harness notes'),
    ]);
    expect(labels(topics)).toContain('evals harness');
  });

  it('keeps ordinary verbs out', () => {
    const topics = extractTopics([
      p('We cut costs and it matters a lot'),
      p('They cut scope because it matters'),
      p('Everyone cut something, it matters'),
    ]);
    for (const verb of ['cut', 'matters', 'matter']) {
      expect(labels(topics)).not.toContain(verb);
    }
  });
});

describe('summariseTopics', () => {
  const row = (id: string, text: string, author: string, days = 1, source = 'feed') => ({
    post_id: id,
    text,
    author_name: author,
    first_seen_at: Date.now() - days * 86_400_000,
    source,
    bucket_label: null,
  });

  it('does not show the same sentence under two topics', () => {
    // One post mentioning both Postgres and ClickHouse put the identical line on
    // two cards side by side, which reads as a bug even though both are right.
    const rows = [
      row('1', 'We moved 40TB from Postgres to ClickHouse over six weeks.', 'Sam'),
      row('2', 'Postgres nullable columns cost more than we expected.', 'Sam'),
      row('3', 'ClickHouse materialised views need an explicit ORDER BY.', 'Sam'),
    ];
    const overview = summariseTopics(rows, extractTopics(rows), Date.now());
    const previews = overview.topics.map((t) => t.preview).filter(Boolean);
    expect(new Set(previews).size).toBe(previews.length);
  });

  it('counts what you saved and what arrived this week', () => {
    const rows = [
      row('1', '#RAG chunking notes', 'A', 1, 'saved'),
      row('2', 'more #RAG work', 'B', 40, 'feed'),
    ];
    const overview = summariseTopics(rows, extractTopics(rows), Date.now());
    const rag = overview.topics.find((t) => t.label === 'RAG')!;
    expect(rag.post_count).toBe(2);
    expect(rag.saved_count).toBe(1);
    expect(rag.new_count).toBe(1);
    expect(overview.total_saved).toBe(1);
  });

  it('reports posts that landed in no topic at all', () => {
    const rows = [
      row('1', '#RAG one', 'A'),
      row('2', '#RAG two', 'B'),
      row('3', 'a completely unrelated sentence with nothing recurring', 'C'),
    ];
    const overview = summariseTopics(rows, extractTopics(rows), Date.now());
    expect(overview.untopiced).toBe(1);
    expect(overview.total_posts).toBe(3);
  });

  it('names at most three authors per topic, without repeats', () => {
    const rows = ['A', 'A', 'B', 'C', 'D'].map((a, i) => row(String(i), `#RAG post ${i}`, a));
    const overview = summariseTopics(rows, extractTopics(rows), Date.now());
    const rag = overview.topics.find((t) => t.label === 'RAG')!;
    expect(rag.authors).toHaveLength(3);
    expect(new Set(rag.authors).size).toBe(3);
  });
});

describe('why the numbers differ from the digest', () => {
  const row = (id: string, text: string) => ({
    post_id: id,
    text,
    author_name: 'A',
    first_seen_at: Date.now(),
    source: 'feed',
    bucket_label: null,
  });

  it('counts a post once per topic it belongs to, and says so via `covered`', () => {
    // A post about fine-tuning an LLM with GRPO is genuinely in all three
    // topics. Summing the cards therefore exceeds the archive total, which is
    // correct but looks like a bug — `covered` is the number that matches.
    const rows = [
      row('1', 'I built a reasoning LLM using GRPO fine-tuning'),
      row('2', 'Teaching people GRPO fine-tuning for LLM work'),
      row('3', 'something else entirely with no recurring phrase at all'),
    ];
    const overview = summariseTopics(rows, extractTopics(rows), Date.now());
    const sum = overview.topics.reduce((n, t) => n + t.post_count, 0);

    expect(overview.total_posts).toBe(3);
    expect(overview.covered).toBe(2);
    expect(overview.untopiced).toBe(1);
    expect(sum).toBeGreaterThan(overview.covered);
    expect(overview.covered + overview.untopiced).toBe(overview.total_posts);
  });

  it('never reports more covered posts than exist', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(String(i), `#RAG and #LLM note ${i}`));
    const overview = summariseTopics(rows, extractTopics(rows), Date.now());
    expect(overview.covered).toBeLessThanOrEqual(overview.total_posts);
    expect(overview.covered + overview.untopiced).toBe(overview.total_posts);
  });
});
