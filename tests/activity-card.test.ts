import { describe, expect, it } from 'vitest';
import { SELECTORS, pickAll } from '@/content/selectors';
import { parsePost } from '@/content/parse';
import { renderActivityFeed } from './fixtures/linkedin-sdui.mjs';

const OPTS = { now: 1_700_000_000_000, keepHtml: false };

function parseOne(html: string) {
  document.body.innerHTML = html;
  return parsePost(pickAll(document, SELECTORS.post)[0]!, OPTS);
}

describe('"From your activity" cards with an inline "…more" button', () => {
  it('captures the body even though a button sits inside it', () => {
    const post = parseOne(renderActivityFeed())!;
    expect(post).not.toBeNull();
    expect(post.text).toContain('New research from NVIDIA');
    expect(post.text).toContain('PyTorch-native training framework');
  });

  it('does not swallow the truncation control into the text', () => {
    const post = parseOne(renderActivityFeed())!;
    expect(post.text).not.toContain('more');
    expect(post.text).not.toMatch(/\bLike\b|\bRepost\b|\bSend\b/);
  });

  it('does not take the Follow button as part of the byline text', () => {
    const post = parseOne(renderActivityFeed())!;
    expect(post.author_name).toBe('DAIR.AI');
    expect(post.text).not.toContain('Follow');
  });

  it('reads the comment count, not the unlabelled Comment button', () => {
    // The live card showed "0 comments" against a real count of 8.
    const post = parseOne(renderActivityFeed())!;
    expect(post.comments_count).toBe(8);
    expect(post.reactions).toBe(431);
    expect(post.reposts).toBe(51);
  });

  it('keeps the header out of the body', () => {
    const post = parseOne(renderActivityFeed())!;
    expect(post.text).not.toContain('From your activity');
  });

  it('notices the shared document as media', () => {
    const post = parseOne(renderActivityFeed())!;
    expect(post.media_present).toBe(true);
  });

  it('reads the age from a byline that ends in a separator', () => {
    const post = parseOne(renderActivityFeed())!;
    expect(post.posted_at_text).toBe('2d');
  });
});
