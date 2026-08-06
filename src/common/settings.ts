/**
 * Settings live in `chrome.storage.local`, never `sync`: sync would ship the
 * user's API key and taste profile to Google's servers, which is precisely the
 * thing this extension exists to avoid.
 */
import { DEFAULT_SETTINGS, isLocalProvider, type Settings } from './types';

const KEY = 'settings';

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(KEY);
  return { ...DEFAULT_SETTINGS, ...((stored[KEY] as Partial<Settings> | undefined) ?? {}) };
}

export async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function onSettingsChanged(fn: (s: Settings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area !== 'local' || !changes[KEY]) return;
    fn({ ...DEFAULT_SETTINGS, ...((changes[KEY].newValue as Partial<Settings>) ?? {}) });
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** The key for the currently selected provider, or '' when it needs none. */
export function activeApiKey(s: Settings): string {
  switch (s.provider) {
    case 'anthropic':
      return s.anthropic_api_key;
    case 'openai':
      return s.openai_api_key;
    case 'ollama':
      return '';
  }
}

export function isConfigured(s: Settings): boolean {
  // A local provider is configured as soon as it's selected — there is nothing
  // to paste in. Whether the server is actually running is a separate question,
  // and one the Settings page answers with a live connection test.
  if (isLocalProvider(s.provider)) return s.ollama_base_url.trim().length > 0;
  return activeApiKey(s).trim().length > 0;
}
