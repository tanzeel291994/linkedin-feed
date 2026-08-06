import { describe, expect, it } from 'vitest';
import { SELECTORS, pickAll } from '@/content/selectors';
import { parsePost } from '@/content/parse';
import { renderSocialProofFeed } from './fixtures/linkedin-sdui.mjs';

const OPTS = { now: 1_700_000_000_000, keepHtml: false };

function parseOne(html: string) {
  document.body.innerHTML = html;
  return parsePost(pickAll(document, SELECTORS.post)[0]!, OPTS)!;
}

describe('social-proof cards ("X likes this")', () => {
  it('credits the post author, not the connection who liked it', () => {
    const post = parseOne(renderSocialProofFeed());
    expect(post.author_name).toBe('Anitha Senthilnathan');
    expect(post.author_url).toContain('/in/anitha-s/');
  });

  it('does not put the actor metadata in the post body', () => {
    const post = parseOne(renderSocialProofFeed({ text: 'Short body.' }));
    expect(post.text).not.toContain('Anitha Senthilnathan');
    expect(post.text).not.toContain('2nd');
    expect(post.text).not.toContain('AI & Cloud Solutions Architect');
    expect(post.text).not.toContain('Edited');
  });

  it('captures the real body even when it is shorter than the headline', () => {
    const post = parseOne(renderSocialProofFeed({ text: 'A genuinely short post body here.' }));
    expect(post.text).toBe('A genuinely short post body here.');
  });

  it('does not put the social-proof header in the body either', () => {
    const post = parseOne(renderSocialProofFeed());
    expect(post.text).not.toContain('Naiyarah');
    expect(post.text).not.toContain('likes this');
  });

  it('extracts the author headline instead of dropping it', () => {
    const post = parseOne(renderSocialProofFeed());
    expect(post.author_headline).toContain('AI & Cloud Solutions Architect');
  });

  it('reads the post age, not the connection degree', () => {
    const post = parseOne(renderSocialProofFeed());
    expect(post.posted_at_text).toBe('4d');
  });

  it('still reads the reaction total from the button label', () => {
    const post = parseOne(renderSocialProofFeed());
    expect(post.reactions).toBe(144);
  });

  it('handles the other social-proof verbs', () => {
    for (const verb of ['commented on this', 'reacted to this', 'loves this', 'follows this']) {
      const post = parseOne(renderSocialProofFeed({ verb }));
      expect(post.author_name).toBe('Anitha Senthilnathan');
      expect(post.text).not.toContain('Naiyarah');
    }
  });
});

describe('mentions inside a post body', () => {
  it('does not credit the post to somebody it merely mentions', () => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/author/"><img alt="Real Author" width="48" src="#"></a>
      <div>Great work by <a href="https://www.linkedin.com/in/colleague/">a colleague</a> on the writeup.</div>
      <button aria-label="React Like">Like</button>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    expect(post.author_name).toBe('Real Author');
    expect(post.text).toContain('Great work by');
  });

  it('prefers the byline name link over the byline avatar link', () => {
    document.body.innerHTML = `<main><div role="list"><div role="listitem">
      <a href="https://www.linkedin.com/in/x/?trk=a"><img alt="From Alt" width="48" src="#"></a>
      <a href="https://www.linkedin.com/in/x/?trk=b"><span>From Text</span></a>
      <div>A body with enough words in it to be a post.</div>
      <button aria-label="React Like">Like</button>
    </div></div></main>`;
    const post = parsePost(document.querySelector('[role="listitem"]')!, OPTS)!;
    // Same person, two links, differing only by tracking parameter.
    expect(post.author_name).toBe('From Text');
  });
});
