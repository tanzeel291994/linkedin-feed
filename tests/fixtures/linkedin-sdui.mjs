/**
 * LinkedIn's server-driven-UI feed, reproduced from a real structure report.
 *
 * The report that this is modelled on showed:
 *   - `data-sdui-screen = com.linkedin.sdui.flagshipnav.feed.MainFeed`
 *   - zero `data-urn`, `data-id`, `data-view-name`, `article`, `[role="article"]`
 *   - exactly one `main [role="list"]`
 *   - class names that are build hashes: `_620c85ec`, `c698a394`, `b0ef9bb7`
 *   - `componentkey` attributes on interactive nodes, whose *values* the report
 *     did not reveal
 *
 * Hashed class names change on every deploy, so any fixture that let the parser
 * lean on them would be lying. Every class here is therefore a fresh random
 * hash per render — if a selector matches this fixture by class, it is a bug in
 * the selector, not a feature of the test.
 *
 * The `componentkey` values are deliberately opaque for the same reason. The
 * real report showed the attribute exists but not what it contains, so handing
 * the parser `componentkey="${hash()}"` would be inventing semantics and then
 * testing against the invention. Everything here must be readable from shape
 * alone.
 */

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let counter = 0;
/** A build-hash-looking class, different on every call. */
function hash() {
  counter += 1;
  const n = (counter * 2654435761) % 0xffffffff;
  return `_${n.toString(16).padStart(8, '0').slice(0, 8)}`;
}

/** Two or three hashed classes, as the real markup carries. */
const cls = (n = 3) =>
  Array.from({ length: n }, hash).join(' ');

export function renderSduiPost(post) {
  const {
  author,
  headline = '',
  text = '',
  profile = 'someone',
  reactions = 19,
  comments = 4,
  age = '3h',
  media = false,
  repostedBy = '',
  liked = false,
  urn = '',
  } = post;
  const body = esc(text).replace(/\n/g, '<br>');
  return `
<div role="listitem" class="${cls()}" data-display-contents="true">
  <div class="${cls()}" componentkey="${hash()}">
    ${
      repostedBy
        ? `<div class="${cls(2)}"><span>${esc(repostedBy)} reposted this</span></div>`
        : ''
    }
    <div class="${cls()}" componentkey="${hash()}">
      <!--
        The avatar link comes first and carries no text — only an image whose
        alt is the author's name. Taking the first profile link's textContent
        therefore yields an empty author, which is exactly what the live site
        produced.
      -->
      <a href="https://www.linkedin.com/in/${esc(profile)}/" class="${cls(2)}" aria-label="View ${esc(author)}’s profile">
        <img class="${cls(1)}" width="48" height="48" alt="${esc(author)}" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=" />
      </a>
      <a href="https://www.linkedin.com/in/${esc(profile)}/" class="${cls(2)}">
        <span class="${cls(1)}">${esc(author)}</span>
      </a>
      <p class="${cls(1)}">${esc(headline)}</p>
      <span class="${cls(1)}">${esc(age)}</span>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <span class="${cls(1)}" dir="ltr">${body}</span>
      ${(post.hashtags ?? []).map((h) => `<a href="https://www.linkedin.com/feed/hashtag/?keywords=${esc(h)}" class="${cls(1)}">#${esc(h)}</a>`).join(' ')}
      ${(post.mentions ?? []).map((m) => `<a href="https://www.linkedin.com/search/results/all/?keywords=${esc(m)}" class="${cls(1)}">${esc(m)}</a>`).join(' ')}
    </div>
    ${media ? `<div class="${cls()}" componentkey="${hash()}"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=" /></div>` : ''}
    ${urn ? `<div class="${cls(1)}"><a href="https://www.linkedin.com/feed/update/${esc(urn)}/" aria-label="Copy link to post">link</a></div>` : ''}
    <div class="${cls()}">
      <!--
        The total lives on the button's aria-label. The spans inside are
        per-reaction-type icon counts, so reading the first span gives a
        misleadingly small number — the live site reported "1 reactions".
      -->
      <button aria-label="${reactions} reactions" class="${cls(2)}">
        <span class="${cls(1)}">1</span><span class="${cls(1)}">2</span>
      </button>
      <button aria-label="${comments} comments" class="${cls(2)}"><span>${comments}</span></button>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <button aria-label="React Like" aria-pressed="${liked ? 'true' : 'false'}" class="${cls(2)}">Like</button>
      <button aria-label="Comment" class="${cls(2)}">Comment</button>
      <button aria-label="Repost" class="${cls(2)}">Repost</button>
    </div>
  </div>
</div>`;
}

export const SDUI_POSTS = [
  {
    urn: 'urn:li:activity:7300000000000000001',
    author: 'Alice Example',
    headline: 'Staff Engineer at Contoso',
    profile: 'alice-example',
    text: 'We migrated 40TB from Postgres to ClickHouse over six weeks.\n\nThree things that bit us:\n1. Nullable columns cost more than we expected\n2. Materialised views need an explicit ORDER BY\n3. Backfill throughput plateaued at 180MB/s',
    reactions: 1234,
    comments: 88,
    age: '3h',
    hashtags: ['BuildInPublic', 'RaspberryPi'],
    mentions: ['Someone Mentioned'],
  },
  {
    urn: 'urn:li:activity:7300000000000000002',
    author: 'Bob Reposter',
    headline: 'Engineering Manager',
    profile: 'bob-reposter',
    text: 'Great writeup from Alice on the ClickHouse migration. Worth a read.',
    reactions: 12,
    comments: 1,
    age: '2h',
    repostedBy: 'Bob Reposter',
  },
  {
    urn: 'urn:li:activity:7300000000000000003',
    author: 'Carol Commentator',
    headline: 'Founder | Speaker | Ex-BigCo',
    profile: 'carol-c',
    text: 'Agree?\n\n99% of engineers will ignore this.\n\nComment "GROWTH" and I will send you my free guide.',
    reactions: 4200,
    comments: 610,
    age: '5h',
  },
  {
    // No permalink anywhere: identity must fall back to a content hash.
    urn: '',
    author: 'Erin NoUrn',
    headline: 'Researcher',
    profile: 'erin-n',
    text: 'A short note with no permalink in the markup.',
    reactions: 3,
    comments: 0,
    age: '20m',
    liked: true,
  },
  {
    urn: 'urn:li:activity:7300000000000000005',
    author: 'Frank Photo',
    headline: 'Designer',
    profile: 'frank-p',
    text: '',
    reactions: 55,
    comments: 2,
    age: '1h',
    media: true,
  },
];

export function renderSduiFeed(posts = SDUI_POSTS) {
  return `<div data-sdui-screen="com.linkedin.sdui.flagshipnav.feed.MainFeed">
  <main class="${cls(2)}">
    <div role="list" class="${cls(2)}">
      ${posts.map(renderSduiPost).join('\n')}
    </div>
  </main>
</div>`;
}

/**
 * A social-proof card: someone in your network liked or commented on a post by
 * someone else, so LinkedIn shows you their post wrapped in a header naming the
 * connection.
 *
 * Two traps live here, both observed on the live feed:
 *   - The *first* profile link belongs to the connection, not the author.
 *   - The actor block (name, connection degree, headline, timestamp) is often
 *     longer than the post body, so "largest text block" picks the metadata.
 */
export function renderSocialProofPost({
  connection = 'Naiyarah Hussain',
  verb = 'likes this',
  author = 'Anitha Senthilnathan',
  degree = '2nd',
  headline = 'AI & Cloud Solutions Architect | Azure OpenAI, SAP & Agentic AI | AWS Community Builder | Speaker | AWS, 2x GCP, 3x Azure & TOGAF® 10 Certified',
  age = '4d • Edited •',
  text = 'Short body.',
  profile = 'anitha-s',
  reactions = 144,
  comments = 0,
} = {}) {
  return `
<div role="listitem" class="${cls()}">
  <div class="${cls()}" componentkey="${hash()}">
    <div class="${cls(2)}">
      <a href="https://www.linkedin.com/in/naiyarah/" class="${cls(1)}">${esc(connection)}</a>
      <span class="${cls(1)}"> ${esc(verb)}</span>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <a href="https://www.linkedin.com/in/${esc(profile)}/" class="${cls(1)}" aria-label="View ${esc(author)}’s profile">
        <img class="${cls(1)}" width="48" height="48" alt="${esc(author)}" src="#" />
      </a>
      <a href="https://www.linkedin.com/in/${esc(profile)}/" class="${cls(1)}"><span>${esc(author)}</span></a>
      <span class="${cls(1)}"> • ${esc(degree)}</span>
      <p class="${cls(1)}">${esc(headline)}</p>
      <span class="${cls(1)}">${esc(age)}</span>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <span class="${cls(1)}" dir="ltr">${esc(text).replace(/\n/g, '<br>')}</span>
    </div>
    <div class="${cls()}">
      <button aria-label="${reactions} reactions" class="${cls(1)}"><span>1</span></button>
      <button aria-label="${comments} comments" class="${cls(1)}"><span>${comments}</span></button>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <button aria-label="React Like" aria-pressed="false" class="${cls(1)}">Like</button>
      <button aria-label="Comment" class="${cls(1)}">Comment</button>
      <button aria-label="Repost" class="${cls(1)}">Repost</button>
    </div>
  </div>
</div>`;
}

export function renderSocialProofFeed(overrides = {}) {
  return `<div data-sdui-screen="com.linkedin.sdui.flagshipnav.feed.MainFeed">
  <main class="${cls(2)}"><div role="list" class="${cls(2)}">
    ${renderSocialProofPost(overrides)}
  </div></main>
</div>`;
}

/**
 * A "From your activity" card carrying a shared document.
 *
 * Three traps, all observed live:
 *   - The truncated body has a **"…more" button inside it**, so excluding any
 *     element containing a button throws the post text away.
 *   - The byline carries a **Follow button**, for the same reason.
 *   - The action bar's Comment button is labelled just "Comment" with no
 *     number, while the real count sits on a separate element — matching the
 *     first "comment"-ish button yields the wrong answer.
 */
export function renderActivityPost({
  author = 'DAIR.AI',
  age = '2d',
  text = 'New research from NVIDIA.\n\nThey just dropped a PyTorch-native training framework for agentic RL.',
  reactions = 431,
  comments = 8,
  reposts = 51,
  profile = 'dair-ai',
  documentTitle = 'Molt: A Scalable PyTorch-Native Training Framework for Agentic Reinforcement Learning',
} = {}) {
  return `
<div role="listitem" class="${cls()}">
  <div class="${cls()}" componentkey="${hash()}">
    <div class="${cls(2)}"><span>From your activity</span></div>
    <div class="${cls()}" componentkey="${hash()}">
      <a href="https://www.linkedin.com/company/${esc(profile)}/" class="${cls(1)}" aria-label="View ${esc(author)}’s page">
        <img class="${cls(1)}" width="48" height="48" alt="${esc(author)}" src="#" />
      </a>
      <a href="https://www.linkedin.com/company/${esc(profile)}/" class="${cls(1)}"><span>${esc(author)}</span></a>
      <span class="${cls(1)}">${esc(age)} • </span>
      <button class="${cls(1)}" aria-label="Follow ${esc(author)}">+ Follow</button>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <!--
        The truncation control sits *inside* the text span, so no single element
        holds the body without also holding a button. Excluding any
        button-containing element therefore leaves no candidate at all, and the
        post is captured with empty text — exactly what the live card did.
      -->
      <span class="${cls(1)}" dir="ltr">${esc(text).replace(/\n/g, '<br>')}<button class="${cls(1)}" aria-label="see more">…more</button></span>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <img class="${cls(1)}" alt="${esc(documentTitle)}" src="#" />
    </div>
    <!-- A composer prompt, labelled with a zero count. -->
    <div class="${cls()}" componentkey="${hash()}">
      <button class="${cls(1)}" aria-label="0 comments on your activity">Add a comment</button>
    </div>
    <div class="${cls()}">
      <button aria-label="${reactions} reactions" class="${cls(1)}"><span>${reactions}</span></button>
      <button aria-label="${comments} comments" class="${cls(1)}"><span>${comments}</span></button>
      <button aria-label="${reposts} reposts" class="${cls(1)}"><span>${reposts}</span></button>
    </div>
    <div class="${cls()}" componentkey="${hash()}">
      <button aria-label="React Like" aria-pressed="false" class="${cls(1)}">Like</button>
      <button aria-label="Comment" class="${cls(1)}">Comment</button>
      <button aria-label="Repost" class="${cls(1)}">Repost</button>
      <button aria-label="Send" class="${cls(1)}">Send</button>
    </div>
  </div>
</div>`;
}

export function renderActivityFeed(overrides = {}) {
  return `<div data-sdui-screen="com.linkedin.sdui.flagshipnav.feed.MainFeed">
  <main class="${cls(2)}"><div role="list" class="${cls(2)}">
    ${renderActivityPost(overrides)}
  </div></main>
</div>`;
}
