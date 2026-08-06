/**
 * Per-model rates, USD per million tokens, used only to show the user what a
 * pass actually cost. Rates change; this is an estimate shown as an estimate.
 * Local providers are free, and the UI says "ran locally" rather than "$0.00".
 */
import { isLocalProvider, type LlmProviderId } from '@/common/types';

export interface Rate {
  input: number;
  output: number;
}

export const ANTHROPIC_RATES: Record<string, Rate> = {
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-5': { input: 3, output: 15 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
};

export const OPENAI_RATES: Record<string, Rate> = {
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1': { input: 2, output: 8 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
};

const FALLBACK: Rate = { input: 1, output: 5 };
const FREE: Rate = { input: 0, output: 0 };

export function rateFor(provider: LlmProviderId, model: string): Rate {
  if (isLocalProvider(provider)) return FREE;
  const table = provider === 'anthropic' ? ANTHROPIC_RATES : OPENAI_RATES;
  return table[model] ?? FALLBACK;
}

export function ratesFor(provider: LlmProviderId): Record<string, Rate> {
  if (provider === 'anthropic') return ANTHROPIC_RATES;
  if (provider === 'openai') return OPENAI_RATES;
  return {};
}

export function estimateCost(
  provider: LlmProviderId,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
): number {
  const rate = rateFor(provider, model);
  // Cache reads bill at roughly a tenth of the input rate.
  const billableInput = Math.max(0, inputTokens - cachedInputTokens) + cachedInputTokens * 0.1;
  return (billableInput * rate.input + outputTokens * rate.output) / 1_000_000;
}

export function formatUsd(amount: number): string {
  if (amount === 0) return '$0.00';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}
