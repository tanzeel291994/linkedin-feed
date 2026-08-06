/**
 * Namespaced logging.
 *
 * The content script runs inside somebody else's page, so it must be quiet by
 * default and must never throw. Flip `localStorage.feedorgDebug = '1'` on
 * linkedin.com (or on an extension page) to see the chatter.
 */
const PREFIX = '[feed-organizer]';

function debugEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem('feedorgDebug') === '1';
  } catch {
    return false;
  }
}

/**
 * Chrome's extension error collector stringifies each argument, so an object
 * logged live as an inspectable tree becomes a useless `[object Object]` on
 * chrome://extensions. Serialise here instead, since that page is exactly where
 * someone looks when something has gone wrong.
 */
function readable(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value, replaceUnserialisable, 2);
  } catch {
    return String(value);
  }
}

function replaceUnserialisable(_key: string, value: unknown): unknown {
  if (value instanceof Element) return `<${value.tagName.toLowerCase()}>`;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value instanceof Set) return [...value];
  if (value instanceof Map) return Object.fromEntries(value);
  return value;
}

export const log = {
  debug(...args: unknown[]): void {
    // Live console output can stay inspectable — only the persisted levels
    // need flattening.
    if (debugEnabled()) console.debug(PREFIX, ...args);
  },
  info(...args: unknown[]): void {
    if (debugEnabled()) console.info(PREFIX, ...args);
  },
  warn(...args: unknown[]): void {
    console.warn(PREFIX, ...args.map(readable));
  },
  error(...args: unknown[]): void {
    console.error(PREFIX, ...args.map(readable));
  },
};

/**
 * Runs `fn`, swallowing anything it throws. Used everywhere the content script
 * touches LinkedIn's DOM: a selector that drifted must degrade to "captured
 * nothing", never to a broken page.
 */
export function attempt<T>(fn: () => T, fallback: T, context?: string): T {
  try {
    return fn();
  } catch (err) {
    log.debug('suppressed error', context ?? '', err);
    return fallback;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
