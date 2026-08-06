/**
 * Topics — the front door.
 *
 * The archive, organised into buckets that came out of the data rather than out
 * of a list somebody wrote. Hashtags authors used, phrases that recur across
 * posts, and the organize pass's own labels when it has run. No fixed
 * vocabulary, no configuration, and no model required for the page to be full.
 *
 * The layout is a mosaic on purpose. A uniform grid of equal cards makes 40
 * topics look like 40 identical things; sizing each card by how much is behind
 * it means the shape of the page *is* the shape of what you have collected, and
 * the big ones are findable before you have read a single word.
 */
import { useMemo, useState } from 'react';
import { callDb } from '@/common/messages';
import type { AnalyzedPost, TopicSummary } from '@/common/types';
import { dayKey } from '@/common/time';
import { Banner, Empty, Nav, PostBody, PostMeta, Spinner } from '@/ui/components';
import { CaptureStatus } from '@/ui/CaptureStatus';
import { useAsync, useDataVersion, useDebounced } from '@/ui/hooks';

const MAX_TOPICS = 60;
const POSTS_PER_TOPIC = 200;

/**
 * The window. Defaults to everything, because that is what an archive is for —
 * but "why does this show far more than the digest?" is answered here: the
 * digest is a single day, this is however much you ask for.
 */
const RANGES = [
  { id: '7', label: 'Week', days: 7 },
  { id: '30', label: 'Month', days: 30 },
  { id: 'all', label: 'All time', days: null },
] as const;

type Sort = 'active' | 'largest' | 'newest';

const SORTS: { id: Sort; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'largest', label: 'Biggest' },
  { id: 'newest', label: 'Newest' },
];

/** How many topics get a full card before the rest become chips. */
const LEAD_TOPICS = 9;

/**
 * Eight decorative hues, picked deterministically from the topic's id.
 *
 * Colour here encodes *nothing*. It repeats freely past eight topics and two
 * topics may share a hue, which is exactly why it is safe: nothing about the
 * data can be misread from it, and nobody has to tell two tints apart to use
 * the page. It exists because forty grey rectangles look like a spreadsheet,
 * and a wash of colour is the cheapest way to make a page feel alive. The text
 * keeps its own ink, at full contrast, on top.
 */
const HUES = [210, 265, 330, 12, 32, 150, 190, 285];

function hueOf(topicId: string): number {
  let h = 0;
  for (let i = 0; i < topicId.length; i++) h = (h * 31 + topicId.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length]!;
}

/** "3 posts · 2 saved · 2 new" — one line, and only the parts that are true. */
function metaOf(topic: TopicSummary): string {
  const bits = [`${topic.post_count} ${topic.post_count === 1 ? 'post' : 'posts'}`];
  if (topic.saved_count > 0) bits.push(`${topic.saved_count} saved`);
  if (topic.new_count > 0) bits.push(`${topic.new_count} new`);
  return bits.join(' · ');
}

export function Topics() {
  const version = useDataVersion();
  const [sort, setSort] = useState<Sort>('active');
  const [rangeId, setRangeId] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<TopicSummary | null>(null);
  const search = useDebounced(query.trim(), 200);

  const range = RANGES.find((r) => r.id === rangeId) ?? RANGES[2];
  const overview = useAsync(
    () =>
      callDb('topics', {
        limit: MAX_TOPICS,
        from: range.days === null ? null : dayKey(Date.now() - range.days * 86_400_000),
      }),
    [version, rangeId],
  );
  const data = overview.data;

  const topics = useMemo(() => {
    const all = data?.topics ?? [];
    const needle = search.toLowerCase();
    const matched = needle
      ? all.filter(
          (t) =>
            t.label.toLowerCase().includes(needle) ||
            t.preview.toLowerCase().includes(needle) ||
            t.authors.some((a) => a.toLowerCase().includes(needle)),
        )
      : all;

    return [...matched].sort((a, b) => {
      if (sort === 'largest') return b.post_count - a.post_count;
      if (sort === 'newest') return b.last_seen_at - a.last_seen_at;
      // "Active" leads with what has moved lately, then with what is biggest —
      // otherwise the page looks identical every morning.
      if (b.new_count !== a.new_count) return b.new_count - a.new_count;
      return b.post_count - a.post_count;
    });
  }, [data, search, sort]);

  const nothingYet = data !== null && data.total_posts === 0;

  return (
    <>
      <Nav active="topics" />

      <main className="page page--wide">
        {data && !nothingYet ? (
          <header className="hero">
            <h1 className="hero__line">
              <b>{data.total_posts.toLocaleString()}</b> posts, sorted into{' '}
              <b>{data.topics.length.toLocaleString()}</b> topics.
            </h1>
            <p className="hero__note">
              {range.days === null
                ? 'Everything you have collected'
                : `The last ${range.days} days`}{' '}
              — the digest shows a single day, so it will always be a smaller number.{' '}
              {(data.covered ?? 0).toLocaleString()} of these posts are in a topic
              {data.untopiced > 0 ? `, ${data.untopiced.toLocaleString()} in none yet` : ''}. A post
              can belong to several, so the cards add up to more than the total.
            </p>
          </header>
        ) : null}

        {overview.error ? <Banner tone="error">{overview.error}</Banner> : null}

        {data && !nothingYet ? (
          <div className="controls">
            <div className="search">
              <span className="search__icon" aria-hidden="true">
                ⌕
              </span>
              <input
                type="search"
                value={query}
                placeholder="Find a topic…"
                aria-label="Filter topics"
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="segmented" role="group" aria-label="Time range">
              {RANGES.map((option) => (
                <button
                  key={option.id}
                  className={rangeId === option.id ? 'segmented--on' : ''}
                  aria-pressed={rangeId === option.id}
                  onClick={() => setRangeId(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="segmented" role="group" aria-label="Sort topics">
              {SORTS.map((option) => (
                <button
                  key={option.id}
                  className={sort === option.id ? 'segmented--on' : ''}
                  aria-pressed={sort === option.id}
                  onClick={() => setSort(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {overview.loading && !data ? (
          <div className="row">
            <Spinner /> <span className="dim">Reading the archive…</span>
          </div>
        ) : nothingYet ? (
          <>
            <Empty title="Nothing collected yet">
              Open your{' '}
              <a
                href="https://www.linkedin.com/my-items/saved-posts/"
                target="_blank"
                rel="noreferrer"
              >
                LinkedIn saved posts
              </a>{' '}
              and scroll to the bottom. Everything there gets archived and sorted into topics as it
              goes — that is the fastest way to fill this page. After that, your feed does it on its
              own as you read.
            </Empty>
            <CaptureStatus onRefresh={() => overview.reload()} />
          </>
        ) : data && data.topics.length === 0 ? (
          // Posts, but nothing clustered. Saying "no topic matches ''" here —
          // a search-empty message with an empty search — read exactly like the
          // page had failed to load.
          <Empty title={`${data.total_posts.toLocaleString()} posts, but no topics yet`}>
            A topic needs a hashtag, or a phrase that shows up across at least two different
            posts. That has not happened yet in{' '}
            {range.days === null ? 'this archive' : `the last ${range.days} days`}
            {range.days !== null ? ' — try All time' : ''}. Keep scrolling your feed, or{' '}
            <a
              href="https://www.linkedin.com/my-items/saved-posts/"
              target="_blank"
              rel="noreferrer"
            >
              import your saved posts
            </a>
            . Everything is still searchable in the{' '}
            <a href="../archive/index.html">archive</a>.
          </Empty>
        ) : topics.length === 0 ? (
          <Empty title={`No topic matches "${search}"`}>
            Try a shorter word, or clear the filter to see all {data?.topics.length ?? 0} topics.
          </Empty>
        ) : (
          <>
            <div className="mosaic">
              {topics.slice(0, LEAD_TOPICS).map((topic, i) => (
                <TopicCard
                  key={topic.topic_id}
                  topic={topic}
                  index={i}
                  onOpen={() => setOpen(topic)}
                />
              ))}
            </div>

            {/* The tail as chips rather than as more cards. Sixty equal cards is
                a wall; nine cards and a row of chips is a page. */}
            {topics.length > LEAD_TOPICS ? (
              <div className="tail">
                <span className="tail__label">Also collecting</span>
                <div className="tail__chips">
                  {topics.slice(LEAD_TOPICS).map((topic) => (
                    <button
                      key={topic.topic_id}
                      className="tail__chip"
                      style={{ ['--hue' as string]: hueOf(topic.topic_id) }}
                      onClick={() => setOpen(topic)}
                    >
                      {topic.label}
                      <span className="tail__n">{topic.post_count}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}

        {data && data.untopiced > 0 && !nothingYet ? (
          <p className="hint hint--center">
            {data.untopiced.toLocaleString()} posts didn&apos;t match any topic yet — they need a
            phrase to recur, or a hashtag, before a bucket forms.{' '}
            <a href="../archive/index.html">Search everything</a>.
          </p>
        ) : null}
      </main>

      {open ? <TopicDrawer topic={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/**
 * Three things on a card, not six: the name, what is in it, and one line of
 * evidence. The authors and the provenance chips moved into the drawer — they
 * are what you read *after* deciding to look, and on the card they were just
 * texture.
 */
function TopicCard({
  topic,
  index,
  onOpen,
}: {
  topic: TopicSummary;
  index: number;
  onOpen: () => void;
}) {
  return (
    <button
      className="topic"
      onClick={onOpen}
      style={{
        ['--hue' as string]: hueOf(topic.topic_id),
        // Staggered, but capped: past a few hundred milliseconds a "reveal"
        // is just the page being slow.
        animationDelay: `${Math.min(index, 8) * 35}ms`,
      }}
    >
      <span className="topic__name">{topic.label}</span>
      <span className="topic__meta">{metaOf(topic)}</span>
      {topic.preview ? <span className="topic__preview">{topic.preview}</span> : null}
      <span className="topic__go" aria-hidden="true">→</span>
    </button>
  );
}

/** Everything in one topic, over the page rather than on another route. */
function TopicDrawer({ topic, onClose }: { topic: TopicSummary; onClose: () => void }) {
  const posts = useAsync(
    () =>
      callDb('topicPosts', {
        topic_id: topic.topic_id,
        limit: POSTS_PER_TOPIC,
        // The card already knows which posts put the topic there. Passing them
        // saves re-deriving every topic in the archive just to open one, which
        // doubled the cost of a click on a large archive.
        post_ids: topic.post_ids,
      }),
    [topic.topic_id],
  );

  return (
    <div
      className="drawer__scrim"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Posts about ${topic.label}`}
      >
        <header className="drawer__head">
          <div>
            <h2>{topic.label}</h2>
            <p className="faint small">
              {metaOf(topic)}
              {topic.authors.length > 0 ? ` · ${topic.authors.join(', ')}` : ''}
            </p>
          </div>
          <button className="btn btn--icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="drawer__body">
          {posts.loading && !posts.data ? (
            <div className="row">
              <Spinner /> <span className="dim">Loading…</span>
            </div>
          ) : posts.error ? (
            <Banner tone="error">{posts.error}</Banner>
          ) : (
            (posts.data?.rows ?? []).map((post: AnalyzedPost) => (
              <article className="result" key={post.post_id}>
                <div className="post__head">
                  {post.author_url ? (
                    <a
                      className="post__author"
                      href={post.author_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {post.author_name || 'Unknown'}
                    </a>
                  ) : (
                    <span className="post__author">{post.author_name || 'Unknown'}</span>
                  )}
                  {post.source === 'saved' ? <span className="chip chip--saved">★ saved</span> : null}
                </div>
                <PostBody post={post} />
                <PostMeta post={post} />
              </article>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
