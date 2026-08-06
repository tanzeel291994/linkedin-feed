/**
 * The archive: everything ever captured, searchable.
 *
 * The promise this page keeps is "nothing I've seen is ever lost" — so it
 * searches raw captured text, not just what the LLM got round to scoring, and
 * it works with no API key configured at all.
 */
import { useState } from 'react';
import { callDb, type SearchQuery } from '@/common/messages';
import { Banner, Empty, Nav, ResultRow, Spinner } from '@/ui/components';
import { useAsync, useDataVersion, useDebounced } from '@/ui/hooks';

const PAGE_SIZE = 25;

const EMPTY_QUERY: SearchQuery = {
  q: '',
  author: null,
  bucket_id: null,
  from: null,
  to: null,
  min_usefulness: null,
  has_links: false,
  sort: 'recent',
  limit: PAGE_SIZE,
  offset: 0,
};

export function Archive() {
  const version = useDataVersion();
  const [query, setQuery] = useState<SearchQuery>(EMPTY_QUERY);
  const [page, setPage] = useState(0);
  const [exporting, setExporting] = useState(false);

  const debouncedText = useDebounced(query.q, 250);
  const debouncedAuthor = useDebounced(query.author ?? '', 250);

  const buckets = useAsync(() => callDb('buckets', {}), [version]);
  const stats = useAsync(() => callDb('stats', {}), [version]);

  const results = useAsync(
    () =>
      callDb('search', {
        ...query,
        q: debouncedText,
        author: debouncedAuthor || null,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
    [
      debouncedText,
      debouncedAuthor,
      query.bucket_id,
      query.from,
      query.to,
      query.min_usefulness,
      query.has_links,
      query.sort,
      page,
      version,
    ],
  );

  function update(patch: Partial<SearchQuery>) {
    setQuery((q) => ({ ...q, ...patch }));
    setPage(0);
  }

  async function exportArchive() {
    setExporting(true);
    try {
      const { json } = await callDb('exportAll', {});
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `feed-organizer-export-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  }

  const total = results.data?.total ?? 0;
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);

  return (
    <>
      <Nav active="archive">
        <button onClick={exportArchive} disabled={exporting}>
          {exporting ? <Spinner /> : null} Export JSON
        </button>
      </Nav>

      <main className="page page--wide">
        <h1 style={{ marginBottom: 4 }}>Archive</h1>
        <p className="faint small" style={{ marginTop: 0, marginBottom: 18 }}>
          {stats.data
            ? `${stats.data.total_posts.toLocaleString()} posts captured, ${stats.data.analyzed_posts.toLocaleString()} sorted.`
            : 'Loading…'}
        </p>

        <div className="toolbar">
          <div className="field field--grow">
            <label htmlFor="q">Search</label>
            <input
              id="q"
              type="search"
              placeholder="words in the post, author, or headline"
              value={query.q}
              onChange={(e) => update({ q: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="author">Author</label>
            <input
              id="author"
              type="text"
              value={query.author ?? ''}
              onChange={(e) => update({ author: e.target.value || null })}
            />
          </div>
          <div className="field">
            <label htmlFor="bucket">Bucket</label>
            <select
              id="bucket"
              value={query.bucket_id ?? ''}
              onChange={(e) => update({ bucket_id: e.target.value || null })}
            >
              <option value="">Any</option>
              {(buckets.data ?? []).map((bucket) => (
                <option key={bucket.bucket_id} value={bucket.bucket_id}>
                  {bucket.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="toolbar">
          <div className="field">
            <label htmlFor="from">From</label>
            <input
              id="from"
              type="date"
              value={query.from ?? ''}
              onChange={(e) => update({ from: e.target.value || null })}
            />
          </div>
          <div className="field">
            <label htmlFor="to">To</label>
            <input
              id="to"
              type="date"
              value={query.to ?? ''}
              onChange={(e) => update({ to: e.target.value || null })}
            />
          </div>
          <div className="field">
            <label htmlFor="min">Min usefulness</label>
            <select
              id="min"
              value={query.min_usefulness ?? ''}
              onChange={(e) =>
                update({ min_usefulness: e.target.value ? Number(e.target.value) : null })
              }
            >
              <option value="">Any</option>
              {[3, 5, 7, 8, 9].map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sort">Sort</label>
            <select
              id="sort"
              value={query.sort}
              onChange={(e) => update({ sort: e.target.value as SearchQuery['sort'] })}
            >
              <option value="recent">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="useful">Most useful</option>
              <option value="reactions">Most reactions</option>
            </select>
          </div>
          <div className="field" style={{ flex: '0 0 auto' }}>
            <label htmlFor="links">&nbsp;</label>
            <label className="check" style={{ margin: 0 }}>
              <input
                id="links"
                type="checkbox"
                checked={query.has_links}
                onChange={(e) => update({ has_links: e.target.checked })}
              />
              <span>Has links</span>
            </label>
          </div>
        </div>

        {results.error ? <Banner tone="error">{results.error}</Banner> : null}

        <div className="card">
          {results.loading && !results.data ? (
            <div className="result row">
              <Spinner /> <span className="dim">Searching…</span>
            </div>
          ) : total === 0 ? (
            <Empty title="No matches">
              {stats.data?.total_posts
                ? 'Try fewer words, or widen the date range.'
                : 'Nothing has been captured yet. Open LinkedIn and scroll your feed.'}
            </Empty>
          ) : (
            (results.data?.rows ?? []).map((post) => <ResultRow key={post.post_id} post={post} />)
          )}
        </div>

        {total > PAGE_SIZE ? (
          <div className="pager">
            <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>
              ← Previous
            </button>
            <span>
              {page * PAGE_SIZE + 1}–{Math.min(total, (page + 1) * PAGE_SIZE)} of{' '}
              {total.toLocaleString()}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
              disabled={page >= lastPage}
            >
              Next →
            </button>
          </div>
        ) : null}
      </main>
    </>
  );
}
