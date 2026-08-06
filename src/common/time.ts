/**
 * Day bucketing. The digest is "yesterday's feed", which is a local-calendar
 * concept, so every day key is derived in the user's timezone — never UTC.
 */

export function dayKey(ms: number, tz?: string): string {
  const d = new Date(ms);
  if (tz) {
    // en-CA renders as YYYY-MM-DD, which is exactly the key format we want.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayKey(): string {
  return dayKey(Date.now());
}

export function yesterdayKey(): string {
  return dayKey(Date.now() - 86_400_000);
}

/** Local-midnight bounds for a `YYYY-MM-DD` key, as ms epoch. */
export function dayBounds(day: string): { start: number; end: number } {
  const [y, m, d] = day.split('-').map(Number);
  const start = new Date(y!, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).getTime();
  const end = new Date(y!, (m ?? 1) - 1, (d ?? 1) + 1, 0, 0, 0, 0).getTime();
  return { start, end };
}

export function formatDayLabel(day: string): string {
  if (day === todayKey()) return 'Today';
  if (day === yesterdayKey()) return 'Yesterday';
  const { start } = dayBounds(day);
  return new Date(start).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: start < Date.now() - 300 * 86_400_000 ? 'numeric' : undefined,
  });
}

export function formatRelative(ms: number): string {
  const delta = Date.now() - ms;
  if (delta < 60_000) return 'just now';
  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [86_400_000 * 365, 'year'],
    [86_400_000 * 30, 'month'],
    [86_400_000 * 7, 'week'],
    [86_400_000, 'day'],
    [3_600_000, 'hour'],
    [60_000, 'minute'],
  ];
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [size, unit] of units) {
    if (Math.abs(delta) >= size) return rtf.format(-Math.round(delta / size), unit);
  }
  return 'just now';
}
