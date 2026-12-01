// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest';
import { loadOmniView, mountOmniView } from './omniViewHarness';

beforeAll(loadOmniView);

const input = () => document.getElementById('query') as HTMLInputElement;

describe('GemStone Search opened with text to search for', () => {
  it('puts the text in the search field and searches it, as if the user had typed it', () => {
    const { view, posted } = mountOmniView({});

    view.onMessage({ data: { command: 'focusInput', seed: 'printOn:' } });

    expect(input().value).toBe('printOn:');
    expect(posted).toContainEqual({ command: 'query', value: 'printOn:' });
  });

  it('keeps what the user already typed when opened with no text', () => {
    const { view, posted } = mountOmniView({});
    input().value = 'Object';

    view.onMessage({ data: { command: 'focusInput' } });

    expect(input().value).toBe('Object');
    expect(posted.map((m) => m.command)).not.toContain('query');
  });
});
