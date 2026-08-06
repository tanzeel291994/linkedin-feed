import { describe, expect, it } from 'vitest';
import { SELECTORS, pickAll } from '@/content/selectors';
import { parsePost } from '@/content/parse';
import { surfaceOf } from '@/content/index';
import { renderSavedPage, SAVED_POSTS } from './fixtures/linkedin-saved.mjs';

const OPTS = { now: 1_700_000_000_000, keepHtml: false, source: 'saved' as const };

function parseSaved(html: string) {
  document.body.innerHTML = html;
  return pickAll(document, SELECTORS.post)
    .map((el) => parsePost(el, OPTS))
    .filter((p) => p !== null);
}

describe('surfaceOf', () => {
  it('names the pages worth capturing', () => {
    expect(surfaceOf('/')).toBe('feed');
    expect(surfaceOf('/feed/')).toBe('feed');
    expect(surfaceOf('/my-items/saved-posts/')).toBe('saved');
    expect(surfaceOf('/my-items/saved-posts')).toBe('saved');
    expect(surfaceOf('/in/tanzeel/recent-activity/all/')).toBe('activity');
    expect(surfaceOf('/search/results/content/?keywords=rag')).toBe('search');
  });

  it('does not claim pages that hold no posts', () => {
    // Capture still runs everywhere; naming a surface is what turns diagnostics
    // on, and shouting "no posts found!" on the messaging page is a false alarm.
    expect(surfaceOf('/messaging/thread/123')).toBe('other');
    expect(surfaceOf('/jobs/view/456')).toBe('other');
    expect(surfaceOf('/in/someone-else/')).toBe('other');
    expect(surfaceOf('/notifications/')).toBe('other');
  });

  it('does not mistake another list under my-items for saved posts', () => {
    expect(surfaceOf('/my-items/')).toBe('other');
    expect(surfaceOf('/my-items/job-tracker/')).toBe('other');
  });
});

describe('the saved posts page', () => {
  it('finds every saved card', () => {
    expect(parseSaved(renderSavedPage())).toHaveLength(SAVED_POSTS.length);
  });

  it('stamps them as saved, not as feed posts', () => {
    const posts = parseSaved(renderSavedPage());
    expect(posts.every((p) => p.source === 'saved')).toBe(true);
  });

  it('defaults to the feed when no surface is given', () => {
    document.body.innerHTML = renderSavedPage();
    const card = document.querySelector('[role="listitem"]')!;
    expect(parsePost(card, { now: OPTS.now, keepHtml: false })!.source).toBe('feed');
  });

  it('reads the author despite the connection degree beside the name', () => {
    // The same shape that broke author detection on social-proof feed cards.
    const posts = parseSaved(renderSavedPage());
    expect(posts.map((p) => p.author_name)).toEqual(SAVED_POSTS.map((p) => p.author));
  });

  it('reads the headline, which is the only thing describing the author here', () => {
    const miguel = parseSaved(renderSavedPage())[0]!;
    expect(miguel.author_headline).toContain('ML / AI Engineer');
  });

  it('reads the truncated body without swallowing the "see more" control', () => {
    const posts = parseSaved(renderSavedPage());
    expect(posts[0]!.text).toContain('How to use graphs for agent memory');
    expect(posts[0]!.text).toContain('Neo4j and Graphiti');
    for (const post of posts) {
      expect(post.text).not.toMatch(/see more/i);
      expect(post.text).not.toMatch(/Open options/i);
    }
  });

  it('records no engagement counts, because the page renders none', () => {
    // A saved card has no action bar. Inventing a zero here would walk the real
    // counts backwards the next time the post is met in the feed.
    for (const post of parseSaved(renderSavedPage())) {
      expect(post.reactions).toBeNull();
      expect(post.comments_count).toBeNull();
    }
  });

  it('derives the permalink, so a saved post dedupes against the feed copy', () => {
    const posts = parseSaved(renderSavedPage());
    expect(posts[0]!.post_id).toBe('urn:li:activity:7300000000000000101');
  });

  it('gives the same post the same identity from either surface', () => {
    const saved = parseSaved(renderSavedPage())[0]!;
    document.body.innerHTML = renderSavedPage();
    const again = parsePost(document.querySelector('[role="listitem"]')!, {
      ...OPTS,
      source: 'feed',
    })!;
    expect(again.post_id).toBe(saved.post_id);
    expect(again.content_hash).toBe(saved.content_hash);
  });

  it('is not matching on class names — they are randomised every render', () => {
    const first = parseSaved(renderSavedPage());
    const second = parseSaved(renderSavedPage());
    expect(first.map((p) => p.content_hash)).toEqual(second.map((p) => p.content_hash));
  });

  it('does not treat the avatar as post media', () => {
    const posts = parseSaved(renderSavedPage());
    // Every fixture card has a real thumbnail as well as an avatar.
    expect(posts.every((p) => p.media_present)).toBe(true);
  });

  it('picks up the age LinkedIn shows, which is all it shows', () => {
    const posts = parseSaved(renderSavedPage());
    expect(posts.map((p) => p.posted_at_text)).toEqual(['1mo', '4mo', '1yr', '1yr', '1yr']);
  });
});

describe('the post permalink', () => {
  const parse = (inner: string) => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">${inner}</div></div></main>`;
    return parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
  };
  const avatar = '<a href="https://www.linkedin.com/in/x/"><img alt="A" width="48" src="#"></a>';

  it('reads the canonical share link LinkedIn actually produces', () => {
    // `/posts/<slug>-activity-<id>-<hash>` is what "Copy link to post" gives you.
    // It used to be ignored entirely: no urn, a content-hash id, and an empty
    // post_url — a post archived but no longer openable.
    const post = parse(
      `${avatar}<div>A body long enough to clear the floor.</div>
       <a href="/posts/jane-doe_rag-activity-7300000000000000003-AbCd" aria-label="Open post"></a>`,
    );
    expect(post.post_id).toBe('urn:li:activity:7300000000000000003');
    expect(post.post_url).toBe(
      'https://www.linkedin.com/posts/jane-doe_rag-activity-7300000000000000003-AbCd',
    );
  });

  it('prefers the share link over the reconstructed one', () => {
    const post = parse(
      `${avatar}<div>A body long enough to clear the floor.</div>
       <a href="https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000003/">copy</a>
       <a href="/posts/jane-doe_rag-activity-7300000000000000003-AbCd" aria-label="Open post"></a>`,
    );
    expect(post.post_url).toContain('/posts/jane-doe_rag-activity-');
  });

  it('does not adopt the permalink of a post this one links to', () => {
    // The body of a post that discusses another post carries the same URL shape.
    // Filing this card under a stranger's activity id would merge two posts.
    const post = parse(
      `${avatar}
       <div>Great thread from Jane here:
         <a href="/posts/jane-doe_rag-activity-7300000000000000003-AbCd">jane's post</a>
       </div>`,
    );
    expect(post.post_id.startsWith('hash:')).toBe(true);
    expect(post.post_url).toBe('');
    // …and it is still captured as a link the author shared.
    expect(post.links).toEqual([
      'https://www.linkedin.com/posts/jane-doe_rag-activity-7300000000000000003-AbCd',
    ]);
  });

  it('still reconstructs a url when only the urn is available', () => {
    document.body.innerHTML =
      `<main><div role="list"><div role="listitem" data-urn="urn:li:activity:99">` +
      `${avatar}<div>A body long enough to clear the floor.</div></div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.post_url).toBe('https://www.linkedin.com/feed/update/urn:li:activity:99/');
  });
});
