# Feed Organizer

A Chrome extension that turns a noisy LinkedIn feed into an organized daily
digest: bucketed by topic, deduplicated into stories, scored against a taste
profile you wrote yourself, and archived so nothing you've seen is lost.

Everything runs in your browser. There is no server, no account, and no
telemetry. The only network call the extension ever makes is from your machine
to your own LLM account, with your own key.

---

## Install

```bash
npm install
npm run build
```

Then in Chrome:

1. Open **chrome://extensions**
2. Turn on **Developer mode** (toggle, top right)
3. Click **Load unpacked**
4. Select the **`dist`** folder — the whole folder, not a file inside it
5. Pin "Feed Organizer" from the puzzle-piece menu so the toolbar button is visible

The Settings page opens automatically on first install. Paste an Anthropic or
OpenAI API key there. Capture works immediately without one; sorting needs it.

### Seeing it work while you browse

Capture is deliberately invisible to the page's own machinery, so there are two
deliberate signals instead:

- **A counter in the bottom-right corner of LinkedIn.** It fades to
  near-transparent when idle and brightens on each capture. **Click it** and it
  expands into a live panel showing the posts just read — author, snippet, and
  the fields pulled off each one (reactions, comments, links, media, repost),
  plus **Open digest** and **Pause** buttons. A post that only partly parsed
  gets an amber `read 2/4 fields` tag, which turns silent selector drift into
  something you notice while scrolling rather than a quietly thinner archive
  weeks later. Turn it off in Settings → Capture.
- **A badge on the toolbar icon** with the number of posts archived today. It
  shows `❚❚` when capture is paused. This one needs no page changes at all.

Then click the toolbar button for the digest. It lands on yesterday by default —
switch the day selector to **Today** to see what was just captured.

**If it finds nothing**, the panel says so instead of staying silent: after
~8 seconds on a feed page with zero posts read, it opens itself and lists which
selector families missed and how many candidates each tried. It also runs a
structural survey of the page — every `data-*` attribute present, the ranked
post-card candidates, and a structure-only skeleton of the best one — and sends
that to **Settings → Capture diagnostics**, where it can be read and copied
without opening DevTools.

That turns LinkedIn's markup drifting — a silent failure that otherwise shows up
weeks later as an empty archive — into something specific enough to fix.

> The content script's `__feedOrganizer` helpers live in the extension's
> **isolated world**, so they are not visible from the DevTools console unless
> you switch the context dropdown (next to the Filter box) from `top` to
> *Feed Organizer*. Settings → Capture diagnostics avoids the issue entirely,
> and is the supported path.

The panel lives in a *closed shadow root* with its styles installed as a
constructed stylesheet, so LinkedIn's CSS can't reach into it, its CSS can't
leak out, and a page CSP that forbids inline styles can't stop it painting.
`npm run test:hud` asserts all of that against a hostile fixture page — it also
drives the expand-by-click the way a user would, since a closed root can't be
reached any other way.

After any `npm run build`, press the **reload** ↻ icon on the extension card in
chrome://extensions to pick up the new code.

> **Already had LinkedIn open?** Chrome only injects content scripts when a page
> loads, so tabs opened before an install or reload aren't being watched. The
> service worker sweeps open `linkedin.com` tabs and injects into them on
> install to cover this, but if capture ever looks dead, reloading the LinkedIn
> tab is the first thing to try. The digest's **Capture status** panel tells you
> which of the possible causes it is.

> The build prints several `Module "node:fs" has been externalized` warnings
> from the Anthropic SDK. They are cosmetic: that code only runs when resolving
> credentials from disk, which never happens with an explicit API key.
> `npm run test:sdk` proves it — it bundles the SDK with stubs that *throw* on
> access and confirms a request still round-trips with the right headers.

## Use

1. **Browse LinkedIn normally.** Posts are read out of the page as you scroll
   past them. Nothing is fetched, clicked, scrolled, or posted on your behalf.
2. **Open the digest** from the toolbar button instead of opening the feed.
3. **Press "Sort N new posts."** Batches go to your LLM account and come back
   with topic buckets, story clusters, and three scores per post. The estimated
   cost of the pass is shown while it runs.
4. **Edit `profile.md` in Settings.** It decides what counts as useful. There
   are buttons to draft it from your captured activity or propose updates, but
   they only ever *propose* — nothing is saved until you press Save.

---

## Running it fully locally (Ollama)

Pick **Ollama (local, no key)** in Settings and nothing leaves the machine at
all — no key, no account, no cost. This is the brief's "paranoid mode".

### Let Ollama talk to the extension

Ollama rejects extension origins by default — a preflight from
`chrome-extension://…` gets a flat `403`. Set `OLLAMA_ORIGINS` and restart it.

**If Ollama runs as a background service** (Homebrew, or the menu-bar app — the
usual case, and the reason `ollama serve` fails with *address already in use*):

```bash
launchctl setenv OLLAMA_ORIGINS 'chrome-extension://*'
brew services restart ollama          # or quit and reopen Ollama.app
```

`launchctl setenv` sets the variable for the whole login session, so it survives
reboots and service restarts. To undo it: `launchctl unsetenv OLLAMA_ORIGINS`.

**If you start Ollama by hand**, just pass it inline:

```bash
OLLAMA_ORIGINS='chrome-extension://*' ollama serve
```

Verify it took — `403` means it didn't, `204` means it did:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS http://127.0.0.1:11434/api/chat \
  -H 'Origin: chrome-extension://any' -H 'Access-Control-Request-Method: POST'
```

The wildcard is convenient; to lock it to just this extension, use the ID Chrome
shows on the extension card instead: `OLLAMA_ORIGINS='chrome-extension://<id>'`.
For an unpacked build the ID is derived from the folder path, so it stays stable
as long as you don't move the directory.

Then in Settings press **Test connection**. It lists the models you actually
have installed and lets you pick one; if the server isn't reachable it says so
rather than failing silently at sort time.

```bash
ollama pull qwen2.5:7b     # a good default for this task
```

**What to expect.** A local model is slower and blunter than a hosted
Haiku-class one, and the gap is real rather than theoretical — measured on this
machine with the project's own fixture:

| Model | 5 posts | Clustered the 3 repeats? | Bait scored | Original scored |
|---|---|---|---|---|
| `qwen2.5:7b` | 30s | yes | 1/10 | 9/10 |
| `llama3.2:3b` | 9s | no | 1/10 | 9/10 |

Both produce schema-valid output that the pipeline stores correctly; the 3B one
just isn't good enough at dedup to be worth it. **Use 7B or larger**, and start
with a **batch size of 10–15** — local context windows are small, and an
oversized batch is the usual cause of a failed pass.

`npm run test:ollama` runs that comparison against your own server, and skips
cleanly if you aren't running one.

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
  ├── Digest   — a day at a time, bucketed, deduplicated, ranked
  ├── Archive  — search across everything ever captured
  └── Settings — key, capture controls, profile.md editor, export/wipe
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

- **Unit (197)** — the DOM parser against LinkedIn-shaped fixtures, content
  hashing and dedup, count parsing, day bucketing, cluster building,
  cross-batch cluster reconciliation, the over-clustering guard, the Ollama
  request/response contract, `profile.md` parsing and interest matching, the
  saved-posts surface, and permalink extraction across every URL shape LinkedIn
  actually produces.
- **End-to-end (40)** — the *shipping* `duck.ts` and `dao.ts` running in real
  Chrome against a real OPFS-backed DuckDB: schema and migrations, upsert
  semantics, search escaping and AND-semantics, digest shaping, and — the point
  of the exercise — that the archive survives a full browser restart.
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

## Data

Nothing leaves the machine. The archive is a DuckDB file in OPFS, scoped to the
extension. **Export everything** in Settings or Archive writes the whole
thing — posts, activity, buckets, analyses — as JSON, and **Delete all data**
means it.
