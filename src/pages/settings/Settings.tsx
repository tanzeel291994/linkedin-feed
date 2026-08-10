/**
 * Settings — API key, capture controls, and the profile.md editor.
 *
 * The profile section is the important one. The LLM only ever *proposes* text;
 * accepting a proposal loads it into the editor, and nothing is stored until
 * the user presses Save. A taste model you can't overrule is just another feed
 * algorithm.
 */
import { useEffect, useState } from 'react';
import {
  callDb,
  sendCommand,
  type ProfileProposal,
  type StoredDiagnostics,
} from '@/common/messages';
import { DEFAULT_MODEL, isLocalProvider, type LlmProviderId } from '@/common/types';
import { errorMessage } from '@/common/log';
import {
  accessDeniedMessage,
  hasProviderAccess,
  requestProviderAccess,
} from '@/common/permissions';
import { listOllamaModels, type OllamaModel } from '@/llm/ollama';
import { formatUsd, ratesFor } from '@/llm/pricing';
import { formatRelative } from '@/common/time';
import { Banner, Nav, Spinner } from '@/ui/components';
import { useAsync, useDataVersion, useSettings } from '@/ui/hooks';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'unknown';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function Settings() {
  const { settings, ready, save } = useSettings();
  const version = useDataVersion();
  const stats = useAsync(() => callDb('stats', {}), [version]);
  const health = useAsync(() => callDb('init', {}), []);

  const [profileDraft, setProfileDraft] = useState('');
  const [profileDirty, setProfileDirty] = useState(false);
  const [seed, setSeed] = useState('');
  const [proposal, setProposal] = useState<ProfileProposal | null>(null);
  const [busy, setBusy] = useState<'bootstrap' | 'refine' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [diagnostics, setDiagnostics] = useState<StoredDiagnostics | null>(null);
  const [diagStatus, setDiagStatus] = useState<string | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);

  useEffect(() => {
    void sendCommand('get-diagnostics').then((d) => setDiagnostics(d as StoredDiagnostics | null));
  }, []);

  /**
   * Asks every open LinkedIn tab for a fresh structure report, then polls
   * briefly for the answer — the content script replies through the worker
   * rather than returning inline, so there is a beat before it lands.
   */
  async function refreshDiagnostics() {
    setDiagBusy(true);
    setDiagStatus(null);
    try {
      const { asked } = (await sendCommand('run-diagnostics')) as { asked: number };
      if (asked === 0) {
        setDiagStatus(
          'No LinkedIn tab is being watched. Open linkedin.com/feed and reload it, then try again.',
        );
        return;
      }
      const before = diagnostics?.at ?? 0;
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 400));
        const next = (await sendCommand('get-diagnostics')) as StoredDiagnostics | null;
        if (next && next.at > before) {
          setDiagnostics(next);
          setDiagStatus(`Report collected from ${asked} tab(s).`);
          return;
        }
      }
      setDiagStatus('Asked, but no report came back. Reload the LinkedIn tab and retry.');
    } catch (err) {
      setDiagStatus(errorMessage(err));
    } finally {
      setDiagBusy(false);
    }
  }

  useEffect(() => {
    if (ready && !profileDirty) setProfileDraft(settings.profile_md);
  }, [ready, settings.profile_md, profileDirty]);

  const [ollamaModels, setOllamaModels] = useState<OllamaModel[] | null>(null);
  const [ollamaStatus, setOllamaStatus] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  const local = isLocalProvider(settings.provider);
  const [providerAccess, setProviderAccess] = useState<boolean | null>(null);

  // Reflects what Chrome has actually granted, not what we last asked for.
  useEffect(() => {
    if (!ready) return;
    void hasProviderAccess(settings.provider, settings.ollama_base_url).then(setProviderAccess);
  }, [ready, settings.provider, settings.ollama_base_url]);
  const models = ratesFor(settings.provider);
  const keyField = settings.provider === 'anthropic' ? 'anthropic_api_key' : 'openai_api_key';
  const apiKey =
    settings.provider === 'anthropic' ? settings.anthropic_api_key : settings.openai_api_key;

  function switchProvider(provider: LlmProviderId) {
    // The permission request goes FIRST, and this function is deliberately not
    // `async` above it.
    //
    // Chrome only honours `permissions.request()` inside a live user gesture,
    // and an `await` before it spends that gesture — the call then resolves
    // false with no prompt ever shown, which looks exactly like the user
    // declining something they were never asked. Saving the setting first is
    // what caused that, so the save happens in the callback instead.
    //
    // Declining for real is fine and is not an error: everything except the
    // sorting pass keeps working.
    void requestProviderAccess(provider, settings.ollama_base_url).then(async (granted) => {
      setProviderAccess(granted);
      await save({ provider, model: DEFAULT_MODEL[provider] });
      setOllamaModels(null);
      setOllamaStatus(null);
    });
  }

  /**
   * Doubles as the connection test: if this returns, the server is reachable
   * from the extension and we know exactly which models are installed.
   */
  async function probeOllama() {
    setProbing(true);
    setOllamaStatus(null);
    try {
      const found = await listOllamaModels(settings.ollama_base_url);
      setOllamaModels(found);
      setOllamaStatus(
        found.length === 0
          ? 'Connected, but no models are installed. Try: ollama pull qwen2.5:7b'
          : `Connected — ${found.length} model${found.length === 1 ? '' : 's'} installed.`,
      );
      if (found.length > 0 && !found.some((m) => m.name === settings.model)) {
        await save({ model: found[0]!.name });
      }
    } catch (err) {
      setOllamaModels(null);
      setOllamaStatus(errorMessage(err));
    } finally {
      setProbing(false);
    }
  }

  async function runProfilePass(kind: 'bootstrap' | 'refine') {
    setBusy(kind);
    setError(null);
    setProposal(null);
    try {
      const result =
        kind === 'bootstrap'
          ? await callDb('bootstrapProfile', { settings, seed })
          : await callDb('refineProfile', { settings });
      setProposal(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function saveProfile() {
    await save({ profile_md: profileDraft });
    setProfileDirty(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  }

  async function wipe() {
    await callDb('wipe', {});
    setConfirmWipe(false);
    stats.reload();
  }

  return (
    <>
      <Nav active="settings" />
      <main className="page">
        <h1 style={{ marginBottom: 18 }}>Settings</h1>

        {health.data && !health.data.persisted ? (
          <Banner tone="error">
            Storage is running in memory only — OPFS was not available, so captures will be lost
            when the browser restarts. Check that the browser profile allows site data.
          </Banner>
        ) : null}

        {/* ------------------------------------------------------------ capture */}
        <section className="panel">
          <h2>Capture</h2>
          <p className="hint" style={{ marginBottom: 14 }}>
            Posts are read from the LinkedIn page as you scroll past them. The extension never
            scrolls, clicks, fetches, follows, or posts on your behalf.
          </p>

          <div className="check">
            <input
              id="capture"
              type="checkbox"
              checked={settings.capture_enabled}
              onChange={(e) => save({ capture_enabled: e.target.checked })}
            />
            <div>
              <label htmlFor="capture">Capture posts while I browse LinkedIn</label>
              <p className="hint">Turn this off to make the content script inert.</p>
            </div>
          </div>

          <div className="check">
            <input
              id="indicator"
              type="checkbox"
              checked={settings.show_capture_indicator}
              onChange={(e) => save({ show_capture_indicator: e.target.checked })}
            />
            <div>
              <label htmlFor="indicator">Show the capture panel on LinkedIn</label>
              <p className="hint">
                A small counter in the bottom-right corner. Click it to expand a live list of the
                posts just read, with the fields pulled from each — including a warning when a post
                only partly parsed. The toolbar icon badges the day's total either way.
              </p>
            </div>
          </div>

          <div className="check">
            <input
              id="html"
              type="checkbox"
              checked={settings.keep_html_snippets}
              onChange={(e) => save({ keep_html_snippets: e.target.checked })}
            />
            <div>
              <label htmlFor="html">Keep a small HTML snippet per post</label>
              <p className="hint">
                Costs disk, but lets a post be re-parsed if LinkedIn changes its markup and a field
                stops being captured.
              </p>
            </div>
          </div>
        </section>

        {/* ---------------------------------------------------------- llm access */}
        <section className="panel">
          <h2>Model access</h2>
          <p className="hint" style={{ marginBottom: 14 }}>
            {local
              ? 'Paranoid mode: sorting runs against a model on this machine. Nothing leaves the computer at all — no key, no account, no cost.'
              : 'Sorting calls go from this browser straight to your own account. There is no server in between — your key is stored locally and is never synced.'}
          </p>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="provider">Provider</label>
              <select
                id="provider"
                value={settings.provider}
                onChange={(e) => switchProvider(e.target.value as LlmProviderId)}
              >
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
                <option value="ollama">Ollama (local, no key)</option>
              </select>
              {providerAccess === false ? (
                <p className="hint">
                  {accessDeniedMessage(settings.provider)}{' '}
                  <button
                    className="ghost small"
                    onClick={() => switchProvider(settings.provider)}
                  >
                    Ask again
                  </button>
                </p>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="model">Model</label>
              <input
                id="model"
                type="text"
                list="model-options"
                value={settings.model}
                onChange={(e) => save({ model: e.target.value })}
              />
              <datalist id="model-options">
                {(local ? (ollamaModels ?? []).map((m) => m.name) : Object.keys(models)).map(
                  (model) => (
                    <option key={model} value={model} />
                  ),
                )}
              </datalist>
              <p className="hint">
                {local
                  ? ollamaModels
                    ? `${ollamaModels.length} installed model(s) detected.`
                    : 'Press Test connection to list what you have installed.'
                  : models[settings.model]
                    ? `About $${models[settings.model]!.input}/M input, $${models[settings.model]!.output}/M output.`
                    : 'Unknown model — cost estimates will fall back to a rough default.'}
              </p>
            </div>
          </div>

          {local ? (
            <>
              <div className="field">
                <label htmlFor="ollama-url">Ollama server</label>
                <div className="row">
                  <input
                    id="ollama-url"
                    type="text"
                    spellCheck={false}
                    value={settings.ollama_base_url}
                    onChange={(e) => save({ ollama_base_url: e.target.value })}
                  />
                  <button onClick={probeOllama} disabled={probing} style={{ flexShrink: 0 }}>
                    {probing ? <Spinner /> : null} Test connection
                  </button>
                </div>
                {ollamaStatus ? (
                  <p
                    className="hint"
                    style={{ color: ollamaModels ? 'var(--good)' : 'var(--bad)' }}
                  >
                    {ollamaStatus}
                  </p>
                ) : (
                  <p className="hint">
                    Ollama must allow requests from this extension. Start it with{' '}
                    <code className="mono">OLLAMA_ORIGINS='chrome-extension://*' ollama serve</code>{' '}
                    if the test fails.
                  </p>
                )}
              </div>

              {ollamaModels && ollamaModels.length > 0 ? (
                <div className="row row--wrap" style={{ marginBottom: 14 }}>
                  {ollamaModels.map((m) => (
                    <button
                      key={m.name}
                      className={settings.model === m.name ? 'primary' : ''}
                      onClick={() => save({ model: m.name })}
                    >
                      {m.name}
                      {m.parameter_size ? ` · ${m.parameter_size}` : ''}
                    </button>
                  ))}
                </div>
              ) : null}

              <p className="hint" style={{ marginBottom: 14 }}>
                A local 7B model is noticeably slower and blunter at this job than a hosted
                Haiku-class one — expect rougher bucket names and less reliable dedup. Start with a
                batch size of 10–15; local context windows are small, and an oversized batch is the
                usual cause of a failed pass.
              </p>
            </>
          ) : (
            <div className="field">
              <label htmlFor="key">API key</label>
              <input
                id="key"
                type="password"
                autoComplete="off"
                placeholder={settings.provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'}
                value={apiKey}
                onChange={(e) => save({ [keyField]: e.target.value })}
              />
            </div>
          )}

          <div className="grid-2">
            <div className="field">
              <label htmlFor="batch">Posts per request</label>
              <input
                id="batch"
                type="number"
                min={5}
                max={50}
                value={settings.batch_size}
                onChange={(e) => save({ batch_size: Number(e.target.value) })}
              />
              <p className="hint">
                {local
                  ? 'Keep this low for local models — 10–15. An oversized batch overflows the context window.'
                  : 'Bigger batches are cheaper per post. Drop this if responses get truncated.'}
              </p>
            </div>
            <div className="field">
              <label htmlFor="threshold">"Worth reading" starts at</label>
              <input
                id="threshold"
                type="number"
                min={1}
                max={10}
                value={settings.worth_reading_threshold}
                onChange={(e) => save({ worth_reading_threshold: Number(e.target.value) })}
              />
              <p className="hint">Usefulness score a story needs to make the short list.</p>
            </div>
          </div>

          <div className="check">
            <input
              id="auto"
              type="checkbox"
              checked={settings.auto_organize}
              onChange={async (e) => {
                await save({ auto_organize: e.target.checked });
                await sendCommand('settings-changed');
              }}
            />
            <div>
              <label htmlFor="auto">Sort new posts automatically, a few times a day</label>
              <p className="hint">
                {local
                  ? 'Off by default: a local pass will spin up the model and use the machine, so it should be your call.'
                  : 'Off by default: every pass spends your money, so it should be your call.'}
              </p>
            </div>
          </div>
        </section>

        {/* -------------------------------------------------------------- profile */}
        <section className="panel">
          <h2>Your profile</h2>
          <p className="hint" style={{ marginBottom: 14 }}>
            This is the taste model. It is plain Markdown, it is yours to edit, and it is the only
            thing deciding what counts as useful. Buckets are derived from it, so changing it
            reshapes the digest.
          </p>

          <div className="field">
            <textarea
              value={profileDraft}
              onChange={(e) => {
                setProfileDraft(e.target.value);
                setProfileDirty(true);
              }}
              placeholder="# Profile&#10;&#10;## Who I am&#10;…"
            />
          </div>

          <div className="row row--wrap">
            <button className="primary" onClick={saveProfile} disabled={!profileDirty}>
              Save profile
            </button>
            <button onClick={() => runProfilePass('bootstrap')} disabled={busy !== null}>
              {busy === 'bootstrap' ? <Spinner /> : null} Draft from my activity
            </button>
            <button
              onClick={() => runProfilePass('refine')}
              disabled={busy !== null || !settings.profile_md.trim()}
            >
              {busy === 'refine' ? <Spinner /> : null} Propose updates
            </button>
            {saved ? <span className="pill pill--good">saved</span> : null}
            {profileDirty ? <span className="pill pill--warn">unsaved changes</span> : null}
          </div>

          <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor="seed">Seed description (optional)</label>
            <input
              id="seed"
              type="text"
              placeholder="e.g. backend engineer, distributed systems, hiring for a small team"
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
            />
            <p className="hint">
              Used only by "Draft from my activity", for when there isn't much captured activity
              yet.
            </p>
          </div>

          {error ? <Banner tone="error">{error}</Banner> : null}

          {proposal ? (
            <div className="panel" style={{ marginTop: 16, marginBottom: 0 }}>
              <h3>Proposed profile</h3>
              <p className="hint">
                Based on {proposal.based_on_activity} recorded interactions across{' '}
                {proposal.based_on_posts} posts. Nothing is saved until you accept and press Save.
              </p>
              {proposal.changes.length > 0 ? (
                <ul className="changes">
                  {proposal.changes.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              ) : (
                <p className="hint">The model proposed no changes.</p>
              )}
              <div className="diff" style={{ marginTop: 12 }}>
                {proposal.proposed_md}
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <button
                  className="primary"
                  onClick={() => {
                    setProfileDraft(proposal.proposed_md);
                    setProfileDirty(true);
                    setProposal(null);
                  }}
                >
                  Load into editor
                </button>
                <button className="ghost" onClick={() => setProposal(null)}>
                  Discard
                </button>
              </div>
            </div>
          ) : null}
        </section>

        {/* --------------------------------------------------------- diagnostics */}
        <section className="panel">
          <h2>Capture diagnostics</h2>
          <p className="hint" style={{ marginBottom: 14 }}>
            A structure-only report of what a LinkedIn page actually contains — tag and class
            names, attribute names, text lengths. No post text, no names, no URLs. Use it when
            capture finds nothing, so the selectors can be corrected against the real markup.
          </p>

          <div className="row row--wrap" style={{ marginBottom: 12 }}>
            <button onClick={refreshDiagnostics} disabled={diagBusy}>
              {diagBusy ? <Spinner /> : null} Collect from LinkedIn tab
            </button>
            {diagnostics ? (
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(diagnostics.report);
                    setDiagStatus('Copied to clipboard.');
                  } catch {
                    setDiagStatus('Could not reach the clipboard — select the text below instead.');
                  }
                }}
              >
                Copy report
              </button>
            ) : null}
            <div className="spacer" />
            {diagnostics ? (
              <span className="faint small">
                {diagnostics.url} · {formatRelative(diagnostics.at)}
              </span>
            ) : null}
          </div>

          {diagStatus ? <p className="hint">{diagStatus}</p> : null}

          {diagnostics ? (
            <textarea
              readOnly
              value={diagnostics.report}
              onFocus={(e) => e.currentTarget.select()}
              style={{ minHeight: 260 }}
            />
          ) : (
            <p className="hint">
              Nothing collected yet. Open LinkedIn, scroll a little, then press Collect.
            </p>
          )}
        </section>

        {/* ------------------------------------------------------------ your data */}
        <section className="panel">
          <h2>Your data</h2>
          {stats.data ? (
            <div className="summary" style={{ marginBottom: 14 }}>
              <div className="summary__stat">
                <span className="summary__value">{stats.data.total_posts.toLocaleString()}</span>
                <span className="summary__label">posts archived</span>
              </div>
              <div className="summary__stat">
                <span className="summary__value">{stats.data.reseen_posts.toLocaleString()}</span>
                <span className="summary__label">seen more than once</span>
              </div>
              <div className="summary__stat">
                <span className="summary__value">{stats.data.linked_posts.toLocaleString()}</span>
                <span className="summary__label">with a link back</span>
              </div>
              <div className="summary__stat">
                <span className="summary__value">{stats.data.analyzed_posts.toLocaleString()}</span>
                <span className="summary__label">sorted</span>
              </div>
              <div className="summary__stat">
                <span className="summary__value">{stats.data.total_activity.toLocaleString()}</span>
                <span className="summary__label">interactions recorded</span>
              </div>
              <div className="summary__stat">
                <span className="summary__value">{formatBytes(stats.data.db_bytes)}</span>
                <span className="summary__label">on disk</span>
              </div>
            </div>
          ) : (
            <p className="hint">Loading…</p>
          )}
          {stats.data && stats.data.total_posts > stats.data.linked_posts ? (
            <p className="hint">
              {(stats.data.total_posts - stats.data.linked_posts).toLocaleString()} posts have no
              permalink — they were captured before the URL parsing was fixed, or LinkedIn never
              rendered one. Re-open{' '}
              <a
                href="https://www.linkedin.com/my-items/saved-posts/"
                target="_blank"
                rel="noreferrer"
              >
                your saved posts
              </a>{' '}
              and scroll to the bottom: re-reading a post now repairs its row in place rather than
              duplicating it. Deleting everything is not required.
            </p>
          ) : null}

          {stats.data?.first_capture_at ? (
            <p className="hint">
              Capturing since {formatRelative(stats.data.first_capture_at)}
              {stats.data.last_capture_at
                ? `, last post ${formatRelative(stats.data.last_capture_at)}`
                : ''}
              .{' '}
              {settings.last_organized_at
                ? `Last sorted ${formatRelative(settings.last_organized_at)}.`
                : ''}
            </p>
          ) : null}

          <div className="row row--wrap" style={{ marginTop: 12 }}>
            <button
              onClick={async () => {
                const { json } = await callDb('exportAll', {});
                const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
                const link = document.createElement('a');
                link.href = url;
                link.download = `feed-organizer-export-${new Date().toISOString().slice(0, 10)}.json`;
                link.click();
                URL.revokeObjectURL(url);
              }}
            >
              Export everything
            </button>
            <button onClick={() => sendCommand('flush')}>Flush pending captures</button>
            <div className="spacer" />
            {confirmWipe ? (
              <>
                <span className="small dim">Delete every captured post permanently?</span>
                <button className="danger" onClick={wipe}>
                  Yes, delete it all
                </button>
                <button className="ghost" onClick={() => setConfirmWipe(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="danger" onClick={() => setConfirmWipe(true)}>
                Delete all data
              </button>
            )}
          </div>
        </section>

        <p className="hint" style={{ textAlign: 'center' }}>
          Everything above lives in this browser profile. There is no account, no server, and no
          telemetry.{' '}
          {local
            ? 'With Ollama selected, not a single byte of your feed leaves this machine.'
            : `Estimated spend is shown per sorting pass — a typical day costs well under ${formatUsd(0.05)} on a Haiku-class model.`}
        </p>
      </main>
    </>
  );
}
