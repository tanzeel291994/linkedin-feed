# Chrome Web Store submission

Everything the listing form asks for, written out. Copy from here.

---

## Before you submit

- [ ] **Pick a name that doesn't contain "LinkedIn."** Google's policy forbids using
      another company's trademark in a product name in a way that implies
      endorsement, and it is a common, avoidable rejection. Describe the
      integration in the *description* instead. See the note below.
- [ ] **$5 one-time developer registration** at the Developer Dashboard.
- [x] ~~Get the code onto GitHub.~~ Pushed to
      `github.com/tanzeel291994/linkedin-feed`.
- [ ] **Host the privacy policy.** The store requires a URL, even when the answer
      is "nothing is collected." GitHub Pages or a `PRIVACY.md` permalink is fine.
- [ ] `npm run package` → upload `release/*.zip`.

### On the name

`LinkedIn` is a Microsoft trademark. Names like *"LinkedIn Archive"* are the
kind of thing that gets bounced. Safer shapes:

- A standalone word: **Scrollback**, **Postkeeper**, **Recall**
- Then the short description carries the integration: *"Archives and organizes
  the posts you scroll past on LinkedIn — locally."*

---

## Single purpose

> Archives the posts a user scrolls past on LinkedIn to local storage in their
> own browser, and organizes that archive into searchable topics.

One purpose, one site, one direction of data flow. Nothing is written back to
LinkedIn and nothing is uploaded anywhere.

## Short description (132 characters max)

> Never lose a LinkedIn post again. Everything you scroll past is archived
> locally, searchable, and sorted into topics.

*(123 characters.)*

## Detailed description

> LinkedIn's saved posts is a pile: no search, no topics, and it won't even tell
> you how many you have. This turns it into a library.
>
> As you read your feed normally, posts are archived to a database inside your
> own browser. Nothing is fetched, scrolled, clicked, or posted on your behalf —
> the extension only ever reads what is already on your screen.
>
> • **Search everything you've ever scrolled past.** Full-text, instant, local.
> • **Topics build themselves.** Hashtags people used and phrases that keep
>   recurring become buckets — all your fellowship posts in one place, all the
>   RAG posts in another. No topic list is shipped; the labels come out of your
>   own feed.
> • **Repeats collapse.** The same story reposted fourteen times is one entry
>   with a count, not fourteen entries.
> • **Import your saved posts.** Open your LinkedIn saved posts, scroll to the
>   bottom once, and the archive fills immediately.
>
> **Privacy is the architecture, not a promise.** There is no server and no
> account. Your archive lives in your browser profile and is never uploaded.
> The extension makes no network requests at all unless you choose to turn on
> AI sorting — and then the request goes from your browser directly to your own
> Anthropic or OpenAI account with your own API key, or to a model running on
> your own machine via Ollama. There is no middleman because there is nowhere
> for a middleman to live.
>
> Open source: <REPO URL>

## Permission justifications

Answer each field with the matching line.

| Permission | Justification |
|---|---|
| `storage` | Stores the user's settings and a durable write-ahead queue of captured posts, so a service-worker restart mid-scroll does not lose data. |
| `unlimitedStorage` | The archive is a DuckDB database persisted to OPFS and grows with months of reading. The default quota would silently truncate the user's own archive. |
| `offscreen` | An MV3 service worker cannot spawn a Web Worker, which DuckDB-WASM requires, and OPFS access handles are exclusive to one context. The offscreen document is the sole owner of the database. |
| `alarms` | Periodically flushes the pending capture queue to the database, and optionally runs the user's opt-in sorting pass. |
| `scripting` | Injects the capture script into a LinkedIn tab that was already open when the extension was installed or reloaded. Without it those tabs stay uncaptured until manually reloaded, which reads as the extension being broken. |
| `clipboardWrite` | The "Copy report" button on the diagnostics panel, which lets a user send a structure-only report when the page layout changes and capture stops working. |
| Host: `www.linkedin.com` | The only required host. The content script reads the rendered feed on pages the user is already viewing, to archive posts locally. Read-only: no synthetic events, no fetching, no automation. |
| **Optional** host: `api.anthropic.com`, `api.openai.com` | Requested at runtime, only if the user chooses that provider for the optional AI sorting pass and supplies their own key. The call goes from the user's browser directly to their own account. |
| **Optional** host: `127.0.0.1`, `localhost` | Requested at runtime, only if the user chooses Ollama, so sorting can run entirely offline against a model on their own machine. |

### Why the model hosts are optional

Worth saying in the listing, because it is the honest answer to "why does a
LinkedIn extension want to reach my localhost": **it doesn't, unless you ask it
to.** A default install requests `www.linkedin.com` and nothing else. The
archive, the search and the topics all work with no model configured — topic
extraction is lexical and runs locally. Chrome only shows a model-provider
prompt at the moment the user picks a provider in Settings, and declining it
leaves everything except the sorting pass working.

## Data-use disclosures

The store asks you to check what you collect. The honest answers:

| Category | Answer |
|---|---|
| Personally identifiable information | **No** |
| Health information | **No** |
| Financial information | **No** |
| Authentication information | **No** — the API key is stored locally in `chrome.storage.local`, never `sync`, and is never transmitted to the developer |
| Personal communications | **No** |
| Location | **No** |
| Web history | **No** |
| User activity | **No** |
| Website content | **No** — post content is read and stored *on the user's own device*; it is never transmitted to the developer or any third party |

Then check all three certifications:

- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

## Screenshots (1280×800)

1. **Topics** — the mosaic, full of real topics. The hero shot.
2. **A topic open** — the drawer, showing the posts inside one bucket.
3. **Settings → Your data** — the local-only story, the export button, the counts.
4. *(Optional)* Before/after: LinkedIn's own "Saved posts and articles · 10+"
   next to the archive's real number.

`npm run preview` renders 1–3 against canned data; use real captures if you can,
and blur other people's names if you would rather not publish them.

---

## Honest risk assessment

**What is in your favour.** No remote code. No data collection. One narrow
purpose. Every declared permission is used. All of that is genuinely unusual and
reviewers notice it.

**What may slow you down.** Broad host permission on a major site plus
`scripting` tends to draw a longer look. Expect days, possibly a couple of
weeks, and possibly one round of questions.

**What is not a Chrome Web Store question at all.** Whether a read-only local
archive of your own feed sits well with LinkedIn's terms of service is a
separate matter from store approval, and it is not something a code review can
settle. The design is deliberately defensible — it reads only pages you are
already looking at, performs no automation, keeps everything on your machine,
and republishes nothing — but if this is going to be a public project with your
name on it, that is worth thinking about with clearer eyes than a build script's.

**Do not add public sharing of collections.** Linking to posts is fine.
Rehosting other people's post text on a public page is where real trouble
starts.
