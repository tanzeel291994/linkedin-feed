/**
 * The Saved posts page (`/my-items/saved-posts`), shaped from a real screenshot.
 *
 * Differences from the feed that matter, and that this fixture preserves:
 *   - There is no action bar. No react button, no comment button, so no counts
 *     at all — a saved card is author, headline, age, and a truncated body.
 *   - The body is *always* truncated with "…see more". Nothing here is a full
 *     post, which means text captured from this page is shorter than the same
 *     post captured from the feed. The upsert's longest-text-wins rule is what
 *     makes that safe.
 *   - There is a "1st"/"2nd" connection degree beside the author name, the same
 *     shape that broke author detection on social-proof feed cards.
 *   - An overflow "…" control per card, which is a button and must not be read
 *     as prose.
 *
 * Class names are randomised per render for the same reason the feed fixture
 * randomises them: anything that survives two renders is genuinely structural.
 *
 * The names and post text are invented. An earlier draft used the real authors
 * from the screenshot this was modelled on, which would have shipped fabricated
 * quotes attributed to named strangers in a public repository. Keep them
 * fictional.
 */

let counter = 0;
const cls = () => `_${(counter++).toString(16)}${Math.floor(counter * 2654435761) % 0xffffff}`;

export const SAVED_POSTS = [
  {
    urn: 'urn:li:activity:7300000000000000101',
    author: 'Mira Okonkwo',
    profile: 'mira-okonkwo',
    degree: '1st',
    headline: 'ML / AI Engineer | Founder @ a small research lab | Just a gu…',
    age: '1mo',
    text: 'How to use graphs for agent memory\nA hands-on guide using Neo4j and Graphiti 👇',
    media: true,
  },
  {
    urn: 'urn:li:activity:7300000000000000102',
    author: 'Sanjay Raghavan',
    profile: 'sanjay-raghavan',
    degree: '2nd',
    headline: 'AI engineer | Posts on agents + advanced RAG |…',
    age: '4mo',
    text: 'Anthropic wrote about a way to decrease RAG retrieval error rate by 67%.\nIt’s called Contextual Retrieval and it improves RA',
    media: true,
  },
  {
    urn: 'urn:li:activity:7300000000000000103',
    author: 'Arun Kelkar',
    profile: 'arun-kelkar',
    degree: '2nd',
    headline: 'Co-Founder @ a data-science newsletter | 3 Patents | X…',
    age: '1yr',
    text: 'I just built my own reasoning LLM!\n\n(using reinforcement fine-tuning)…',
    media: true,
  },
  {
    urn: 'urn:li:activity:7300000000000000104',
    author: 'Margot Lefevre',
    profile: 'margot-lefevre',
    degree: '2nd',
    headline: 'Head of Post-Training @ a model lab',
    age: '1yr',
    text: '🤗 I partnered with a colleague to teach people how to fine-tune LLMs with GRPO.',
    media: true,
  },
  {
    urn: 'urn:li:activity:7300000000000000105',
    author: 'Anton Bergqvist',
    profile: 'anton-bergqvist',
    degree: '2nd',
    headline: 'PhD in AI, author of 📖 a short book on language…',
    age: '1yr',
    text: "This is my minimalist implementation from scratch of the GRPO reinforcement learning algorithm used to train DeepSeek R1. Here's the link to the code with the",
    media: true,
  },
];

export function renderSavedPost(post) {
  const id = post.urn ?? '';
  return `
    <div role="listitem" class="${cls()}">
      <div class="${cls()}">
        <a href="https://www.linkedin.com/in/${post.profile}/" class="${cls()}">
          <img alt="${post.author}" width="48" height="48" src="#" class="${cls()}">
        </a>
        <div class="${cls()}">
          <a href="https://www.linkedin.com/in/${post.profile}/" class="${cls()}">
            <span class="${cls()}">${post.author}</span>
          </a>
          <span class="${cls()}"> · ${post.degree}</span>
          <div class="${cls()}">${post.headline}</div>
          <div class="${cls()}">${post.age} · <span class="${cls()}">Public</span></div>
        </div>
        <button aria-label="Open options" class="${cls()}">…</button>
      </div>
      <div class="${cls()}">
        ${post.media ? `<img alt="" width="120" height="90" src="#" class="${cls()}">` : ''}
        <div class="${cls()}">
          <span class="${cls()}">${post.text}</span>
          <button class="${cls()}">…see more</button>
        </div>
      </div>
      ${
        id
          ? `<a href="https://www.linkedin.com/feed/update/${id}/" class="${cls()}" aria-label="Open post"></a>`
          : ''
      }
    </div>`;
}

export function renderSavedPage(posts = SAVED_POSTS) {
  return `
    <main class="${cls()}">
      <h1 class="${cls()}">Saved Posts</h1>
      <div role="tablist" class="${cls()}">
        <button role="tab" aria-selected="true" class="${cls()}">All</button>
        <button role="tab" aria-selected="false" class="${cls()}">Articles</button>
      </div>
      <div role="list" class="${cls()}">
        ${posts.map(renderSavedPost).join('\n')}
      </div>
    </main>`;
}
