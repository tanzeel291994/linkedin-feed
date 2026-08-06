/**
 * A LinkedIn that has drifted away from every selector this project knows.
 *
 * Modelled on a real diagnostic report from the live site: no `data-urn`, no
 * `data-id`, none of the `feed-shared-*` or `update-components-*` class names —
 * but the accessibility attributes on the action buttons are intact, and there
 * are still profile links. That combination is what the structural collector is
 * supposed to work from.
 *
 * The point of this fixture is that it is deliberately *not* built to match
 * `selectors.ts`. A test that passes against markup the project also authored
 * proves the parser; only markup like this proves the reconnaissance.
 */

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Obfuscated-looking class names, as a real build would emit. */
const CARD = 'Kjhgfd sTgHnq relative';
const BODY = 'wQmZpL break-words';
const ACTOR = 'PpLmNb flex';

export function renderDriftedPost({ author, headline = '', text = '', reactions = 128, profile }) {
  return `
<div class="${CARD}">
  <div class="${ACTOR}">
    <a href="https://www.linkedin.com/in/${esc(profile)}/?trk=feed" class="AaBbCc">
      <span aria-hidden="true">${esc(author)}</span>
    </a>
    <a href="https://www.linkedin.com/in/${esc(profile)}/?trk=feed-actor" class="DdEeFf">
      <span class="GgHhIi">${esc(headline)}</span>
    </a>
  </div>
  <div class="${BODY}"><span dir="ltr">${esc(text).replace(/\n/g, '<br>')}</span></div>
  <div class="XxYyZz">
    <button aria-label="${reactions} reactions" class="MmNnOo"><span>${reactions}</span></button>
    <button aria-label="12 comments" class="PpQqRr">12 comments</button>
  </div>
  <div class="SsTtUu">
    <button aria-label="React Like" class="VvWwXx">Like</button>
    <button aria-label="Comment" class="YyZzAa">Comment</button>
    <button aria-label="Repost" class="BbCcDd">Repost</button>
  </div>
</div>`;
}

export function renderDriftedFeed(count = 8) {
  const posts = Array.from({ length: count }, (_, i) =>
    renderDriftedPost({
      author: `Person ${i}`,
      headline: `Job title ${i} at Company ${i}`,
      text: `Post body number ${i}. Some sentences about a topic that matters to somebody.`,
      reactions: 100 + i,
      profile: `person-${i}`,
    }),
  ).join('\n');

  return `<main class="EfGhIj">
  <div class="KlMnOp scaffoldish">
    ${posts}
  </div>
</main>`;
}
