import { useCallback, useEffect, useRef, useState } from 'react';
import { isFeedOrgMessage, type BroadcastMessage, type OrganizeProgress } from '@/common/messages';
import { getSettings, onSettingsChanged, setSettings } from '@/common/settings';
import { DEFAULT_SETTINGS, type Settings } from '@/common/types';
import { errorMessage } from '@/common/log';

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Runs an async loader, keeping the previous value visible while refetching. */
export function useAsync<T>(loader: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    const run = ++latest.current;
    setLoading(true);
    loader()
      .then((result) => {
        if (run !== latest.current) return; // a newer load already won
        setData(result);
        setError(null);
      })
      .catch((err) => {
        if (run !== latest.current) return;
        setError(errorMessage(err));
      })
      .finally(() => {
        if (run === latest.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { data, error, loading, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

/** Bumps whenever the offscreen document says the archive changed. */
export function useDataVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const listener = (msg: unknown) => {
      if (isFeedOrgMessage(msg) && msg.target === 'broadcast' && msg.kind === 'data-changed') {
        setVersion((v) => v + 1);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  return version;
}

export function useOrganizeProgress(): OrganizeProgress | null {
  const [progress, setProgress] = useState<OrganizeProgress | null>(null);
  useEffect(() => {
    const listener = (msg: unknown) => {
      if (!isFeedOrgMessage(msg) || msg.target !== 'broadcast') return;
      const broadcast = msg as BroadcastMessage;
      if (broadcast.kind === 'organize-progress' && broadcast.progress) {
        setProgress(broadcast.progress);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  return progress;
}

export function useSettings(): {
  settings: Settings;
  ready: boolean;
  save: (patch: Partial<Settings>) => Promise<void>;
} {
  const [settings, setLocal] = useState<Settings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void getSettings().then((s) => {
      setLocal(s);
      setReady(true);
    });
    return onSettingsChanged(setLocal);
  }, []);

  const save = useCallback(async (patch: Partial<Settings>) => {
    setLocal(await setSettings(patch));
  }, []);

  return { settings, ready, save };
}

/** Debounces a rapidly-changing value — used for the archive's search box. */
export function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
