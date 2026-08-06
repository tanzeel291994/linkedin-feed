/**
 * "Why is this empty?" — answered on the page instead of in a README.
 *
 * An empty digest has several very different causes (nothing scrolled yet,
 * capture switched off, the content script not running in an already-open tab,
 * storage unavailable). Guessing between them from a blank screen is miserable,
 * so this shows the four facts that distinguish them.
 */
import { callDb, sendCommand } from '@/common/messages';
import { useAsync, useSettings } from './hooks';
import { Spinner } from './components';
import { useState } from 'react';

interface Line {
  label: string;
  value: string;
  tone: 'good' | 'warn' | 'bad';
  hint?: string;
}

export function CaptureStatus({ onRefresh }: { onRefresh?: () => void }) {
  const { settings } = useSettings();
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState(false);

  const stats = useAsync(() => callDb('stats', {}), [nonce]);
  const health = useAsync(() => callDb('init', {}), [nonce]);
  const queued = useAsync(async () => {
    const res = (await sendCommand('queue-depth')) as { depth?: unknown } | undefined;
    // A diagnostics panel that renders "undefined" is worse than one that
    // admits it doesn't know.
    return typeof res?.depth === 'number' ? res.depth : null;
  }, [nonce]);

  async function recheck() {
    setBusy(true);
    try {
      // Push anything still sitting in the queue before re-reading the counts,
      // so "queued: 3" doesn't linger when it could just be written.
      await sendCommand('flush');
      setNonce((n) => n + 1);
      onRefresh?.();
    } catch {
      setNonce((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  const lines: Line[] = [
    settings.capture_enabled
      ? { label: 'Capture', value: 'on', tone: 'good' }
      : {
          label: 'Capture',
          value: 'switched off',
          tone: 'bad',
          hint: 'Turn it back on in Settings → Capture.',
        },
    health.data
      ? health.data.persisted
        ? { label: 'Storage', value: 'ready', tone: 'good' }
        : {
            label: 'Storage',
            value: 'in memory only',
            tone: 'bad',
            hint: 'OPFS was unavailable, so captures will not survive a restart.',
          }
      : { label: 'Storage', value: health.error ?? 'checking…', tone: health.error ? 'bad' : 'warn' },
    {
      label: 'Archive',
      value: stats.data ? `${stats.data.total_posts.toLocaleString()} posts` : '…',
      tone: (stats.data?.total_posts ?? 0) > 0 ? 'good' : 'warn',
    },
    {
      label: 'Waiting to be written',
      value: queued.data === null ? (queued.loading ? '…' : 'unknown') : String(queued.data),
      tone: (queued.data ?? 0) > 0 ? 'warn' : 'good',
      ...((queued.data ?? 0) > 0
        ? { hint: 'Captured but not yet stored — press Check again.' }
        : {}),
    },
  ];

  const nothingEverCaptured = (stats.data?.total_posts ?? 0) === 0;

  return (
    <div className="panel" style={{ textAlign: 'left', maxWidth: 560, margin: '0 auto' }}>
      <div className="row">
        <h3 style={{ margin: 0 }}>Capture status</h3>
        <div className="spacer" />
        <button onClick={recheck} disabled={busy}>
          {busy ? <Spinner /> : null} Check again
        </button>
      </div>

      <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
        {lines.map((line) => (
          <li key={line.label} style={{ padding: '5px 0' }}>
            <div className="row">
              <span className="dim small" style={{ minWidth: 170 }}>
                {line.label}
              </span>
              <span className={`pill pill--${line.tone}`}>{line.value}</span>
            </div>
            {line.hint ? (
              <p className="hint" style={{ margin: '2px 0 0 170px' }}>
                {line.hint}
              </p>
            ) : null}
          </li>
        ))}
      </ul>

      {nothingEverCaptured && settings.capture_enabled ? (
        <p className="hint" style={{ marginTop: 14 }}>
          <strong>If you already had LinkedIn open</strong>, reload that tab. Chrome only injects
          the capture script when a page loads, so a tab opened before the extension was installed
          or reloaded isn't being watched yet. Scroll a few posts, then press Check again.
        </p>
      ) : null}
    </div>
  );
}
