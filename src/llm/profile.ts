/**
 * profile.md — the taste model.
 *
 * Both entry points *propose*; neither writes. The proposal goes back to the
 * settings page as text the user reads, edits, and saves. That's the whole
 * point of the file: a feed algorithm you can argue with.
 */
import type { Settings } from '@/common/types';
import type { ProfileProposal } from '@/common/messages';
import * as dao from '@/db/dao';
import { createProvider } from './provider';
import {
  PROFILE_SCHEMA,
  buildProfileBootstrapPrompt,
  buildProfileRefinePrompt,
  buildProfileUserPrompt,
  type ProfileEvidence,
  type ProfileResponse,
} from './prompts';

/** How far back a refinement pass looks for new signal. */
const REFINE_WINDOW_MS = 30 * 86_400_000;

function isProfileResponse(data: unknown): data is ProfileResponse {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as ProfileResponse).proposed_md === 'string'
  );
}

async function propose(
  settings: Settings,
  system: string,
  evidence: ProfileEvidence,
): Promise<ProfileProposal> {
  const provider = await createProvider(settings);
  const response = await provider.requestJson({
    system,
    user: buildProfileUserPrompt(evidence),
    schema: PROFILE_SCHEMA,
    maxOutputTokens: 2000,
  });

  if (!isProfileResponse(response.data)) {
    throw new Error('Model response did not contain a profile.');
  }

  return {
    proposed_md: response.data.proposed_md.trim(),
    changes: Array.isArray(response.data.changes)
      ? response.data.changes.filter((c): c is string => typeof c === 'string')
      : [],
    based_on_activity:
      evidence.likedPosts.length + evidence.commentedPosts.length + evidence.dwelledPosts.length,
    based_on_posts: evidence.topAuthors.reduce((sum, a) => sum + a.count, 0),
  };
}

/**
 * First run. Uses whatever exists — captured activity, the authors that
 * dominate the feed, and a free-text seed the user can type instead of waiting
 * for activity to accumulate.
 */
export async function bootstrapProfile(
  settings: Settings,
  seed: string,
): Promise<ProfileProposal> {
  const captured = await dao.getProfileEvidence(0);
  return propose(settings, buildProfileBootstrapPrompt(), {
    seed,
    currentProfile: '',
    ...captured,
  });
}

/** Later runs. Conservative by construction: it is given the current text to preserve. */
export async function refineProfile(settings: Settings): Promise<ProfileProposal> {
  const captured = await dao.getProfileEvidence(Date.now() - REFINE_WINDOW_MS);
  return propose(settings, buildProfileRefinePrompt(), {
    seed: '',
    currentProfile: settings.profile_md,
    ...captured,
  });
}
