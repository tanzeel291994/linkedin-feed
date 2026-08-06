/**
 * A deliberately narrow provider seam: one call shape, JSON in, JSON out.
 *
 * Everything this extension asks a model to do is "read these posts, return
 * this JSON", so the interface doesn't need tools, streaming, or multi-turn.
 * Keeping it this small is what makes a future local-model ("paranoid mode")
 * backend a drop-in rather than a rewrite.
 */
import type { LlmProviderId, Settings } from '@/common/types';
import { estimateCost } from './pricing';

export interface JsonRequest {
  /** Stable, cacheable prefix: instructions + taste profile + bucket vocabulary. */
  system: string;
  /** Volatile part: the batch itself. */
  user: string;
  /** JSON Schema the response is constrained to. */
  schema: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface JsonResponse {
  data: unknown;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  readonly model: string;
  requestJson(req: JsonRequest): Promise<JsonResponse>;
}

export function costOf(provider: LlmProvider, res: JsonResponse): number {
  return estimateCost(
    provider.id,
    provider.model,
    res.input_tokens,
    res.output_tokens,
    res.cached_input_tokens,
  );
}

/** Parses a model response that the schema says is JSON, with a clear error if it isn't. */
export function parseJson<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Some providers wrap JSON in a fenced block despite the schema.
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced?.[1]) return JSON.parse(fenced[1]) as T;
    throw new Error(`Model returned text that is not valid JSON: ${raw.slice(0, 200)}`);
  }
}

export async function createProvider(settings: Settings): Promise<LlmProvider> {
  switch (settings.provider) {
    case 'anthropic': {
      const { AnthropicProvider } = await import('./anthropic');
      return new AnthropicProvider(settings.anthropic_api_key, settings.model);
    }
    case 'openai': {
      const { OpenAIProvider } = await import('./openai');
      return new OpenAIProvider(settings.openai_api_key, settings.model);
    }
    case 'ollama': {
      const { OllamaProvider } = await import('./ollama');
      return new OllamaProvider(settings.ollama_base_url, settings.model);
    }
  }
}
