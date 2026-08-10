/**
 * Ollama backend — "paranoid mode".
 *
 * The feed never leaves the machine at all: no key, no account, no egress, no
 * cost. In exchange a 7B model is slower and blunter at this task than a
 * Haiku-class one, so the Settings page says so rather than pretending the
 * three options are interchangeable.
 *
 * Raw fetch, like the OpenAI backend: one request shape doesn't justify a
 * dependency, and Ollama's REST surface is stable and small.
 */
import type { JsonRequest, JsonResponse, LlmProvider } from './provider';
import { parseJson } from './provider';

interface ChatResponse {
  message?: { role?: string; content?: string };
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

export interface OllamaModel {
  name: string;
  size: number;
  parameter_size: string;
}

/**
 * Ollama defaults to a small context window (commonly 4096 tokens) and
 * *silently drops* whatever doesn't fit — which for a 30-post batch means the
 * model quietly scores half the posts it was shown. So `num_ctx` is sized from
 * the actual prompt rather than left to the default.
 */
function contextWindowFor(promptChars: number, maxOutputTokens: number): number {
  // ~3.5 chars per token is a deliberate under-estimate; over-allocating
  // context costs memory, under-allocating costs correctness.
  const needed = promptChars / 3.5 + maxOutputTokens + 512;
  const rounded = 2 ** Math.ceil(Math.log2(Math.max(needed, 1)));
  return Math.min(32_768, Math.max(8_192, rounded));
}

function friendlyError(message: string, model: string, baseUrl: string): string {
  if (/not found|no such model|pull the model/i.test(message)) {
    return `Ollama doesn't have "${model}". Run: ollama pull ${model}`;
  }
  if (/failed to fetch|networkerror|load failed|refused/i.test(message)) {
    // Three different causes produce one indistinguishable browser error, and
    // the old message named only the first. The other two both look like "the
    // server is down" while the server is answering perfectly well.
    return (
      `Can't reach Ollama at ${baseUrl}. Three things cause this:\n\n` +
      `1. It isn't running — start it with: ollama serve\n\n` +
      `2. It's running but rejects this extension. Ollama returns 403 to a ` +
      `chrome-extension:// origin unless you tell it not to. Restart it with:\n` +
      `   OLLAMA_ORIGINS='chrome-extension://*' ollama serve\n\n` +
      `3. This extension hasn't been granted network access to it yet. Pick ` +
      `Ollama again in the Provider dropdown above and accept the browser ` +
      `prompt — model access is optional, so a fresh install doesn't have it.`
    );
  }
  return message;
}

export class OllamaProvider implements LlmProvider {
  readonly id = 'ollama' as const;
  readonly model: string;
  private readonly baseUrl: string;

  constructor(baseUrl: string, model: string) {
    this.baseUrl = (baseUrl || '').trim().replace(/\/+$/, '');
    if (!this.baseUrl) throw new Error('No Ollama server URL configured.');
    this.model = model;
  }

  async requestJson(req: JsonRequest): Promise<JsonResponse> {
    const num_ctx = contextWindowFor(req.system.length + req.user.length, req.maxOutputTokens);

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          stream: false,
          // Ollama takes a JSON Schema here and constrains decoding to it,
          // the same job output_config.format does on the hosted providers.
          format: req.schema,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
          options: {
            num_ctx,
            num_predict: req.maxOutputTokens,
            // Classification wants the most likely answer, not a creative one.
            temperature: 0,
          },
          // Keep the model resident between batches; a reload per batch would
          // dominate the runtime of a pass.
          keep_alive: '10m',
        }),
      });
    } catch (err) {
      throw new Error(
        friendlyError(err instanceof Error ? err.message : String(err), this.model, this.baseUrl),
      );
    }

    const body = (await res.json().catch(() => ({}))) as ChatResponse;
    if (!res.ok || body.error) {
      throw new Error(
        friendlyError(body.error ?? `Ollama request failed (HTTP ${res.status}).`, this.model, this.baseUrl),
      );
    }

    if (body.done_reason === 'length') {
      throw new Error(
        'The local model hit its output limit mid-batch. Lower the batch size in Settings and retry.',
      );
    }

    return {
      data: parseJson(body.message?.content ?? ''),
      input_tokens: body.prompt_eval_count ?? 0,
      output_tokens: body.eval_count ?? 0,
      cached_input_tokens: 0,
    };
  }
}

/**
 * Lists the models actually installed, so Settings can offer a real choice
 * instead of asking the user to remember a tag. Doubles as the connection test.
 */
export async function listOllamaModels(baseUrl: string): Promise<OllamaModel[]> {
  const url = `${(baseUrl || '').trim().replace(/\/+$/, '')}/api/tags`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(
      friendlyError(err instanceof Error ? err.message : String(err), '', baseUrl),
    );
  }
  if (!res.ok) throw new Error(`Ollama responded with HTTP ${res.status} at ${url}`);

  const body = (await res.json()) as {
    models?: { name?: string; size?: number; details?: { parameter_size?: string } }[];
  };
  return (body.models ?? [])
    .map((m) => ({
      name: m.name ?? '',
      size: m.size ?? 0,
      parameter_size: m.details?.parameter_size ?? '',
    }))
    .filter((m) => m.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}
