/**
 * Anthropic backend.
 *
 * The request goes straight from this browser to the user's own Anthropic
 * account — there is no server in between, which is why the SDK needs
 * `dangerouslyAllowBrowser`. The usual objection to that flag is "you'll leak
 * your key to your users"; here the user *is* the key holder, and the key never
 * leaves `chrome.storage.local` on their machine.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { JsonRequest, JsonResponse, LlmProvider } from './provider';
import { parseJson } from './provider';

export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly model: string;
  private readonly client: Anthropic;

  constructor(apiKey: string, model: string) {
    if (!apiKey.trim()) throw new Error('No Anthropic API key configured.');
    this.model = model;
    this.client = new Anthropic({
      apiKey,
      // Sends `anthropic-dangerous-direct-browser-access`, which is what makes
      // the CORS preflight succeed from an extension page.
      dangerouslyAllowBrowser: true,
      maxRetries: 3,
    });
  }

  async requestJson(req: JsonRequest): Promise<JsonResponse> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: req.maxOutputTokens,
      system: [
        {
          type: 'text',
          text: req.system,
          // Every batch in a pass shares this prefix. Note that Haiku-class
          // models need a ~4k-token prefix before caching engages, so on a
          // short profile this is a no-op rather than a saving.
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [{ role: 'user', content: req.user }],
      output_config: {
        format: { type: 'json_schema', schema: req.schema },
      },
    });

    if (response.stop_reason === 'refusal') {
      throw new Error(
        'The model declined to classify this batch. Try again, or skip these posts.',
      );
    }
    if (response.stop_reason === 'max_tokens') {
      throw new Error(
        'The model hit the output limit mid-batch. Lower the batch size in Settings and retry.',
      );
    }

    const text = response.content.find((block) => block.type === 'text')?.text ?? '';
    return {
      data: parseJson(text),
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cached_input_tokens: response.usage.cache_read_input_tokens ?? 0,
    };
  }
}
