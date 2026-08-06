import { describe, expect, it } from 'vitest';
import { SELECTORS, pickAll, selectorHealth } from '@/content/selectors';
import { extractUrn, parsePost, readableText } from '@/content/parse';
import { renderFeed, renderPost, renderSampleFeed } from './fixtures/linkedin.mjs';

const OPTS = { now: 1_700_000_000_000, keepHtml: false };

function parseFeed(html: string) {
  document.body.innerHTML = html;
  return pickAll(document, SELECTORS.post)
    .map((el) => parsePost(el, OPTS))
    .filter((p) => p !== null);
}

describe('parsePost', () => {
  it('extracts every field from a realistic feed card', () => {
    const posts = parseFeed(renderSampleFeed());
    expect(posts).toHaveLength(5);

    const alice = posts[0]!;
    expect(alice.post_id).toBe('urn:li:activity:7000000000000000001');
    expect(alice.author_name).toBe('Alice Example');
    expect(alice.author_headline).toBe('Staff Engineer at Contoso');
    expect(alice.author_url).toBe('https://www.linkedin.com/in/alice-example/');
    expect(alice.post_url).toBe(
      'https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000001/',
    );
    expect(alice.text).toContain('40TB from Postgres to ClickHouse');
    expect(alice.links).toEqual(['https://example.com/clickhouse-migration']);
    expect(alice.posted_at_text).toBe('3h');
    expect(alice.is_repost).toBe(false);
  });

  it('reads exact counts from aria-label rather than the abbreviated text', () => {
    const [alice] = parseFeed(renderSampleFeed());
    // The card renders "1.2K"; the label carries the real number.
    expect(alice!.reactions).toBe(1234);
    expect(alice!.comments_count).toBe(88);
  });

  it('does not double text that LinkedIn renders twice for screen readers', () => {
    const html = renderPost({ urn: 'urn:li:activity:1', author: 'Solo', text: 'once only' });
    const [post] = parseFeed(html);
    expect(post!.text).toBe('once only');
    expect(post!.author_name).toBe('Solo');
  });

  it('preserves line structure, because formatting is part of what gets scored', () => {
    const [carol] = parseFeed(renderPost({ urn: 'urn:li:activity:3', author: 'C', text: 'a\n\nb\n\nc' }));
    expect(carol!.text).toBe('a\n\nb\n\nc');
  });

  it('attributes a repost to the resharer while keeping the original author', () => {
    const posts = parseFeed(renderSampleFeed());
    const repost = posts.find((p) => p.is_repost)!;
    expect(repost.reposted_by).toBe('Bob Reposter');
    expect(repost.author_name).toBe('Bob Reposter');
  });

  it('falls back to a content hash when the markup has no URN', () => {
    const posts = parseFeed(renderSampleFeed());
    const erin = posts.find((p) => p.author_name === 'Erin NoUrn')!;
    expect(erin.post_id.startsWith('hash:')).toBe(true);
    expect(erin.post_url).toBe('');
  });

  it('gives identical content the same content_hash under different URNs', () => {
    const text = 'the same words, reposted under a new id';
    const [a] = parseFeed(renderPost({ urn: 'urn:li:activity:10', author: 'X', text }));
    const [b] = parseFeed(renderPost({ urn: 'urn:li:activity:11', author: 'X', text }));
    expect(a!.post_id).not.toBe(b!.post_id);
    expect(a!.content_hash).toBe(b!.content_hash);
  });

  it('ignores the "…see more" marker when hashing, so truncation is not a new post', () => {
    const full = 'a long post body that LinkedIn truncates in the feed';
    const [a] = parseFeed(renderPost({ urn: 'urn:li:activity:12', author: 'X', text: full }));
    const [b] = parseFeed(
      renderPost({ urn: 'urn:li:activity:13', author: 'X', text: `${full}… see more` }),
    );
    expect(a!.content_hash).toBe(b!.content_hash);
  });

  it('skips cards that are neither text nor media', () => {
    document.body.innerHTML = `
      <div class="feed-shared-update-v2" data-urn="urn:li:activity:99">
        <div class="update-components-actor"></div>
      </div>`;
    const el = document.querySelector('.feed-shared-update-v2')!;
    expect(parsePost(el, OPTS)).toBeNull();
  });

  it('captures a media-only post even with no text', () => {
    const [post] = parseFeed(
      renderPost({ urn: 'urn:li:activity:14', author: 'Photo Poster', text: '', media: true }),
    );
    expect(post!.media_present).toBe(true);
    expect(post!.text).toBe('');
  });

  it('never throws on markup it does not recognise', () => {
    document.body.innerHTML = '<div class="feed-shared-update-v2"><span>???</span></div>';
    const el = document.querySelector('.feed-shared-update-v2')!;
    expect(() => parsePost(el, OPTS)).not.toThrow();
  });
});

describe('extractUrn', () => {
  it('reads the urn from any of the attributes LinkedIn has used', () => {
    for (const attr of ['data-urn', 'data-id', 'data-activity-urn']) {
      document.body.innerHTML = `<div ${attr}="urn:li:activity:555"></div>`;
      expect(extractUrn(document.body.firstElementChild!)).toBe('urn:li:activity:555');
    }
  });

  it('falls back to the permalink in the post menu', () => {
    document.body.innerHTML = `<div><a href="https://www.linkedin.com/feed/update/urn:li:activity:777/"></a></div>`;
    expect(extractUrn(document.body.firstElementChild!)).toBe('urn:li:activity:777');
  });

  it('returns null rather than guessing', () => {
    document.body.innerHTML = '<div data-id="not-a-urn"></div>';
    expect(extractUrn(document.body.firstElementChild!)).toBeNull();
  });
});

describe('readableText', () => {
  it('returns empty string for a missing element instead of throwing', () => {
    expect(readableText(null)).toBe('');
  });
});

describe('selectorHealth', () => {
  const byField = (reports: ReturnType<typeof selectorHealth>) =>
    new Map(reports.map((r) => [r.field, r] as const));

  it('names the exact candidate that matched, and how many it found', () => {
    document.body.innerHTML = renderSampleFeed();
    const health = byField(selectorHealth(document));

    expect(health.get('post')?.matched).toBeTruthy();
    expect(health.get('post')?.count).toBe(5);
    expect(health.get('authorName')?.matched).toBeTruthy();
    expect(health.get('text')?.matched).toBeTruthy();
    expect(health.get('feedRoot')?.matched).toBeTruthy();
  });

  it('reports a miss with the number of candidates tried', () => {
    // What a user sees when LinkedIn reshuffles its markup: not a boolean, but
    // something specific enough to act on.
    document.body.innerHTML = '<div>nothing familiar here</div>';
    const post = byField(selectorHealth(document)).get('post')!;
    expect(post.matched).toBeNull();
    expect(post.count).toBe(0);
    expect(post.tried).toBeGreaterThan(1);
  });

  it('covers every selector family, so nothing drifts unnoticed', () => {
    const fields = selectorHealth(document).map((r) => r.field);
    expect(fields).toEqual(Object.keys(SELECTORS));
  });
});

describe('feed scanning', () => {
  it('finds every card in a rendered feed exactly once', () => {
    document.body.innerHTML = renderFeed([
      { urn: 'urn:li:activity:1', author: 'A', text: 'one' },
      { urn: 'urn:li:activity:2', author: 'B', text: 'two' },
    ]);
    // Several selectors in the list match the same node; pickAll must dedupe.
    expect(pickAll(document, SELECTORS.post)).toHaveLength(2);
  });
});
