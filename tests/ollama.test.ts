import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaProvider, listOllamaModels } from '@/llm/ollama';
import { ORGANIZE_SCHEMA } from '@/llm/prompts';

interface Captured {
  url: string;
  body: Record<string, unknown>;
}

function stubFetch(
  respond: (captured: Captured) => { status?: number; json: unknown },
): Captured[] {
  const calls: Captured[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const captured: Captured = {
      url: String(url),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    };
    calls.push(captured);
    const { status = 200, json } = respond(captured);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => json,
    } as Response;
  });
  return calls;
}

const OK_RESPONSE = {
  message: { role: 'assistant', content: '{"buckets":[],"posts":[]}' },
  done_reason: 'stop',
  prompt_eval_count: 5210,
  eval_count: 840,
};

function request(overrides: Partial<Parameters<OllamaProvider['requestJson']>[0]> = {}) {
  return {
    system: 'sys',
    user: 'user',
    schema: ORGANIZE_SCHEMA,
    maxOutputTokens: 2000,
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('OllamaProvider', () => {
  it('posts to the chat endpoint on the configured server', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://127.0.0.1:11434', 'qwen2.5:7b').requestJson(request());
    expect(calls[0]!.url).toBe('http://127.0.0.1:11434/api/chat');
    expect(calls[0]!.body.model).toBe('qwen2.5:7b');
    expect(calls[0]!.body.stream).toBe(false);
  });

  it('tolerates a trailing slash on the server url', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://localhost:11434///', 'm').requestJson(request());
    expect(calls[0]!.url).toBe('http://localhost:11434/api/chat');
  });

  it('passes the JSON schema through so decoding is constrained', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://x', 'm').requestJson(request());
    expect(calls[0]!.body.format).toEqual(ORGANIZE_SCHEMA);
  });

  it('sizes num_ctx to the prompt instead of trusting the default', async () => {
    // Ollama's default context is commonly 4096 and it silently drops the
    // overflow — which would mean scoring only part of a batch.
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    const bigBatch = 'x'.repeat(30 * 700); // ~30 posts at the excerpt limit
    await new OllamaProvider('http://x', 'm').requestJson(request({ user: bigBatch }));

    const options = calls[0]!.body.options as { num_ctx: number };
    expect(options.num_ctx).toBeGreaterThan(bigBatch.length / 3.5);
    expect(options.num_ctx).toBeGreaterThan(4096);
  });

  it('never asks for more context than a consumer machine can hold', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://x', 'm').requestJson(request({ user: 'y'.repeat(5_000_000) }));
    expect((calls[0]!.body.options as { num_ctx: number }).num_ctx).toBe(32_768);
  });

  it('still reserves a floor of context for tiny prompts', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://x', 'm').requestJson(request({ user: 'hi' }));
    expect((calls[0]!.body.options as { num_ctx: number }).num_ctx).toBe(8192);
  });

  it('decodes deterministically — this is classification, not writing', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://x', 'm').requestJson(request());
    expect((calls[0]!.body.options as { temperature: number }).temperature).toBe(0);
  });

  it('keeps the model resident so a pass does not reload it per batch', async () => {
    const calls = stubFetch(() => ({ json: OK_RESPONSE }));
    await new OllamaProvider('http://x', 'm').requestJson(request());
    expect(calls[0]!.body.keep_alive).toBe('10m');
  });

  it('reports token counts so the UI can show real usage', async () => {
    stubFetch(() => ({ json: OK_RESPONSE }));
    const res = await new OllamaProvider('http://x', 'm').requestJson(request());
    expect(res.input_tokens).toBe(5210);
    expect(res.output_tokens).toBe(840);
    expect(res.data).toEqual({ buckets: [], posts: [] });
  });

  it('explains how to install a model that is not pulled', async () => {
    stubFetch(() => ({ status: 404, json: { error: 'model "llama9" not found, try pulling it' } }));
    await expect(
      new OllamaProvider('http://x', 'llama9').requestJson(request()),
    ).rejects.toThrow(/ollama pull llama9/);
  });

  it('explains an unreachable server rather than surfacing "Failed to fetch"', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      new OllamaProvider('http://127.0.0.1:11434', 'm').requestJson(request()),
    ).rejects.toThrow(/Can't reach Ollama at http:\/\/127\.0\.0\.1:11434/);
  });

  it('names all three causes, because the browser error cannot tell them apart', async () => {
    // "Failed to fetch" is what Chrome reports whether the server is down, the
    // server is refusing the extension's origin, or the extension was never
    // granted access to the host. Naming only the first sends people to restart
    // a server that is already answering.
    globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
    const error = await listOllamaModels('http://127.0.0.1:11434').catch((e: Error) => e.message);
    expect(error).toMatch(/ollama serve/);
    expect(error).toMatch(/OLLAMA_ORIGINS/);
    expect(error).toMatch(/chrome-extension/);
    expect(error).toMatch(/prompt|permission|access/i);
  });

  it('tells the user to shrink the batch when output is truncated', async () => {
    stubFetch(() => ({ json: { ...OK_RESPONSE, done_reason: 'length' } }));
    await expect(new OllamaProvider('http://x', 'm').requestJson(request())).rejects.toThrow(
      /batch size/i,
    );
  });

  it('refuses to construct without a server url', () => {
    expect(() => new OllamaProvider('  ', 'm')).toThrow(/server URL/i);
  });
});

describe('listOllamaModels', () => {
  it('returns installed models, sorted and normalised', async () => {
    stubFetch(() => ({
      json: {
        models: [
          { name: 'qwen2.5:7b', size: 4_700_000_000, details: { parameter_size: '7.6B' } },
          { name: 'gemma3:4b', size: 3_300_000_000, details: {} },
          { name: '', size: 0 },
        ],
      },
    }));
    const models = await listOllamaModels('http://127.0.0.1:11434');
    expect(models.map((m) => m.name)).toEqual(['gemma3:4b', 'qwen2.5:7b']);
    expect(models[1]!.parameter_size).toBe('7.6B');
  });

  it('reports an empty install rather than throwing', async () => {
    stubFetch(() => ({ json: {} }));
    expect(await listOllamaModels('http://x')).toEqual([]);
  });

  it('surfaces a friendly error when the server is down', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(listOllamaModels('http://127.0.0.1:11434')).rejects.toThrow(/Can't reach Ollama/);
  });
});
