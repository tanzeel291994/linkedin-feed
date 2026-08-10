# Feed Organizer

**Never lose a LinkedIn post again.** Everything you scroll past is archived to
a database inside your own browser — searchable, deduplicated, and sorted into
topics that come out of your own feed.

No server. No account. Nothing is uploaded, because there is nowhere to upload
it to.

![The Topics page: an archive sorted into topics found in the feed itself](docs/topics.png)

---

## Is this for you?

Probably, if any of these is familiar:

- **You've sent a LinkedIn post to your own DMs** so you could find it later.
- **You opened your saved posts and LinkedIn told you "10+".** Not 47, not 212 —
  it won't even count them. No search. No folders. Two filters: *All*, and
  *Articles*.
- **You remember a great post about something specific** from a few weeks ago and
  have no way to get back to it.
- **You use LinkedIn to learn or to find opportunities** — every fellowship post
  in one place, every post about the thing you're working on in another — and
  the feed actively works against that.
- **You're tired of seeing the same story fourteen times** and want it counted
  once.

It is probably **not** for you if you want something that posts, comments,
connects, or scrolls on your behalf. It does none of that and never will — see
[the non-negotiables](#the-non-negotiables-and-where-they-live-in-the-code).

## What it does

**Archives what you already read.** As you scroll normally, each post is parsed
out of the page and written to a local DuckDB database. Nothing is fetched;
it only ever sees what was already on your screen.

**Organizes itself.** Topics are derived from your own feed — hashtags people
wrote, and phrases that keep recurring across posts. No topic list ships with
the extension. If your feed is full of fellowship posts, *Fellowships* becomes a
bucket, because your feed said so.

**Collapses repeats.** The same story reposted fourteen times is one entry with
a count, not fourteen entries.

**Imports your saved posts.** Open your LinkedIn saved posts, scroll to the
bottom once, and the archive fills immediately — you don't have to wait weeks
for it to accumulate.

![A topic opened, showing every post inside it](docs/topic-open.png)

## Install

**From a release** (no toolchain needed):

1. Download the `.zip` from [Releases](../../releases) and unzip it
2. Go to `chrome://extensions` and turn on **Developer mode**
3. Click **Load unpacked** and pick the unzipped folder

**From source:**

```bash
npm install
npm run build      # → dist/
```

Then load `dist/` as above. `npm run package` produces the release zip.

Open LinkedIn and scroll. The counter in the bottom-right corner shows what is
being read; click it to see the posts and which fields parsed.

## What it will never do

These are structural, not promises — the [non-negotiables
table](#the-non-negotiables-and-where-they-live-in-the-code) says which file
enforces each one.

- **No automation.** It never scrolls, clicks, likes, posts, connects, or
  follows. Every listener is read-only.
- **No fetching.** It reads the DOM your browser already rendered. It does not
  request pages you didn't open.
- **No egress.** There is no backend to send anything to. Your archive lives in
  your browser profile.
- **Never breaks LinkedIn.** Every selector has fallbacks and anything that
  throws is swallowed. A missing headline is acceptable; a broken feed is not.

## Where your data lives

In your browser profile, as a DuckDB database in OPFS. **Settings → Export
everything** writes the whole archive — posts, activity, topics, analyses — as
JSON, and **Delete all data** means it.

Your API key, if you set one, is in `chrome.storage.local` — deliberately never
`chrome.storage.sync`, which would ship it to Google.

## Optional: sorting with a model

**The archive, the search and the topics all work with no model configured.**
Topic extraction is lexical and runs locally. This part is an upgrade, not an
entry fee.

If you turn it on, batches of posts go from *your* browser to *your* account:

| Provider | Cost | Key needed |
|---|---|---|
| **Ollama** (local) | free | no — runs on your machine |
| Anthropic | ~$0.02/day on a Haiku-class model | yes, your own |
| OpenAI | similar | yes, your own |

A default install has no network permission for any of them. Chrome asks the
moment you pick a provider in Settings, and declining leaves everything except
sorting working.

For Ollama, two things have to be true — and both fail with the same
"can't reach Ollama" message even though the server is answering fine.

**1. Ollama must accept the extension's origin.** It returns `403 Forbidden` to
a `chrome-extension://` origin by default:

```bash
OLLAMA_ORIGINS='chrome-extension://*' ollama serve
```

If Ollama runs as a **Homebrew service** rather than from your terminal, that
line does nothing — `brew services` starts it with launchd's environment, and
`KeepAlive` respawns it the instant you kill it, so a manual `ollama serve`
finds the port already taken. Set it on launchd instead:

```bash
launchctl setenv OLLAMA_ORIGINS 'chrome-extension://*'
brew services restart ollama
```

Editing the plist directly does not stick — `brew services` regenerates it.
`launchctl setenv` does not survive a reboot either, so put it in your shell
profile or run Ollama yourself.

To check whether this is your problem, from a terminal:

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'Origin: chrome-extension://test' http://127.0.0.1:11434/api/tags
# 200 = fine.  403 = OLLAMA_ORIGINS is not set.
```

**2. The extension must have been granted network access to it.** Model
providers are optional permissions, so a fresh install has none. Pick Ollama in
the Provider dropdown and accept the browser prompt.

Then **Settings → Test connection** lists the models you actually have.
`qwen2.5:7b` is a good default; smaller models tend not to cluster well.

---
## How it works

```
LinkedIn tab
  └── content script — MutationObserver over the feed
        └── parses each rendered card → Post
              └── service worker (router + durable capture queue)
                    └── offscreen document ── DuckDB-WASM ── OPFS
                          ├── posts          (append-only archive)
                          ├── activity       (your likes/comments/dwell)
                          ├── buckets
                          └── post_analysis  (bucket, cluster, 3 scores)
Extension pages
  ├── Topics   — the front door: buckets found in your own feed
  ├── Digest   — a day at a time, deduplicated and ranked
  ├── Archive  — search across everything ever captured
  └── Settings — provider, capture controls, profile.md editor, export/wipe
```

**Why the offscreen document.** An MV3 service worker cannot spawn a Web
Worker, which DuckDB-WASM requires, and OPFS sync access handles are exclusive —
only one context may hold the database open. So the offscreen document owns
DuckDB and everything else talks to it through the service worker.

**Why the capture queue.** The service worker can be torn down at any moment.
Captures land in `chrome.storage.local` first and are only cleared once the
database confirms the write, so a worker restart mid-scroll costs nothing.
Delivery is at-least-once; every write is an idempotent upsert.

**Cost.** Posts are excerpted to ~600 characters and batched 30 at a time, with
rationales capped at a phrase. On a Haiku-class model a normal day
(100–200 posts) lands well under $0.05. The real figure is shown after each
pass — it is an estimate, presented as one.

---

## The non-negotiables, and where they live in the code

| Principle | Enforced by |
|---|---|
| Passive capture only — no automation | `src/content/index.ts`: read-only `passive` listeners, no synthetic events, nothing that scrolls or clicks |
| Never break LinkedIn | `src/content/selectors.ts` isolates every selector with fallbacks; `attempt()` in `src/common/log.ts` swallows anything that throws; the only thing drawn on the page is a closed-shadow-root pill (`src/content/hud.ts`) |
| Local-first, zero egress | No backend exists. `src/common/settings.ts` uses `chrome.storage.local`, never `sync`, so keys and profile never reach Google |
| Bring your own key | `src/llm/anthropic.ts` calls the user's account directly from the browser; `src/llm/ollama.ts` needs no key at all |
| Transparent personalization | `profile.md` is user-editable text; `src/llm/profile.ts` only ever proposes |

---

## Development

```bash
npm run dev         # rebuild dist/ on change
npm run typecheck
npm test            # unit tests (vitest + happy-dom)
npm run test:e2e    # storage engine in a real Chrome, twice, across a restart
npm run test:sdk    # Anthropic SDK works in a browser bundle
npm run test:hud    # capture indicator renders without disturbing the page
npm run test:ollama # live check against your own Ollama server (skips if absent)
npm run preview     # render the built pages against canned data → preview/*.png
```

`npm run preview -- --serve` leaves a server up so you can click through the
pages without reloading the extension.

### What the tests cover

- **Unit (212)** — the DOM parser against LinkedIn-shaped fixtures, content
  hashing and dedup, count parsing, day bucketing, cluster building,
  cross-batch cluster reconciliation, the over-clustering guard, the Ollama
  request/response contract, `profile.md` parsing and interest matching, the
  saved-posts surface, topic extraction and its quality guards, and permalink
  extraction across every URL shape LinkedIn actually produces.
- **End-to-end (48)** — the *shipping* `duck.ts` and `dao.ts` running in real
  Chrome against a real OPFS-backed DuckDB: schema and migrations, upsert
  semantics, search escaping and AND-semantics, digest shaping, and — the point
  of the exercise — that the archive survives a full browser restart. Also the
  permalink backfill and the merge that folds a post's old link-less row into
  the one that has since gained a URL — both SQL, and so unreachable from a unit
  test.
- **Screenshots** — `npm run preview` renders every page in light and dark
  against canned data, which catches "React didn't mount" and "the stylesheet
  404'd" instantly.

### Known gaps

- **`chrome.offscreen` and the service-worker router are not covered by
  automated tests.** Chrome 137+ refuses to load unpacked extensions under
  automation (verified on Chrome 150: `--load-extension`, the CDP
  `Extensions.loadUnpacked` path, headless and headed all fail), so those layers
  rest on types and review. `npm run build:test` emits a `dist-test/` whose
  content script also matches `localhost`, for driving capture against a local
  fixture page by hand if you have a Chrome that still allows it.
- **DuckDB-WASM is pinned exactly to `1.33.1-dev64.0`.** On `dev57` an
  `opfs://` database is created but every write silently lands nowhere — the
  file stays 0 bytes and the archive is empty after restart.
  `tests/e2e/probe.mjs` reproduces the difference in about forty lines; run it
  before changing the pin.
- **`src/common/taste.ts` is currently unused.** It parses `profile.md` into
  interests and anti-interests and matches a topic against them by stem overlap,
  locally, with no key and no request. It was written for the knowledge graph,
  which has been removed; it is kept because the topic work needs exactly this
  for ranking, and it carries its own tests.
- **The feed is server-driven UI, so class names are unusable.** A structure
  report from the live site showed `data-sdui-screen =
  com.linkedin.sdui.flagshipnav.feed.MainFeed`, zero `data-urn`/`data-id`/
  `article`, exactly one `main [role="list"]`, and class names that are build
  hashes (`_620c85ec`, `c698a394`). Selectors therefore key on **ARIA roles and
  `componentkey`**, and `parse.ts` carries **structural fallbacks** that read a
  card by shape rather than by name: the author is the first profile link, the
  body is the largest control-free text block, the counts come from
  `aria-label`. `tests/sdui.test.ts` runs against a fixture whose class names are
  **randomised on every render**, so anything that passes cannot be leaning on a
  class. Legacy class selectors are kept last, for surfaces still serving the
  old markup.
- **Search is `ILIKE`-based, not a real full-text index.** DuckDB's `fts`
  extension has to be downloaded at runtime, which MV3 forbids. A scan is fine
  for a personal archive; it would not be for a large one.
- **The OpenAI backend takes whatever model id you type.** Only the Anthropic
  and Ollama paths are exercised in anger.
- **The over-clustering guard is lexical, not semantic.** It splits posts that
  share almost no vocabulary with the story they were assigned to, which stops a
  weak model collapsing the whole digest into one entry. It cannot catch two
  posts that read alike but mean different things, and it errs towards splitting
  — a story wrongly split is visible to the reader, a digest wrongly merged is
  not.

---

## License

[MIT](LICENSE). Use it, fork it, ship it.
