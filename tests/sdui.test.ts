import { describe, expect, it } from 'vitest';
import { SELECTORS, pickAll, selectorHealth } from '@/content/selectors';
import { parsePost } from '@/content/parse';
import { renderSduiFeed, renderSduiPost, SDUI_POSTS } from './fixtures/linkedin-sdui.mjs';

const OPTS = { now: 1_700_000_000_000, keepHtml: false };

function parseFeed(html: string) {
  document.body.innerHTML = html;
  return pickAll(document, SELECTORS.post)
    .map((el) => parsePost(el, OPTS))
    .filter((p) => p !== null);
}

describe("LinkedIn's server-driven feed", () => {
  it('finds every post card via ARIA roles, not class names', () => {
    document.body.innerHTML = renderSduiFeed();
    expect(pickAll(document, SELECTORS.post)).toHaveLength(SDUI_POSTS.length);

    const matched = new Map(selectorHealth(document).map((r) => [r.field, r] as const));
    // The winning selector must be role-based. If a hashed class ever wins
    // here, the fixture has stopped randomising and the test has gone soft.
    expect(matched.get('post')?.matched).toContain('role="listitem"');
    expect(matched.get('feedRoot')?.matched).toContain('role="list"');
  });

  it('is not matching on class names — they are randomised every render', () => {
    // Two renders of the same content produce different classes, so anything
    // that survives both is genuinely structural.
    const first = parseFeed(renderSduiFeed());
    const second = parseFeed(renderSduiFeed());
    expect(first).toHaveLength(SDUI_POSTS.length);
    expect(second).toHaveLength(SDUI_POSTS.length);
    expect(first.map((p) => p.content_hash)).toEqual(second.map((p) => p.content_hash));
  });

  it('reads the author from the profile link', () => {
    const posts = parseFeed(renderSduiFeed());
    expect(posts[0]!.author_name).toBe('Alice Example');
    expect(posts[0]!.author_url).toBe('https://www.linkedin.com/in/alice-example/');
  });

  it('reads the post body as the largest control-free block', () => {
    const posts = parseFeed(renderSduiFeed());
    expect(posts[0]!.text).toContain('40TB from Postgres to ClickHouse');
    expect(posts[0]!.text).toContain('Materialised views need an explicit ORDER BY');
    // Line structure survives, because formatting is part of what gets scored.
    expect(posts[0]!.text.split('\n').length).toBeGreaterThan(3);
  });

  it('does not mistake the author headline for the post body', () => {
    const posts = parseFeed(renderSduiFeed());
    for (const post of posts) {
      expect(post.text).not.toContain('Staff Engineer at Contoso');
      expect(post.text).not.toContain('Founder | Speaker');
    }
  });

  it('does not swallow the action-bar labels into the body', () => {
    const posts = parseFeed(renderSduiFeed());
    for (const post of posts) {
      expect(post.text).not.toMatch(/\bRepost\b/);
      expect(post.text).not.toMatch(/\bLike\b/);
    }
  });

  it('reads exact counts from the accessibility labels', () => {
    const posts = parseFeed(renderSduiFeed());
    expect(posts[0]!.reactions).toBe(1234);
    expect(posts[0]!.comments_count).toBe(88);
  });

  it('derives the permalink from the copy-link anchor', () => {
    const posts = parseFeed(renderSduiFeed());
    expect(posts[0]!.post_id).toBe('urn:li:activity:7300000000000000001');
    expect(posts[0]!.post_url).toBe(
      'https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000001/',
    );
  });

  it('falls back to a content hash when there is no permalink', () => {
    const erin = parseFeed(renderSduiFeed()).find((p) => p.author_name === 'Erin NoUrn')!;
    expect(erin.post_id.startsWith('hash:')).toBe(true);
  });

  it('reads the relative age without a class to hang it on', () => {
    const posts = parseFeed(renderSduiFeed());
    expect(posts[0]!.posted_at_text).toBe('3h');
  });

  it('attributes a repost to the resharer', () => {
    const repost = parseFeed(renderSduiFeed()).find((p) => p.is_repost)!;
    expect(repost.reposted_by).toBe('Bob Reposter');
  });

  it('captures a media-only post with no body text', () => {
    const frank = parseFeed(renderSduiFeed()).find((p) => p.author_name === 'Frank Photo')!;
    expect(frank.media_present).toBe(true);
  });

  it('does not treat an avatar as post media', () => {
    // Carol has no media; only the author line could supply an image.
    const carol = parseFeed(renderSduiFeed()).find((p) => p.author_name === 'Carol Commentator')!;
    expect(carol.media_present).toBe(false);
  });

  it('skips a listitem that is not a post at all', () => {
    document.body.innerHTML = `
      <main><div role="list">
        <div role="listitem"><div>Promoted</div></div>
      </div></main>`;
    const card = document.querySelector('[role="listitem"]')!;
    expect(parsePost(card, OPTS)).toBeNull();
  });

  it('gives the same content the same hash under different permalinks', () => {
    const text = 'identical wording, reposted under a fresh activity id entirely';
    const a = parseFeed(
      renderSduiFeed([{ urn: 'urn:li:activity:1', author: 'X', text, profile: 'x' }]),
    );
    const b = parseFeed(
      renderSduiFeed([{ urn: 'urn:li:activity:2', author: 'X', text, profile: 'x' }]),
    );
    expect(a[0]!.post_id).not.toBe(b[0]!.post_id);
    expect(a[0]!.content_hash).toBe(b[0]!.content_hash);
  });

  it('never throws on a listitem full of unfamiliar markup', () => {
    document.body.innerHTML = `<div role="listitem"><svg><path/></svg></div>`;
    const card = document.querySelector('[role="listitem"]')!;
    expect(() => parsePost(card, OPTS)).not.toThrow();
  });

  it('handles a single post rendered outside a list wrapper', () => {
    document.body.innerHTML = `<main><div role="list">${renderSduiPost({
      author: 'Solo Poster',
      profile: 'solo',
      text: 'A standalone post with enough words in it to clear the length floor.',
    })}</div></main>`;
    const posts = pickAll(document, SELECTORS.post).map((el) => parsePost(el, OPTS));
    expect(posts[0]?.author_name).toBe('Solo Poster');
  });
});

describe('fields the live site got wrong', () => {
  it('reads the author when the first profile link is an avatar with no text', () => {
    // The live feed rendered every post as "Unknown" because of this exact
    // shape: avatar link first, name in a later link.
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/"><img alt="Avatar Only" width="48" src="#"></a>
      <div>A post body long enough to clear the length floor comfortably.</div>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.author_name).toBe('Avatar Only');
  });

  it('falls back to the profile link label, tidied up', () => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/" aria-label="View Jane Doe’s profile"><svg/></a>
      <div>A post body long enough to clear the length floor comfortably.</div>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.author_name).toBe('Jane Doe');
  });

  it('takes the reaction total from the button label, not the icon counts', () => {
    // The live feed reported "1 reactions": the spans inside the button are
    // per-reaction-type counts, and the first one happened to be 1.
    const posts = parseFeed(renderSduiFeed());
    expect(posts[0]!.reactions).toBe(1234);
    expect(posts[0]!.comments_count).toBe(88);
  });

  it('treats hashtags and mentions as navigation, not shared links', () => {
    // The live feed reported "5 link(s)" for a post that shared none.
    const alice = parseFeed(renderSduiFeed())[0]!;
    expect(alice.links).toEqual([]);
  });

  it('still captures a genuinely shared outbound link', () => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/"><img alt="A" width="48" src="#"></a>
      <div>Full writeup here, worth reading: <a href="https://example.com/post">example.com/post</a></div>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.links).toEqual(['https://example.com/post']);
  });

  it('captures a LinkedIn article, which is not navigation', () => {
    // The blanket "drop every linkedin.com link" rule threw away LinkedIn's own
    // long-form articles — among the most substantial things the feed links to,
    // and the reason the knowledge graph had no LinkedIn articles in it.
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/"><img alt="A" width="48" src="#"></a>
      <div>I wrote this up properly:
        <a href="https://www.linkedin.com/pulse/rethinking-ingest-jane-doe/">Rethinking ingest</a>
      </div>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.links).toEqual(['https://www.linkedin.com/pulse/rethinking-ingest-jane-doe/']);
  });

  it('still treats every other linkedin.com path as navigation', () => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/"><img alt="A" width="48" src="#"></a>
      <div>Body text here, long enough to clear the floor.
        <a href="https://www.linkedin.com/feed/hashtag/?keywords=data">#data</a>
        <a href="https://www.linkedin.com/company/contoso/">Contoso</a>
        <a href="https://www.linkedin.com/search/results/all/?q=x">search</a>
      </div>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.links).toEqual([]);
  });

  it('keeps the body of a post that @-mentions someone', () => {
    // Excluding profile links wholesale would have thrown this body away.
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/author/"><img alt="Author" width="48" src="#"></a>
      <div>Great work by <a href="https://www.linkedin.com/in/colleague/">a colleague</a> on the migration writeup.</div>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.text).toContain('Great work by');
    expect(post.text).toContain('on the migration writeup');
  });

  it('does not mistake a lazily-loaded post image for an icon', () => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/"><img alt="A" width="48" src="#"></a>
      <div>Body text long enough to clear the floor for this post here.</div>
      <img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=">
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.media_present).toBe(true);
  });
});
