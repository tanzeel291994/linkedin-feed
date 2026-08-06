import { describe, expect, it } from 'vitest';
import type { AnalyzedPost, Post, PostAnalysis } from '@/common/types';
import { buildClusters } from '@/db/dao';
import { canonicalizeClusters, slugify, splitSpuriousClusters } from '@/llm/organize';

function post(overrides: Partial<AnalyzedPost> & { post_id: string }): AnalyzedPost {
  return {
    content_hash: `h-${overrides.post_id}`,
    source: 'feed',
    author_name: 'Someone',
    author_headline: '',
    author_url: '',
    post_url: '',
    text: 'body',
    links: [],
    media_present: false,
    reactions: null,
    comments_count: null,
    reposts: null,
    posted_at_text: '',
    is_repost: false,
    reposted_by: '',
    captured_at: 0,
    first_seen_at: 0,
    raw_html_snippet: '',
    analysis: null,
    bucket_label: null,
    ...overrides,
  };
}

function analysis(post_id: string, cluster: string, usefulness = 5): PostAnalysis {
  return {
    post_id,
    bucket_id: 'general',
    dup_cluster_id: cluster,
    usefulness,
    authenticity: 5,
    uniqueness: 5,
    claim_flags: [],
    rationale: '',
    analyzed_at: 0,
    model: 'test',
  };
}

describe('slugify', () => {
  it('produces a stable slug for the same story described two ways', () => {
    expect(slugify('Acme Series B!', 'x')).toBe('acme-series-b');
    expect(slugify('  acme---series--b  ', 'x')).toBe('acme-series-b');
  });

  it('falls back when the model returns something unusable', () => {
    expect(slugify('', 'fallback')).toBe('fallback');
    expect(slugify('!!!', 'fallback')).toBe('fallback');
  });
});

describe('buildClusters', () => {
  it('collapses posts sharing a cluster id into one story', () => {
    const posts = [
      post({ post_id: 'a', analysis: analysis('a', 'story:x', 9) }),
      post({ post_id: 'b', analysis: analysis('b', 'story:x', 4) }),
      post({ post_id: 'c', analysis: analysis('c', 'story:y', 6) }),
    ];
    const clusters = buildClusters(posts);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.representative.post_id).toBe('a');
    expect(clusters[0]!.duplicates.map((d) => d.post_id)).toEqual(['b']);
  });

  it('promotes the most useful member to represent the story', () => {
    const posts = [
      post({ post_id: 'weak', analysis: analysis('weak', 'story:x', 3) }),
      post({ post_id: 'strong', analysis: analysis('strong', 'story:x', 9) }),
    ];
    expect(buildClusters(posts)[0]!.representative.post_id).toBe('strong');
  });

  it('prefers the original over the repost when scores tie', () => {
    const posts = [
      post({ post_id: 'echo', is_repost: true, analysis: analysis('echo', 'story:x', 7) }),
      post({ post_id: 'original', analysis: analysis('original', 'story:x', 7) }),
    ];
    expect(buildClusters(posts)[0]!.representative.post_id).toBe('original');
  });

  it('still deduplicates identical posts before any LLM has run', () => {
    // This is what makes the digest useful with no API key configured.
    const posts = [
      post({ post_id: 'a', content_hash: 'same' }),
      post({ post_id: 'b', content_hash: 'same' }),
      post({ post_id: 'c', content_hash: 'other' }),
    ];
    const clusters = buildClusters(posts);
    expect(clusters).toHaveLength(2);
    expect(clusters.find((c) => c.duplicates.length === 1)).toBeTruthy();
  });

  it('orders stories by score, then by how loudly they were repeated', () => {
    const posts = [
      post({ post_id: 'quiet', analysis: analysis('quiet', 'story:q', 6) }),
      post({ post_id: 'loud1', analysis: analysis('loud1', 'story:l', 9) }),
      post({ post_id: 'loud2', analysis: analysis('loud2', 'story:l', 9) }),
    ];
    expect(buildClusters(posts)[0]!.dup_cluster_id).toBe('story:l');
  });
});

describe('canonicalizeClusters', () => {
  const posts: Post[] = [
    post({ post_id: 'a', content_hash: 'same-words' }),
    post({ post_id: 'b', content_hash: 'same-words' }),
    post({ post_id: 'c', content_hash: 'different' }),
  ];

  it('merges identical content the model split across batches', () => {
    const analyses = [
      analysis('a', 'story:migration-writeup'),
      analysis('b', 'story:clickhouse-post'),
      analysis('c', 'story:unrelated'),
    ];
    canonicalizeClusters(analyses, posts, new Map());
    expect(analyses[0]!.dup_cluster_id).toBe(analyses[1]!.dup_cluster_id);
    expect(analyses[2]!.dup_cluster_id).toBe('story:unrelated');
  });

  it('is order-independent — the same input in any order picks the same id', () => {
    const forward = [analysis('a', 'story:zzz'), analysis('b', 'story:aaa')];
    const reverse = [analysis('b', 'story:aaa'), analysis('a', 'story:zzz')];
    canonicalizeClusters(forward, posts, new Map());
    canonicalizeClusters(reverse, posts, new Map());
    expect(forward[0]!.dup_cluster_id).toBe(reverse[0]!.dup_cluster_id);
  });

  it("joins yesterday's cluster instead of forking a new one", () => {
    const analyses = [analysis('a', 'story:fresh-name')];
    canonicalizeClusters(analyses, posts, new Map([['same-words', 'story:established']]));
    expect(analyses[0]!.dup_cluster_id).toBe('story:established');
  });

  it('leaves distinct stories alone', () => {
    const analyses = [analysis('a', 'story:one'), analysis('c', 'story:two')];
    canonicalizeClusters(analyses, posts, new Map());
    expect(analyses[0]!.dup_cluster_id).toBe('story:one');
    expect(analyses[1]!.dup_cluster_id).toBe('story:two');
  });
});

describe('splitSpuriousClusters', () => {
  const migration = post({
    post_id: 'alice',
    content_hash: 'h-alice',
    text: 'We migrated 40TB from Postgres to ClickHouse over six weeks. Materialised views need an explicit ORDER BY and backfill throughput plateaued at 180MB/s.',
  });
  const echo = post({
    post_id: 'bob',
    content_hash: 'h-bob',
    text: 'Great writeup from Alice on the ClickHouse migration. Worth a read.',
  });
  const unrelated = post({
    post_id: 'carol',
    content_hash: 'h-carol',
    text: 'Agree? 99% of engineers will ignore this. Comment GROWTH and I will send you my free guide.',
  });

  it('keeps a genuine echo in the same story as the original', () => {
    const analyses = [analysis('alice', 'story:x'), analysis('bob', 'story:x')];
    expect(splitSpuriousClusters(analyses, [migration, echo])).toBe(0);
    expect(analyses[0]!.dup_cluster_id).toBe(analyses[1]!.dup_cluster_id);
  });

  it('splits out a post that shares no vocabulary with the story', () => {
    // The observed local-model failure: one slug parroted onto everything.
    const analyses = [
      analysis('alice', 'story:acme-series-b'),
      analysis('bob', 'story:acme-series-b'),
      analysis('carol', 'story:acme-series-b'),
    ];
    expect(splitSpuriousClusters(analyses, [migration, echo, unrelated])).toBe(1);
    expect(analyses[0]!.dup_cluster_id).toBe(analyses[1]!.dup_cluster_id);
    expect(analyses[2]!.dup_cluster_id).not.toBe(analyses[0]!.dup_cluster_id);
  });

  it('rescues a digest the model collapsed entirely into one story', () => {
    const subjects = [
      'Kubernetes autoscaling behaved badly under bursty ingress traffic last quarter',
      'Sourdough hydration percentages change dramatically with ambient kitchen humidity',
      'Quarterly bond yields inverted again, spooking mortgage lenders nationwide',
      'Our marathon training block emphasised threshold intervals over long slow distance',
      'Rust borrow checker diagnostics improved enormously in the latest toolchain release',
      'Vineyard frost damage in Burgundy pushed grape prices up sharply this season',
      'Typescript decorators finally stabilised, unblocking several dependency injection libraries',
      'Antarctic krill populations shifted southward according to new acoustic survey data',
    ];
    const posts = subjects.map((text, i) =>
      post({ post_id: `p${i}`, content_hash: `h${i}`, text }),
    );
    const analyses = posts.map((p) => analysis(p.post_id, 'story:everything'));

    // Seven of the eight share nothing with the anchor and must be freed.
    expect(splitSpuriousClusters(analyses, posts)).toBe(7);
    expect(new Set(analyses.map((a) => a.dup_cluster_id)).size).toBe(8);
  });

  it('cannot split posts that are lexically alike but about different things', () => {
    // An honest limit: the guard reads vocabulary, not meaning. It exists to
    // stop a catastrophic collapse, not to second-guess a capable model.
    const a = post({ post_id: 'a', content_hash: 'h1', text: 'Our Q3 revenue grew twelve percent year over year' });
    const b = post({ post_id: 'b', content_hash: 'h2', text: 'Our Q3 revenue fell twelve percent year over year' });
    const analyses = [analysis('a', 'story:x'), analysis('b', 'story:x')];
    expect(splitSpuriousClusters(analyses, [a, b])).toBe(0);
  });

  it('never splits byte-identical content, however short', () => {
    const a = post({ post_id: 'a', content_hash: 'same', text: 'ok' });
    const b = post({ post_id: 'b', content_hash: 'same', text: 'ok' });
    const analyses = [analysis('a', 'story:x'), analysis('b', 'story:x')];
    expect(splitSpuriousClusters(analyses, [a, b])).toBe(0);
  });

  it('leaves singleton clusters alone', () => {
    const analyses = [analysis('alice', 'story:x'), analysis('carol', 'story:y')];
    expect(splitSpuriousClusters(analyses, [migration, unrelated])).toBe(0);
  });
});
