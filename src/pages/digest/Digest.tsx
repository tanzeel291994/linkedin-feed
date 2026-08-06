/**
 * The digest — the page that replaces opening the feed.
 *
 * One day at a time, grouped into topic buckets, deduplicated into stories,
 * ordered by how useful the profile says they are, with the noise collapsed
 * rather than deleted.
 */
import { useMemo, useState } from 'react';
import { callDb } from '@/common/messages';
import { isLocalProvider, type DigestDay } from '@/common/types';
import { formatDayLabel, todayKey, yesterdayKey } from '@/common/time';
import { errorMessage } from '@/common/log';
import { isConfigured } from '@/common/settings';
import { formatUsd } from '@/llm/pricing';
import { Banner, ClusterCard, Empty, Nav, Spinner } from '@/ui/components';
import { CaptureStatus } from '@/ui/CaptureStatus';
import { useAsync, useDataVersion, useOrganizeProgress, useSettings } from '@/ui/hooks';

/** Cap on how many organize calls one click will chain, so a huge backlog
 *  makes visible progress without running unbounded. */
const MAX_ORGANIZE_ROUNDS = 12;

function Summary({ digest, threshold }: { digest: DigestDay; threshold: number }) {
  const stats = [
    { value: digest.post_count, label: 'posts captured' },
    { value: digest.cluster_count, label: 'distinct stories' },
    { value: digest.duplicate_count, label: 'repeats collapsed' },
    { value: digest.worth_reading_count, label: `worth reading (${threshold}+)` },
  ];
  return (
    <div className="summary">
      {stats.map((stat) => (
        <div className="summary__stat" key={stat.label}>
          <span className="summary__value">{stat.value.toLocaleString()}</span>
          <span className="summary__label">{stat.label}</span>
        </div>
      ))}
    </div>
  );
}

function headlineFor(digest: DigestDay): string {
  if (digest.post_count === 0) return '';
  const parts = [`${digest.post_count} posts collapsed into ${digest.cluster_count} stories`];
  if (digest.duplicate_count > 0) {
    parts.push(`${digest.duplicate_count} were repeats of something else here`);
  }
  if (digest.worth_reading_count > 0) {
    parts.push(`${digest.worth_reading_count} are worth your time`);
  }
  return `${parts.join(', ')}.`;
}

export function Digest() {
  const { settings, ready, save } = useSettings();
  const version = useDataVersion();
  const progress = useOrganizeProgress();

  const [day, setDay] = useState(yesterdayKey());
  const [onlyWorthReading, setOnlyWorthReading] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [organizeError, setOrganizeError] = useState<string | null>(null);
  const [lastCost, setLastCost] = useState<number | null>(null);

  const days = useAsync(() => callDb('days', {}), [version]);
  const digest = useAsync(
    () =>
      callDb('digest', { day, worth_reading_threshold: settings.worth_reading_threshold }),
    [day, version, ready, settings.worth_reading_threshold],
  );

  // Land somewhere with something to read. "Yesterday" is the right default
  // once the archive has history, but on a fresh install it is guaranteed
  // empty — and an empty page is a bad first impression of a working tool.
  const [dayPinned, setDayPinned] = useState(false);
  const dayOptions = useMemo(() => {
    const list = days.data ?? [];
    if (dayPinned || !days.data) return list;

    const target =
      list.find((d) => d.day === yesterdayKey())?.day ??
      list[0]?.day ??
      todayKey();
    if (target !== day) setDay(target);
    setDayPinned(true);
    return list;
  }, [days.data, day, dayPinned]);

  function chooseDay(next: string) {
    setDayPinned(true); // an explicit choice outranks the auto-landing
    setDay(next);
  }

  async function organize() {
    setOrganizing(true);
    setOrganizeError(null);
    let spent = 0;
    try {
      for (let round = 0; round < MAX_ORGANIZE_ROUNDS; round++) {
        const { count } = await callDb('pendingAnalysisCount', {});
        if (count === 0) break;
        const result = await callDb('organize', {
          settings,
          limit: settings.batch_size * 10,
        });
        spent += result.cost_usd;
        setLastCost(spent);
        if (result.errors.length > 0) {
          setOrganizeError(result.errors[0]!);
          break;
        }
        if (result.analyzed === 0) break; // nothing moved; stop rather than spin
      }
      await save({ last_organized_at: Date.now() });
      digest.reload();
      days.reload();
    } catch (err) {
      setOrganizeError(errorMessage(err));
    } finally {
      setOrganizing(false);
    }
  }

  const configured = ready && isConfigured(settings);
  const localModel = isLocalProvider(settings.provider);
  const data = digest.data;
  const threshold = settings.worth_reading_threshold;

  const buckets = useMemo(() => {
    if (!data) return [];
    if (!onlyWorthReading) return data.buckets;
    return data.buckets
      .map((bucket) => ({
        ...bucket,
        clusters: bucket.clusters.filter((c) => c.score >= threshold),
      }))
      .filter((bucket) => bucket.clusters.length > 0);
  }, [data, onlyWorthReading, threshold]);

  return (
    <>
      <Nav active="digest">
        {data && data.unanalyzed_count > 0 && configured ? (
          <button className="primary" onClick={organize} disabled={organizing}>
            {organizing ? <Spinner /> : null}
            {organizing ? 'Sorting…' : `Sort ${data.unanalyzed_count} new posts`}
          </button>
        ) : null}
      </Nav>

      <main className="page">
        <div className="day-nav">
          <h1>{formatDayLabel(day)}</h1>
          <div className="spacer" />
          <select value={day} onChange={(e) => chooseDay(e.target.value)}>
            {dayOptions.length === 0 ? <option value={day}>{formatDayLabel(day)}</option> : null}
            {dayOptions.map((entry) => (
              <option key={entry.day} value={entry.day}>
                {formatDayLabel(entry.day)} — {entry.post_count} posts
                {entry.analyzed_count < entry.post_count
                  ? ` (${entry.post_count - entry.analyzed_count} unsorted)`
                  : ''}
              </option>
            ))}
          </select>
        </div>

        {!ready ? null : !configured ? (
          <Banner tone="info">
            <span>
              Capture is running, but posts stay unsorted until a model is configured.{' '}
              <a href="../settings/index.html">Open Settings</a> to add your own API key — or pick
              Ollama and run it locally, with no key at all.
            </span>
          </Banner>
        ) : null}

        {organizing && progress ? (
          <div className="panel">
            <div className="row">
              <Spinner />
              <span>{progress.message}</span>
              <div className="spacer" />
              <span className="faint small">
                {localModel ? 'running locally' : `${formatUsd(progress.cost_usd)} so far`}
              </span>
            </div>
            {progress.batches_total > 0 ? (
              <div className="progress" style={{ marginTop: 10 }}>
                <div
                  className="progress__bar"
                  style={{
                    width: `${Math.round((progress.batches_done / progress.batches_total) * 100)}%`,
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {organizeError ? <Banner tone="error">{organizeError}</Banner> : null}
        {!organizing && lastCost !== null && !organizeError ? (
          <Banner tone="info">
            {localModel
              ? 'Sorted on this machine. Nothing left the computer, and it cost nothing.'
              : `Sorted. This pass cost about ${formatUsd(lastCost)}.`}
          </Banner>
        ) : null}

        {digest.error ? <Banner tone="error">{digest.error}</Banner> : null}

        {data && data.post_count > 0 ? (
          <>
            <Summary digest={data} threshold={threshold} />
            <p className="headline">{headlineFor(data)}</p>

            <div className="row" style={{ marginBottom: 18 }}>
              <label className="check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={onlyWorthReading}
                  onChange={(e) => setOnlyWorthReading(e.target.checked)}
                />
                <span>Only show what's worth reading</span>
              </label>
              <div className="spacer" />
              {data.unanalyzed_count > 0 ? (
                <span className="faint small">{data.unanalyzed_count} not yet sorted</span>
              ) : null}
            </div>

            {buckets.length === 0 ? (
              <Empty title="Nothing cleared the bar today">
                Every story scored below {threshold}. That is a finding, not a bug — untick the
                filter to see what the day actually contained.
              </Empty>
            ) : (
              buckets.map((bucket) => (
                <section className="bucket" key={bucket.bucket_id}>
                  <div className="bucket__head">
                    <h2>{bucket.label}</h2>
                    <span className="bucket__count">
                      {bucket.clusters.length}{' '}
                      {bucket.clusters.length === 1 ? 'story' : 'stories'}
                    </span>
                  </div>
                  {bucket.description ? <p className="bucket__desc">{bucket.description}</p> : null}
                  {bucket.clusters.map((cluster) => (
                    <ClusterCard
                      key={cluster.dup_cluster_id}
                      cluster={cluster}
                      muted={cluster.score > 0 && cluster.score < threshold}
                    />
                  ))}
                </section>
              ))
            )}
          </>
        ) : digest.loading ? (
          <div className="row">
            <Spinner /> <span className="dim">Loading…</span>
          </div>
        ) : (
          <>
            <Empty title="Nothing captured for this day">
              Open LinkedIn and scroll your feed as usual. Posts are recorded as you read them — the
              extension never scrolls or fetches anything on its own.
            </Empty>
            <CaptureStatus
              onRefresh={() => {
                digest.reload();
                days.reload();
              }}
            />
          </>
        )}
      </main>
    </>
  );
}
