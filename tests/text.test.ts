import { describe, expect, it } from 'vitest';
import {
  cleanDisplayText,
  contentHash,
  extractLinks,
  hashString,
  normalizeForHash,
  parseCount,
  truncate,
} from '@/common/text';
import { dayBounds, dayKey } from '@/common/time';

describe('parseCount', () => {
  it('reads the shapes LinkedIn renders counts in', () => {
    expect(parseCount('1,234')).toBe(1234);
    expect(parseCount('1.2K')).toBe(1200);
    expect(parseCount('3M')).toBe(3_000_000);
    expect(parseCount('12 comments')).toBe(12);
    expect(parseCount('88 reactions')).toBe(88);
  });

  it('returns null rather than 0 when there is no count at all', () => {
    // A post with no reactions and a post whose count did not render are
    // different facts, and the digest shows them differently.
    expect(parseCount('')).toBeNull();
    expect(parseCount(null)).toBeNull();
    expect(parseCount('no numbers here')).toBeNull();
  });
});

describe('normalizeForHash', () => {
  it('collapses whitespace, case, and the truncation marker', () => {
    expect(normalizeForHash('Hello   World')).toBe('hello world');
    expect(normalizeForHash('Some text… see more')).toBe('some text');
    expect(normalizeForHash('Some text...Show more')).toBe('some text');
  });

  it('strips zero-width characters used to defeat naive dedup', () => {
    expect(normalizeForHash('ab​c')).toBe('abc');
  });
});

describe('contentHash', () => {
  it('is stable across renderings of the same post', () => {
    expect(contentHash('Alice', 'hello  world')).toBe(contentHash('alice', 'Hello World'));
  });

  it('separates different authors posting identical words', () => {
    expect(contentHash('Alice', 'same words')).not.toBe(contentHash('Bob', 'same words'));
  });

  it('does not collide across a realistic corpus', () => {
    const hashes = new Set<string>();
    for (let i = 0; i < 20_000; i++) hashes.add(hashString(`post number ${i} about things`));
    expect(hashes.size).toBe(20_000);
  });
});

describe('extractLinks', () => {
  it('pulls urls out of post text and trims trailing punctuation', () => {
    expect(extractLinks('see https://example.com/a, and http://b.test/c.')).toEqual([
      'https://example.com/a',
      'http://b.test/c',
    ]);
  });

  it('de-duplicates repeated urls', () => {
    expect(extractLinks('https://x.test https://x.test')).toEqual(['https://x.test']);
  });
});

describe('cleanDisplayText', () => {
  it('keeps paragraph breaks but collapses runaway blank lines', () => {
    expect(cleanDisplayText('a\n\n\n\n\nb')).toBe('a\n\nb');
  });
});

describe('truncate', () => {
  it('cuts on a word boundary when one falls late enough to be worth it', () => {
    expect(truncate('hello wonderful world', 18)).toBe('hello wonderful…');
  });

  it('cuts mid-word rather than throwing away most of the budget', () => {
    // The only space is at index 5 of an 14-char budget; honouring it would
    // discard more than half the excerpt, which is worse than a hard cut.
    expect(truncate('hello wonderful world', 14)).toBe('hello wonderfu…');
  });

  it('leaves short strings alone', () => {
    expect(truncate('short', 20)).toBe('short');
  });
});

describe('day keys', () => {
  it('round-trips a timestamp through its local day bounds', () => {
    const ms = new Date(2026, 2, 14, 15, 30).getTime();
    const key = dayKey(ms);
    const { start, end } = dayBounds(key);
    expect(ms).toBeGreaterThanOrEqual(start);
    expect(ms).toBeLessThan(end);
  });

  it('uses local midnight, so "yesterday" means the reader\'s yesterday', () => {
    const justBeforeMidnight = new Date(2026, 0, 1, 23, 59, 59).getTime();
    const justAfter = new Date(2026, 0, 2, 0, 0, 1).getTime();
    expect(dayKey(justBeforeMidnight)).toBe('2026-01-01');
    expect(dayKey(justAfter)).toBe('2026-01-02');
  });
});
