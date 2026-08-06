import { describe, expect, it } from 'vitest';
import { accessDeniedMessage, originsFor } from '@/common/permissions';

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';

describe('originsFor', () => {
  it('asks only for the host the chosen provider actually uses', () => {
    expect(originsFor('anthropic', DEFAULT_OLLAMA)).toEqual(['https://api.anthropic.com/*']);
    expect(originsFor('openai', DEFAULT_OLLAMA)).toEqual(['https://api.openai.com/*']);
  });

  it('never asks for a provider the user did not pick', () => {
    // The whole point: choosing Ollama must not request access to Anthropic.
    expect(originsFor('ollama', DEFAULT_OLLAMA)).not.toContain('https://api.anthropic.com/*');
    expect(originsFor('anthropic', DEFAULT_OLLAMA)).not.toContain('http://127.0.0.1/*');
  });

  it('follows the Ollama url the user configured, port and all', () => {
    // A match pattern cannot carry a port, so the host is what matters.
    expect(originsFor('ollama', 'http://127.0.0.1:11434')).toEqual(['http://127.0.0.1/*']);
    expect(originsFor('ollama', 'http://localhost:11434')).toEqual(['http://localhost/*']);
    expect(originsFor('ollama', 'http://box.local:11434')).toEqual(['http://box.local/*']);
  });

  it('falls back to both loopback names when the url is unusable', () => {
    expect(originsFor('ollama', 'not a url')).toEqual([
      'http://127.0.0.1/*',
      'http://localhost/*',
    ]);
    expect(originsFor('ollama', '')).toEqual(['http://127.0.0.1/*', 'http://localhost/*']);
  });

  it('emits patterns Chrome will accept', () => {
    for (const provider of ['anthropic', 'openai', 'ollama'] as const) {
      for (const origin of originsFor(provider, DEFAULT_OLLAMA)) {
        expect(origin).toMatch(/^https?:\/\/[^/:]+\/\*$/);
      }
    }
  });
});

describe('accessDeniedMessage', () => {
  it('names the host, and says the rest of the tool still works', () => {
    for (const provider of ['anthropic', 'openai', 'ollama'] as const) {
      const message = accessDeniedMessage(provider);
      expect(message).toMatch(/capture, search and topics/i);
      expect(message.length).toBeGreaterThan(60);
    }
    expect(accessDeniedMessage('anthropic')).toContain('api.anthropic.com');
    expect(accessDeniedMessage('ollama')).toContain('Ollama');
  });
});
