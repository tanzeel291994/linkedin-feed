/**
 * A synthetic LinkedIn feed, shaped like the real thing.
 *
 * Mirrors the structural quirks the parser has to survive: screen-reader
 * duplicate spans, `<br>`-delimited paragraphs, abbreviated counts in the text
 * with exact counts in aria-label, repost headers, and the "…see more"
 * truncation marker.
 *
 * Plain JS with a .d.ts beside it so both the vitest suite and the E2E runner
 * can use it without a build step.
 */

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** A span rendered twice, as LinkedIn does for accessibility. */
const dual = (text) =>
  `<span dir="ltr"><span aria-hidden="true">${esc(text)}</span><span class="visually-hidden">${esc(text)}</span></span>`;

export function renderPost(post) {
  const {
    urn,
    author,
    headline = '',
    profile = 'alice-example',
    text = '',
    age = '2d',
    reactions = null,
    comments = null,
    media = false,
    repostedBy = '',
    liked = false,
  } = post;

  const body = esc(text).replace(/\n/g, '<br>');

  return `
<div class="feed-shared-update-v2 relative" data-urn="${esc(urn)}" data-id="${esc(urn)}">
  ${
    repostedBy
      ? `<div class="update-components-header update-components-header__text-view"><span>${esc(repostedBy)} reposted this</span></div>`
      : ''
  }
  <div class="update-components-actor">
    <div class="update-components-actor__container">
      <a class="update-components-actor__meta-link" href="https://www.linkedin.com/in/${esc(profile)}/?trk=feed">
        <span class="update-components-actor__title">${dual(author)}</span>
        <span class="update-components-actor__description">${dual(headline)}</span>
        <span class="update-components-actor__sub-description"><span aria-hidden="true">${esc(age)} • Edited</span></span>
      </a>
    </div>
  </div>
  <div class="update-components-text relative update-components-update-v2__commentary">
    <span class="break-words"><span dir="ltr">${body}</span></span>
  </div>
  ${media ? '<div class="update-components-image"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=" /></div>' : ''}
  <div class="social-details-social-counts">
    ${
      reactions !== null
        ? `<span class="social-details-social-counts__reactions-count" aria-label="${reactions} reactions">${abbreviate(reactions)}</span>`
        : ''
    }
    ${
      comments !== null
        ? `<li class="social-details-social-counts__comments"><button aria-label="${comments} comments">${abbreviate(comments)} comments</button></li>`
        : ''
    }
  </div>
  <div class="feed-shared-social-action-bar">
    <button class="react-button__trigger" aria-label="React Like" aria-pressed="${liked ? 'true' : 'false'}">Like</button>
    <button class="comments-comment-box__submit-button" type="button">Post comment</button>
  </div>
  <form class="comments-comment-box">
    <div class="ql-editor" contenteditable="true" role="textbox"></div>
  </form>
</div>`;
}

function abbreviate(n) {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

export function renderFeed(posts) {
  return `<main class="scaffold-layout__main">
  <div class="scaffold-finite-scroll__content">
    ${posts.map(renderPost).join('\n')}
  </div>
</main>`;
}

/**
 * A feed that exercises the interesting cases: an original and two echoes of the
 * same story, a piece of engagement bait, a post already liked, and one with no
 * URN at all (so the content-hash fallback gets used).
 */
export const SAMPLE_POSTS = [
  {
    urn: 'urn:li:activity:7000000000000000001',
    author: 'Alice Example',
    headline: 'Staff Engineer at Contoso',
    profile: 'alice-example',
    text: 'We migrated 40TB from Postgres to ClickHouse over six weeks.\n\nThree things that bit us:\n1. Nullable columns cost more than we expected\n2. Materialised views need an explicit ORDER BY\n3. Backfill throughput plateaued at 180MB/s\n\nFull writeup: https://example.com/clickhouse-migration',
    age: '3h',
    reactions: 1234,
    comments: 88,
    media: false,
  },
  {
    urn: 'urn:li:activity:7000000000000000002',
    author: 'Bob Reposter',
    headline: 'Engineering Manager',
    profile: 'bob-reposter',
    text: 'Great writeup from Alice on the ClickHouse migration. Worth a read.',
    age: '2h',
    reactions: 12,
    comments: 1,
    repostedBy: 'Bob Reposter',
  },
  {
    urn: 'urn:li:activity:7000000000000000003',
    author: 'Carol Commentator',
    headline: 'Founder | Speaker | Ex-BigCo',
    profile: 'carol-c',
    text: 'Agree?\n\n99% of engineers will ignore this.\n\nThe 1% who do not will win.\n\nComment "GROWTH" and I will send you my free guide.',
    age: '5h',
    reactions: 4200,
    comments: 610,
    liked: false,
  },
  {
    urn: 'urn:li:activity:7000000000000000004',
    author: 'Dan Duplicate',
    headline: 'Data Platform Lead',
    profile: 'dan-d',
    text: 'Alice Example just published a great breakdown of moving 40TB from Postgres to ClickHouse. The bit about materialised views needing explicit ORDER BY caught me out last year too.',
    age: '1h',
    reactions: 45,
    comments: 3,
  },
  {
    // No URN: the parser must fall back to a content hash for identity.
    urn: '',
    author: 'Erin NoUrn',
    headline: 'Researcher',
    profile: 'erin-n',
    text: 'A short note with no activity URN in the markup.',
    age: '20m',
    reactions: 3,
    comments: null,
    liked: true,
  },
];

export function renderSampleFeed() {
  return renderFeed(SAMPLE_POSTS);
}
