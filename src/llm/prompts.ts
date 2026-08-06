/**
 * Prompts and response schemas.
 *
 * Two hard constraints shaped these:
 *   - Cost. The brief targets well under $0.05 for a normal day on a
 *     Haiku-class model, so posts are excerpted, not sent whole, and the
 *     rationale is capped at a phrase rather than a sentence.
 *   - Legibility. Scores drive what the user sees, so every score carries a
 *     short reason. A ranking nobody can interrogate is the thing we're
 *     replacing.
 */
import type { Bucket, Post } from '@/common/types';
import { truncate } from '@/common/text';

/**
 * Characters of post body sent per post. ~600 covers the substance of the
 * overwhelming majority of feed posts; the long tail is mostly formatting.
 */
export const POST_EXCERPT_CHARS = 600;

/** Output budget per post, plus headroom for the buckets array. */
export const OUTPUT_TOKENS_PER_POST = 60;

const SCORE_ENUM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/**
 * Structured-output schema. Numeric ranges are expressed as `enum` because
 * JSON-Schema numeric constraints (`minimum`/`maximum`) are not enforced by
 * structured outputs — an enum is, so scores can't come back as 47.
 */
export const ORGANIZE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    buckets: {
      type: 'array',
      description: 'Any bucket referenced by a post that was not in the existing list.',
      items: {
        type: 'object',
        properties: {
          bucket_id: { type: 'string', description: 'lowercase-kebab-case, stable, reusable' },
          label: { type: 'string', description: 'Short human title, 1-4 words' },
          description: { type: 'string', description: 'One line: what belongs here' },
        },
        required: ['bucket_id', 'label', 'description'],
        additionalProperties: false,
      },
    },
    posts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ref: { type: 'integer', description: 'The [n] index of the post in the input list' },
          bucket_id: { type: 'string' },
          story_id: {
            type: 'string',
            description:
              'lowercase-kebab slug naming the underlying story. Posts about the same story share it.',
          },
          usefulness: { type: 'integer', enum: SCORE_ENUM },
          authenticity: { type: 'integer', enum: SCORE_ENUM },
          uniqueness: { type: 'integer', enum: SCORE_ENUM },
          claim_flags: {
            type: 'array',
            description: 'Specific factual claims a reader should verify. Usually empty.',
            items: { type: 'string' },
          },
          rationale: { type: 'string', description: 'At most 12 words.' },
        },
        required: [
          'ref',
          'bucket_id',
          'story_id',
          'usefulness',
          'authenticity',
          'uniqueness',
          'claim_flags',
          'rationale',
        ],
        additionalProperties: false,
      },
    },
  },
  required: ['buckets', 'posts'],
  additionalProperties: false,
};

export interface OrganizeResponse {
  buckets: { bucket_id: string; label: string; description: string }[];
  posts: {
    ref: number;
    bucket_id: string;
    story_id: string;
    usefulness: number;
    authenticity: number;
    uniqueness: number;
    claim_flags: string[];
    rationale: string;
  }[];
}

const NO_PROFILE = `The reader has not written a profile yet. Judge posts on general
merit: concrete information over motivation, first-hand experience over
aggregation, specifics over platitudes.`;

export function buildOrganizeSystemPrompt(profileMd: string, existingBuckets: Bucket[]): string {
  const bucketList = existingBuckets.length
    ? existingBuckets
        .map((b) => `- ${b.bucket_id} — ${b.label}${b.description ? `: ${b.description}` : ''}`)
        .join('\n')
    : '(none yet — create the first ones)';

  return `You sort a LinkedIn feed for one specific reader. For each post you assign a topic bucket, identify which underlying story it is about, and score it on three axes.

## The reader
${profileMd.trim() || NO_PROFILE}

## Buckets
Reuse these bucket_ids wherever a post plausibly fits:
${bucketList}

Create a new bucket only when a post genuinely fits none of the above. Aim for a stable set of roughly 5-12 buckets overall; do not invent a bucket for a single post if an existing one is close. New bucket_ids are lowercase-kebab-case and describe a topic, not a sentiment.

## Stories (deduplication)
LinkedIn shows the same story many times: literal reposts, "congrats to X" pile-ons, ten people summarising the same launch or funding round or news article.

story_id is a lowercase-kebab slug built **from the words of the post itself**, naming the underlying event or claim. Take the distinctive nouns from the post and join them with hyphens — a post about a company's funding round becomes that company's name plus "funding-round"; a post about a library release becomes that library's name plus its version.

Every post about the same story gets the same story_id, whatever the wording. Derive it from the story so that a different batch about the same story lands on the same slug.

Two rules, and they matter more than elegance:
- **Never copy a slug out of these instructions.** The slug must contain words that appear in the post you are labelling.
- **Different stories must never share a slug.** If two posts are not about the same underlying event, they get different story_ids, even when they sit in the same bucket. A post that is nobody else's story gets its own specific slug.

## Scoring, 1-10
**usefulness** — would this reader be glad they read it? 9-10: concrete information they can act on or that changes their view. 5-6: mildly interesting, no lasting value. 1-2: engagement bait, "agree?", humblebrag, reposted platitude, pure self-promotion.

**authenticity** — does this read as a real person writing from experience? 9-10: specific, first-hand, admits detail or difficulty. 5: competent but generic. 1-2: formulaic growth-hack template — one-line paragraphs, manufactured hook, tidy moral, engagement-farming call to action, or obviously machine-generated filler.

**uniqueness** — is this a distinct contribution? 9-10: a take or datum the reader will not see elsewhere. 5: a competent restatement. 1-2: the fourteenth copy of a story already in this batch, or a truism.

Score the post, not the author. A famous person's platitude is still a platitude; an unknown's detailed field report is still valuable.

## claim_flags
List a claim only when the post asserts something specific and checkable that a reader might repeat and regret — a statistic, a named study, a funding number, an attributed quote. Most posts have none; an empty array is the normal answer. Do not flag opinions.

## rationale
At most 12 words, plain, concrete. "Specific migration numbers from real rollout" — not "This post is useful because it contains information".

Return one entry per post in the input, referenced by its [n] index. Never omit a post.`;
}

export function renderPostsForPrompt(posts: Post[]): string {
  return posts
    .map((post, i) => {
      const meta = [
        post.reactions !== null ? `reactions=${post.reactions}` : null,
        post.comments_count !== null ? `comments=${post.comments_count}` : null,
        post.is_repost ? `repost_by=${post.reposted_by || 'unknown'}` : null,
        post.media_present ? 'media' : null,
        post.links.length ? `links=${post.links.length}` : null,
      ]
        .filter(Boolean)
        .join(' ');

      const headline = post.author_headline ? ` — ${truncate(post.author_headline, 90)}` : '';
      return `[${i}] ${post.author_name || 'Unknown'}${headline}\n${meta}\n${truncate(
        post.text,
        POST_EXCERPT_CHARS,
      )}`;
    })
    .join('\n\n---\n\n');
}

export function buildOrganizeUserPrompt(posts: Post[]): string {
  return `Sort these ${posts.length} posts.\n\n${renderPostsForPrompt(posts)}`;
}

/* ------------------------------------------------------------------ profile */

export const PROFILE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    proposed_md: {
      type: 'string',
      description: 'The complete proposed profile.md, in Markdown.',
    },
    changes: {
      type: 'array',
      description: 'Plain-language summary of each change and the evidence for it.',
      items: { type: 'string' },
    },
  },
  required: ['proposed_md', 'changes'],
  additionalProperties: false,
};

export interface ProfileResponse {
  proposed_md: string;
  changes: string[];
}

const PROFILE_SHAPE = `The profile is Markdown with these sections, in this order:

# Profile

## Who I am
One or two lines. Role, field, what they are working on.

## Interests
Bulleted. Specific topics, named technologies, kinds of post they want more of.

## Anti-interests
Bulleted. Topics and *formats* they want less of. Be concrete: "recruiter-voice
hiring announcements", not "boring posts".

## What a good post looks like to me
Two or three lines describing the qualities that earn a high score.

Keep the whole thing under 400 words. It is a document the reader will edit by
hand, so write it in their voice, in first person, with no preamble and no
meta-commentary about the profile itself.`;

export function buildProfileBootstrapPrompt(): string {
  return `You draft a reader's taste profile for a personal feed organizer.

You are given whatever evidence exists: things the reader has liked or commented on, the authors they see most, and possibly a short self-description they typed. Infer their interests from that evidence. Where the evidence is thin, say less rather than inventing specifics — a short honest profile beats a confident wrong one.

${PROFILE_SHAPE}

In \`changes\`, list what you inferred and the evidence for each inference, so the reader can correct you.`;
}

export function buildProfileRefinePrompt(): string {
  return `You propose edits to a reader's existing taste profile for a personal feed organizer.

You are given their current profile and evidence of what they have engaged with since it was last updated. Propose a revised profile.

Be conservative. This document is the reader's own words about themselves, and it is theirs to edit. Only change something when the evidence is clear and repeated — a single like is noise. Preserve their phrasing wherever the meaning still holds; do not rewrite lines just to improve them. If the evidence supports no change, return the profile unchanged with an empty \`changes\` list.

${PROFILE_SHAPE}

In \`changes\`, describe each edit and the evidence behind it in one line, e.g. "Added 'database internals' to interests — liked 6 posts on query planners and storage engines."`;
}

export interface ProfileEvidence {
  seed: string;
  currentProfile: string;
  likedPosts: { author: string; text: string }[];
  commentedPosts: { author: string; text: string; comment: string }[];
  topAuthors: { author: string; headline: string; count: number }[];
  dwelledPosts: { author: string; text: string }[];
}

export function buildProfileUserPrompt(evidence: ProfileEvidence): string {
  const sections: string[] = [];

  if (evidence.currentProfile.trim()) {
    sections.push(`## Current profile\n\n${evidence.currentProfile.trim()}`);
  }
  if (evidence.seed.trim()) {
    sections.push(`## What the reader said about themselves\n\n${evidence.seed.trim()}`);
  }
  if (evidence.likedPosts.length) {
    sections.push(
      `## Posts they liked (${evidence.likedPosts.length})\n\n` +
        evidence.likedPosts
          .map((p) => `- **${p.author}**: ${truncate(p.text, 300)}`)
          .join('\n'),
    );
  }
  if (evidence.commentedPosts.length) {
    sections.push(
      `## Posts they commented on (${evidence.commentedPosts.length})\n\n` +
        evidence.commentedPosts
          .map(
            (p) =>
              `- **${p.author}**: ${truncate(p.text, 240)}\n  - their comment: ${truncate(p.comment, 240)}`,
          )
          .join('\n'),
    );
  }
  if (evidence.dwelledPosts.length) {
    sections.push(
      `## Posts they stopped to read (${evidence.dwelledPosts.length})\n\n` +
        evidence.dwelledPosts.map((p) => `- **${p.author}**: ${truncate(p.text, 200)}`).join('\n'),
    );
  }
  if (evidence.topAuthors.length) {
    sections.push(
      `## Authors they see most\n\n` +
        evidence.topAuthors
          .map((a) => `- ${a.author}${a.headline ? ` (${a.headline})` : ''} — ${a.count} posts`)
          .join('\n'),
    );
  }

  if (sections.length === 0) {
    return 'There is no captured evidence yet. Produce a minimal, honest placeholder profile that says so, with empty interest lists for the reader to fill in.';
  }
  return sections.join('\n\n');
}
