import { useState, type ReactNode } from 'react';
import type { AnalyzedPost, Cluster } from '@/common/types';
import { formatRelative } from '@/common/time';
import { truncate } from '@/common/text';

export type PageId = 'topics' | 'digest' | 'archive' | 'settings';

const PAGES: { id: PageId; label: string; href: string }[] = [
  { id: 'topics', label: 'Topics', href: '../topics/index.html' },
  { id: 'digest', label: 'Digest', href: '../digest/index.html' },
  { id: 'archive', label: 'Archive', href: '../archive/index.html' },
  { id: 'settings', label: 'Settings', href: '../settings/index.html' },
];

export function Nav({ active, children }: { active: PageId; children?: ReactNode }) {
  return (
    <nav className="nav">
      <a className="nav__brand" href="../topics/index.html">
        <img src="../../icons/icon48.png" alt="" />
        Feed Organizer
      </a>
      {PAGES.map((page) => (
        <a
          key={page.id}
          className={`nav__link${page.id === active ? ' nav__link--active' : ''}`}
          href={page.href}
        >
          {page.label}
        </a>
      ))}
      <div className="nav__spacer" />
      {children}
    </nav>
  );
}

export function Banner({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warn' | 'error';
  children: ReactNode;
}) {
  return <div className={`banner banner--${tone}`}>{children}</div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

function toneFor(score: number): string {
  if (score >= 8) return 'pill--good';
  if (score >= 5) return 'pill--warn';
  return 'pill--bad';
}

export function ScorePills({ post }: { post: AnalyzedPost }) {
  const a = post.analysis;
  if (!a) return <span className="pill">unsorted</span>;
  return (
    <span className="scores">
      <span className={`pill ${toneFor(a.usefulness)}`} title="Usefulness to you, 1–10">
        useful {a.usefulness}
      </span>
      <span className={`pill ${toneFor(a.authenticity)}`} title="Reads as genuine, 1–10">
        real {a.authenticity}
      </span>
      <span className={`pill ${toneFor(a.uniqueness)}`} title="Distinct contribution, 1–10">
        new {a.uniqueness}
      </span>
    </span>
  );
}

/**
 * Where to send someone who wants the original.
 *
 * A permalink when we captured one. When we did not — the server-driven feed
 * often exposes no URN at all — LinkedIn's own content search on the post's
 * opening words, which finds it most of the time. Rendering nothing was the
 * worst option: an archive whose whole promise is "find it again" cannot show a
 * post with no way back to it, and a missing link looked identical to a post
 * that simply had none.
 */
export function originLink(post: AnalyzedPost): { href: string; label: string } | null {
  if (post.post_url) return { href: post.post_url, label: 'open on LinkedIn' };

  const words = post.text.split(/\s+/).filter(Boolean).slice(0, 12).join(' ');
  if (words.length < 12) return null;
  const query = encodeURIComponent(words.slice(0, 180));
  return {
    href: `https://www.linkedin.com/search/results/content/?keywords=${query}`,
    label: 'find on LinkedIn',
  };
}

/** "1 reaction", not "1 reactions". */
function plural(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

function engagement(post: AnalyzedPost): string[] {
  const bits: string[] = [];
  if (post.reactions !== null) bits.push(plural(post.reactions, 'reaction'));
  if (post.comments_count !== null) bits.push(plural(post.comments_count, 'comment'));
  return bits;
}

export function PostBody({ post, expandable = true }: { post: AnalyzedPost; expandable?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const long = post.text.length > 480;
  const clamped = expandable && long && !expanded;

  return (
    <>
      <p className={`post__text${clamped ? ' post__text--clamped' : ''}`}>{post.text}</p>
      {expandable && long ? (
        <button className="ghost small" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </>
  );
}

export function PostHeader({ post }: { post: AnalyzedPost }) {
  return (
    <div className="post__head">
      {post.author_url ? (
        <a className="post__author" href={post.author_url} target="_blank" rel="noreferrer">
          {post.author_name || 'Unknown'}
        </a>
      ) : (
        <span className="post__author">{post.author_name || 'Unknown'}</span>
      )}
      {post.author_headline ? (
        <span className="post__headline">{truncate(post.author_headline, 90)}</span>
      ) : null}
      <ScorePills post={post} />
    </div>
  );
}

export function PostMeta({ post }: { post: AnalyzedPost }) {
  return (
    <div className="post__meta">
      <span>seen {formatRelative(post.first_seen_at)}</span>
      {post.posted_at_text ? <span>posted {post.posted_at_text}</span> : null}
      {engagement(post).map((bit) => (
        <span key={bit}>{bit}</span>
      ))}
      {post.is_repost ? <span>repost by {post.reposted_by || 'someone'}</span> : null}
      {post.links.length > 0 ? <span>{plural(post.links.length, 'link')}</span> : null}
      <OriginLink post={post} />
    </div>
  );
}

export function OriginLink({ post }: { post: AnalyzedPost }) {
  const origin = originLink(post);
  if (!origin) return null;
  return (
    <a
      href={origin.href}
      target="_blank"
      rel="noreferrer"
      // Says which of the two it is, so "find" is never mistaken for "open".
      title={
        post.post_url
          ? 'Opens the original post'
          : 'No permalink was captured for this post — searches LinkedIn for its opening words'
      }
    >
      {origin.label}
    </a>
  );
}

export function ClaimFlags({ post }: { post: AnalyzedPost }) {
  const claims = post.analysis?.claim_flags ?? [];
  if (claims.length === 0) return null;
  return (
    <div className="claims">
      <strong>Worth checking before you repeat it:</strong>
      <ul>
        {claims.map((claim) => (
          <li key={claim}>{claim}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One story: the best post plus the echoes collapsed behind a toggle. Collapsing
 * rather than hiding is deliberate — the duplicate count is itself information
 * about the feed.
 */
export function ClusterCard({ cluster, muted }: { cluster: Cluster; muted?: boolean }) {
  const [showDupes, setShowDupes] = useState(false);
  const post = cluster.representative;

  return (
    <article className={`cluster${muted ? ' cluster--muted' : ''}`}>
      <PostHeader post={post} />
      <PostBody post={post} />
      {post.analysis?.rationale ? <div className="rationale">{post.analysis.rationale}</div> : null}
      <ClaimFlags post={post} />
      <PostMeta post={post} />

      {cluster.duplicates.length > 0 ? (
        <div className="dupes">
          <button className="dupes__toggle" onClick={() => setShowDupes((v) => !v)}>
            {showDupes ? '▾' : '▸'} {cluster.duplicates.length} more{' '}
            {cluster.duplicates.length === 1 ? 'post tells' : 'posts tell'} this same story
          </button>
          {showDupes ? (
            <ul className="dupes__list">
              {cluster.duplicates.map((dupe) => (
                <li key={dupe.post_id}>
                  <strong>{dupe.author_name || 'Unknown'}</strong>
                  {dupe.is_repost ? ' (repost)' : ''} — {truncate(dupe.text, 160)}{' '}
                  <OriginLink post={dupe} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function ResultRow({ post }: { post: AnalyzedPost }) {
  return (
    <div className="result">
      <PostHeader post={post} />
      {post.bucket_label ? <span className="tag">{post.bucket_label}</span> : null}
      <PostBody post={post} />
      {post.analysis?.rationale ? <div className="rationale">{post.analysis.rationale}</div> : null}
      <PostMeta post={post} />
    </div>
  );
}
