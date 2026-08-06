import { describe, expect, it } from 'vitest';
import { collectDiagnostics, formatDiagnostics } from '@/content/diagnostics';
import { SELECTORS, pickAll, selectorHealth } from '@/content/selectors';
import { renderDriftedFeed } from './fixtures/linkedin-drifted.mjs';
import { renderSampleFeed } from './fixtures/linkedin.mjs';
import { renderSduiFeed, SDUI_POSTS } from './fixtures/linkedin-sdui.mjs';

describe('collectDiagnostics on markup that has drifted', () => {
  // Sanity: this fixture must genuinely defeat the shipped selectors, or the
  // tests below prove nothing.
  it('the drifted fixture really does defeat the current selectors', () => {
    document.body.innerHTML = renderDriftedFeed(8);
    expect(pickAll(document, SELECTORS.post)).toHaveLength(0);
    const health = new Map(selectorHealth(document).map((r) => [r.field, r] as const));
    expect(health.get('post')?.matched).toBeNull();
    expect(health.get('text')?.matched).toBeNull();
    expect(health.get('authorName')?.matched).toBeNull();
  });

  it('still finds the signal leaves, because a11y attributes survive churn', () => {
    document.body.innerHTML = renderDriftedFeed(8);
    const bySelector = new Map(
      collectDiagnostics().signals.map((s) => [s.selector, s.count] as const),
    );
    expect(bySelector.get('button[aria-label^="React" i]')).toBe(8);
    expect(bySelector.get('button[aria-label*="reaction" i]')).toBe(8);
    // Two profile links per card.
    expect(bySelector.get('a[href*="/in/"]')).toBe(16);
  });

  it('identifies the post card as the top repeated ancestor', () => {
    document.body.innerHTML = renderDriftedFeed(8);
    const { candidates } = collectDiagnostics();

    // The card repeats once per post, so it should be the most numerous
    // candidate — and it should carry the obfuscated card classes.
    const top = candidates[0]!;
    expect(top.elements).toBe(8);
    expect(top.signature).toContain('Kjhgfd');
    expect(top.signalsEach).toBeGreaterThanOrEqual(1);
  });

  it('scales the card count with the number of posts', () => {
    document.body.innerHTML = renderDriftedFeed(3);
    expect(collectDiagnostics().candidates[0]!.elements).toBe(3);
    document.body.innerHTML = renderDriftedFeed(11);
    expect(collectDiagnostics().candidates[0]!.elements).toBe(11);
  });

  it('produces a structural skeleton of the card', () => {
    document.body.innerHTML = renderDriftedFeed(8);
    const skeleton = collectDiagnostics().skeleton.join('\n');
    expect(skeleton).toContain('Kjhgfd');
    // The body element must be visible in the outline, since that is what the
    // text selector needs to target.
    expect(skeleton).toContain('wQmZpL');
  });

  it('never leaks post text, author names or urls into the report', () => {
    document.body.innerHTML = renderDriftedFeed(4);
    const text = formatDiagnostics(collectDiagnostics());
    expect(text).not.toContain('Post body number');
    expect(text).not.toContain('Person 0');
    expect(text).not.toContain('linkedin.com/in/');
    expect(text).not.toContain('person-0');
    // Text is reported as a length, which is what a selector fix needs.
    expect(text).toMatch(/«\d+ chars»/);
  });

  it('redacts long digit runs from attribute samples', () => {
    document.body.innerHTML =
      '<div data-thing="urn:li:activity:7000000000000000001">x</div>' + renderDriftedFeed(3);
    const text = formatDiagnostics(collectDiagnostics());
    expect(text).toContain('data-thing');
    expect(text).not.toContain('7000000000000000001');
    expect(text).toContain('<digits>');
  });

  it('reports the data-* attributes that do exist', () => {
    document.body.innerHTML =
      '<div data-view-name="feed-update"></div><div data-view-name="feed-update"></div>';
    const attrs = collectDiagnostics().dataAttributes;
    expect(attrs.find((a) => a.name === 'data-view-name')?.count).toBe(2);
  });
});

describe('collectDiagnostics on markup that has not drifted', () => {
  it('finds the known card when the selectors do work', () => {
    document.body.innerHTML = renderSampleFeed();
    const top = collectDiagnostics().candidates[0]!;
    expect(top.signature).toContain('feed-shared-update-v2');
    expect(top.elements).toBe(5);
  });
});

describe('collectDiagnostics on a page with no feed at all', () => {
  it('says so instead of inventing candidates', () => {
    document.body.innerHTML = '<h1>Messaging</h1><p>No feed here.</p>';
    const report = collectDiagnostics();
    expect(report.candidates).toEqual([]);
    expect(report.notes.join(' ')).toMatch(/no signal elements/i);
  });

  it('formats without throwing when everything is empty', () => {
    document.body.innerHTML = '';
    expect(() => formatDiagnostics(collectDiagnostics())).not.toThrow();
  });
});

describe('server-driven markup', () => {
  it('flags class names that are build hashes as unfixable', () => {
    document.body.innerHTML = renderSduiFeed();
    const notes = collectDiagnostics().notes.join(' ');
    expect(notes).toMatch(/build hashes/i);
    expect(notes).toMatch(/componentkey/);
  });

  it('enumerates componentkey values so a real report reveals them', () => {
    // The fixture's values are opaque on purpose — the live report showed the
    // attribute exists but never what it holds. What matters is that the
    // collector surfaces whatever is there, so the next report answers it.
    document.body.innerHTML = renderSduiFeed();
    const keys = collectDiagnostics().attributeValues.find((a) => a.attribute === 'componentkey');
    expect(keys).toBeDefined();
    expect(keys!.values.length).toBeGreaterThan(0);
    expect(keys!.values.every((v) => typeof v.value === 'string' && v.count > 0)).toBe(true);
  });

  it('enumerates role values, which is how the post card was actually found', () => {
    document.body.innerHTML = renderSduiFeed();
    const roles = collectDiagnostics().attributeValues.find((a) => a.attribute === 'role');
    const byValue = new Map((roles?.values ?? []).map((v) => [v.value, v.count] as const));
    expect(byValue.get('listitem')).toBe(SDUI_POSTS.length);
    expect(byValue.get('list')).toBe(1);
  });

  it('counts the ARIA landmarks a role-based selector would use', () => {
    document.body.innerHTML = renderSduiFeed();
    const landmarks = new Map(collectDiagnostics().landmarks.map((l) => [l.selector, l.count]));
    expect(landmarks.get('main [role="list"]')).toBe(1);
    expect(landmarks.get('main [role="list"] > [role="listitem"]')).toBe(SDUI_POSTS.length);
  });

  it('does not report hashed classes on ordinary markup', () => {
    document.body.innerHTML = renderSampleFeed();
    expect(collectDiagnostics().notes.join(' ')).not.toMatch(/build hashes/i);
  });
});
