import { describe, expect, it } from 'vitest';
import { pickModels } from '../src/llm';

describe('model selection', () => {
  it('picks the newest Sonnet and Haiku, preferring global profiles', () => {
    const ids = [
      'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      'global.anthropic.claude-sonnet-4-6',
      'us.anthropic.claude-sonnet-5',
      'global.anthropic.claude-sonnet-5',
      'global.anthropic.claude-sonnet-5-5',
      'us.anthropic.claude-haiku-4-5-20251001-v1:0',
      'global.anthropic.claude-haiku-4-5-20251001-v1:0',
      'us.anthropic.claude-3-haiku-20240307-v1:0',
      'us.anthropic.claude-opus-5-5',
    ];
    expect(pickModels(ids)).toEqual({ smart: 'global.anthropic.claude-sonnet-5-5', fast: 'global.anthropic.claude-haiku-4-5-20251001-v1:0' });
  });
});
