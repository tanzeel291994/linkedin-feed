import { describe, expect, it } from 'vitest';
import { parsePost, scanForUrn } from '@/content/parse';
import { originLink } from '@/ui/components';
import type { AnalyzedPost } from '@/common/types';

const OPTS = { now: 1_700_000_000_000, keepHtml: false };
const AVATAR = '<a href="https://www.linkedin.com/in/x/"><img alt="A" width="48" src="#"></a>';

function parse(inner: string) {
  document.body.innerHTML = `<main><div role="list"><div role="listitem">${inner}</div></div></main>`;
  return parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
}

describe('finding the urn when nothing is labelled', () => {
  it('picks it out of a tracking attribute the parser knows nothing about', () => {
    // The server-driven feed exposes no data-urn, no data-id, and no copy-link
    // anchor until the overflow menu is opened. The id is still in the markup.
    const post = parse(
      `${AVATAR}
       <div data-view-tracking-scope='{"breadcrumb":"urn:li:activity:7412000000000000001"}'>
         Body text long enough to clear the floor here.
       </div>`,
    );
    expect(post.post_id).toBe('urn:li:activity:7412000000000000001');
    expect(post.post_url).toBe(
      'https://www.linkedin.com/feed/update/urn:li:activity:7412000000000000001/',
    );
  });

  it('finds it in a media url', () => {
    const post = parse(
      `${AVATAR}<div>Body text long enough to clear the floor here.</div>
       <img width="600" src="https://media.licdn.com/x/urn:li:ugcPost:7412000000000000002/img.jpg">`,
    );
    expect(post.post_id).toBe('urn:li:ugcPost:7412000000000000002');
  });

  it('refuses to guess when the card holds two different posts', () => {
    // A reshare embeds someone else's urn. Picking one at random would file this
    // post under a stranger's id — worse than having no link.
    const post = parse(
      `${AVATAR}
       <div data-scope="urn:li:activity:7412000000000000001">
         Body text long enough to clear the floor here.
       </div>
       <div data-scope="urn:li:activity:7412000000000000009">quoted post</div>`,
    );
    expect(post.post_id.startsWith('hash:')).toBe(true);
    expect(post.post_url).toBe('');
  });

  it('is happy when the same urn appears many times', () => {
    document.body.innerHTML =
      `<div role="listitem" data-a="urn:li:activity:77" data-b="urn:li:activity:77">` +
      `<span>urn:li:activity:77</span></div>`;
    expect(scanForUrn(document.querySelector('[role="listitem"]')!)).toBe('urn:li:activity:77');
  });

  it('returns nothing when there is no urn at all', () => {
    document.body.innerHTML = '<div role="listitem"><span>nothing here</span></div>';
    expect(scanForUrn(document.querySelector('[role="listitem"]')!)).toBeNull();
  });
});

describe('originLink', () => {
  const post = (over: Partial<AnalyzedPost>): AnalyzedPost =>
    ({ post_url: '', text: '', ...over }) as AnalyzedPost;

  it('opens the permalink when there is one', () => {
    const link = originLink(post({ post_url: 'https://www.linkedin.com/feed/update/urn:li:activity:1/' }));
    expect(link).toEqual({
      href: 'https://www.linkedin.com/feed/update/urn:li:activity:1/',
      label: 'open on LinkedIn',
    });
  });

  it('falls back to a LinkedIn search rather than rendering nothing', () => {
    // Rendering nothing was the real bug: a row with no way back to the original
    // looked identical to one that simply had no link.
    const link = originLink(
      post({ text: 'We moved 40TB from Postgres to ClickHouse over six weeks and it hurt' }),
    );
    expect(link!.label).toBe('find on LinkedIn');
    expect(link!.href).toContain('/search/results/content/?keywords=');
    expect(decodeURIComponent(link!.href)).toContain('We moved 40TB from Postgres');
  });

  it('uses only the opening words, so the query stays a query', () => {
    const link = originLink(post({ text: 'word '.repeat(200) }));
    expect(link!.href.length).toBeLessThan(400);
  });

  it('gives up on a post with almost no text', () => {
    expect(originLink(post({ text: 'ok' }))).toBeNull();
    expect(originLink(post({ text: '' }))).toBeNull();
  });
});
