/**
 * Network access for model providers, asked for only when it is used.
 *
 * The archive, the search and the topics all work with no model configured at
 * all — topic extraction is lexical and local. So demanding access to
 * `api.anthropic.com`, `api.openai.com`, `localhost` and `127.0.0.1` from every
 * installer, at install time, charges everyone for a feature most will never
 * turn on. Worse, "read and change your data on localhost and 127.0.0.1" reads
 * like the extension could talk to anything running on your machine, which is
 * exactly the impression a local-first tool cannot afford to give.
 *
 * These are `optional_host_permissions` instead. A default install asks for
 * LinkedIn and nothing else, and Chrome shows the model-provider prompt at the
 * moment the user picks a provider — where the reason for it is obvious.
 */
import type { LlmProviderId } from './types';

/** Origins each provider needs, as match patterns. */
export function originsFor(provider: LlmProviderId, ollamaBaseUrl: string): string[] {
  switch (provider) {
    case 'anthropic':
      return ['https://api.anthropic.com/*'];
    case 'openai':
      return ['https://api.openai.com/*'];
    case 'ollama': {
      // Whatever host the user actually pointed Ollama at, so a non-default
      // port or a machine on the LAN still works.
      try {
        const url = new URL(ollamaBaseUrl);
        return [`${url.protocol}//${url.hostname}/*`];
      } catch {
        return ['http://127.0.0.1/*', 'http://localhost/*'];
      }
    }
  }
}

/** Whether the provider's network access has already been granted. */
export async function hasProviderAccess(
  provider: LlmProviderId,
  ollamaBaseUrl: string,
): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions) return true;
  try {
    return await chrome.permissions.contains({
      origins: originsFor(provider, ollamaBaseUrl),
    });
  } catch {
    // A pattern Chrome refuses to match on is not a reason to block the user.
    return true;
  }
}

/**
 * Asks for it. Must be called from a user gesture in an extension page —
 * Chrome silently refuses otherwise, which is why this lives in Settings and
 * not in the offscreen document that actually makes the request.
 */
export async function requestProviderAccess(
  provider: LlmProviderId,
  ollamaBaseUrl: string,
): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions) return true;
  try {
    return await chrome.permissions.request({
      origins: originsFor(provider, ollamaBaseUrl),
    });
  } catch {
    return false;
  }
}

/** What to tell someone who declined, or never got asked. */
export function accessDeniedMessage(provider: LlmProviderId): string {
  const where =
    provider === 'ollama'
      ? 'your local Ollama server'
      : provider === 'anthropic'
        ? 'api.anthropic.com'
        : 'api.openai.com';
  return (
    `This extension does not have permission to reach ${where} yet. ` +
    `Pick the provider again in Settings and accept the browser prompt. ` +
    `Everything else — capture, search and topics — keeps working without it.`
  );
}
