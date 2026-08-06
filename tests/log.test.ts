import { describe, expect, it, vi, afterEach } from 'vitest';
import { log } from '@/common/log';

afterEach(() => vi.restoreAllMocks());

describe('log serialisation', () => {
  it('renders objects readably instead of [object Object]', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.warn('no posts', { reports: [{ field: 'post', matched: null }] });
    const rendered = String(spy.mock.calls[0]!.join(' '));
    expect(rendered).not.toContain('[object Object]');
    expect(rendered).toContain('"field": "post"');
  });

  it('flattens Errors, Elements, Sets and Maps that JSON would drop', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML = '<div id="x"></div>';
    log.error('broke', {
      err: new TypeError('bad'),
      el: document.getElementById('x'),
      set: new Set(['a']),
      map: new Map([['k', 1]]),
    });
    const rendered = String(spy.mock.calls[0]!.join(' '));
    expect(rendered).toContain('TypeError: bad');
    expect(rendered).toContain('<div>');
    expect(rendered).toContain('"a"');
    expect(rendered).toContain('"k": 1');
  });

  it('leaves primitives alone', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.warn('count', 5, true, null);
    expect(spy.mock.calls[0]).toEqual(['[feed-organizer]', 'count', 5, true, null]);
  });

  it('survives a circular object rather than throwing inside a logger', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => log.warn('circular', loop)).not.toThrow();
    expect(spy).toHaveBeenCalled();
  });
});
