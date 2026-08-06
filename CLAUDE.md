# LinkedIn Feed Organizer — Project Brief

A privacy-first browser extension that turns my noisy LinkedIn feed into an organized, personalized daily digest. Everything runs locally. Nothing is sent to any server I control — there is no server.

## The problem
LinkedIn's feed is repetitive (the same story reposted 14 times), full of low-value engagement bait, and ephemeral (good posts disappear and can't be found again). I want to read my feed on my terms: bucketed by topic, deduplicated, ranked by usefulness/authenticity, and archived so nothing I've seen is ever lost.

## Non-negotiable principles
1. **Passive capture only.** The extension reads the DOM while I scroll manually. No auto-scrolling, no background fetching, no clicking, no posting, no automation of any kind. It only ever sees what I already see.
2. **Local-first, zero egress to us.** All captured data lives in the browser (DuckDB-WASM persisted to OPFS). No backend, no telemetry, no accounts.
3. **Bring-your-own-API-key.** LLM bucketing calls go directly from the user's browser to their own Anthropic/OpenAI account. Optional "paranoid mode" later: local model via Ollama.
4. **Transparent personalization.** The taste model is a human-readable, user-editable `profile.md` — the opposite of a black-box feed algorithm.

## Architecture

```
LinkedIn tab
  └── content script (MutationObserver on feed)
        └── parses each rendered post → normalized Post object
              └── DuckDB-WASM (OPFS persistence)
                    ├── posts table (append-only archive)
                    ├── activity table (my likes/comments/follows)
                    └── clusters/buckets tables
Extension pages
  ├── Digest tab (default landing page — replaces opening the feed)
  ├── Archive/search page (SQL-backed full-text + filters)
  └── Settings (API key, profile.md editor)
Background/service worker
  └── on-demand "organize" pass:
        posts since last run + profile.md → LLM → bucket labels,
        duplicate-cluster IDs, usefulness/authenticity/uniqueness scores (1–10)
```

## Data model (starting point — refine as needed)

**posts**: post_id (LinkedIn URN if available, else content hash), author_name, author_headline, author_url, text, links[], media_present, reactions, comments_count, reposts, captured_at, first_seen_at, raw_html_snippet (optional, for recovery)

**activity**: type (like/comment/follow/dwell), target_post_id, my_comment_text, at

**buckets**: bucket_id, label, description, created_by (llm/user)

**post_analysis**: post_id, bucket_id, dup_cluster_id, usefulness, authenticity, uniqueness, claim_flags (claims the LLM thinks need verification), analyzed_at, model

## profile.md
- Bootstrapped on first run: LLM reads my recent activity (likes, comments, my own posts from the activity table once populated — or I paste a seed description) and drafts interests/anti-interests.
- Continuously refined: periodic LLM pass proposes diffs to profile.md based on new activity; I approve/edit. Never silently rewritten.
- Buckets are derived from profile.md, so editing the profile reshapes the digest.

## Build phases
1. **Capture + store**: MV3 extension skeleton, content script that parses feed posts into DuckDB, dedup on post_id/hash. Verify persistence across restarts (OPFS).
2. **Digest v0**: extension page listing captured posts grouped by day, with basic search. No LLM yet — proves the pipeline.
3. **LLM organize pass**: batch posts + profile.md → buckets, dup clusters, 3-axis scores. Settings page for API key. Digest becomes bucketed view: "340 posts → 12 clusters, 8 are reposts of 2 stories, 3 worth reading."
4. **profile.md bootstrap + refinement loop.**
5. **Later**: claim verification via web search, paranoid mode (Ollama), export.

## Tech notes / constraints
- Manifest V3, Chrome first.
- DuckDB-WASM with OPFS; keep the schema migration story simple (version table).
- LinkedIn's DOM is obfuscated and changes often — isolate all selectors in one module with fallbacks, and fail silently (never break the LinkedIn page).
- Batch LLM calls (e.g. 25–50 posts per call, JSON output) to keep cost low; target < $0.05/day of normal use on a small model (Haiku-class).
- Personal use for now. If ever distributed, the local-only/no-automation design is the point — do not add anything that acts on LinkedIn on the user's behalf.

## Definition of done for v1
I open the digest tab in the morning instead of the LinkedIn feed, and it shows yesterday's captured posts bucketed by my profile, deduplicated, scored, with the noise collapsed — and I can find any post I've ever seen via search.
