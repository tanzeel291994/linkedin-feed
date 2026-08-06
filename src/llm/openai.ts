/**
 * OpenAI backend — a secondary option so "bring your own key" isn't
 * single-vendor.
 *
 * Uses raw fetch against the Chat Completions API rather than pulling in
 * another SDK: this is one request shape, and an extension bundle is a bad
 * place to add a dependency for it. The model id is whatever the user typed in
 * Settings, so a renamed or retired model shows up as a plain API error rather
 * than as a hardcoded guess going stale.
 */
import type { JsonRequest, JsonResponse, LlmProvider } from './provider';
import { parseJson } from './provider';

const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

interface ChatCompletionResponse {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string };
}

export class OpenAIProvider implements LlmProvider {
  readonly id = 'openai' as const;
  readonly model: string;
  private readonly apiKey: string;

  constructor(apiKey: string, model: string) {
    if (!apiKey.trim()) throw new Error('No OpenAI API key configured.');
    this.apiKey = apiKey;
    this.model = model;
  }

  async requestJson(req: JsonRequest): Promise<JsonResponse> {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        max_completion_tokens: req.maxOutputTokens,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'feed_organizer_result', strict: true, schema: req.schema },
        },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as ChatCompletionResponse;
    if (!res.ok) {
      throw new Error(body.error?.message ?? `OpenAI request failed (HTTP ${res.status}).`);
    }

    const choice = body.choices?.[0];
    if (choice?.finish_reason === 'length') {
      throw new Error(
        'The model hit the output limit mid-batch. Lower the batch size in Settings and retry.',
      );
    }

    return {
      data: parseJson(choice?.message?.content ?? ''),
      input_tokens: body.usage?.prompt_tokens ?? 0,
      output_tokens: body.usage?.completion_tokens ?? 0,
      cached_input_tokens: body.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    };
  }
}
