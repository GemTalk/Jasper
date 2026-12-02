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

  it('selects ordinary text, so typing replaces it', () => {
    const { view } = mountOmniView({});

    view.onMessage({ data: { command: 'focusInput', seed: 'printOn:' } });

    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 'printOn:'.length]);
  });

  it('selects a selected binary selector that ends in >>, since it names no class', () => {
    const { view } = mountOmniView({});

    view.onMessage({ data: { command: 'focusInput', seed: '>>' } });

    expect([input().selectionStart, input().selectionEnd]).toEqual([0, '>>'.length]);
  });

  it('puts the caret after a class to search inside, so typing adds the selector', () => {
    const { view } = mountOmniView({});

    view.onMessage({ data: { command: 'focusInput', seed: 'Object class>>' } });

    const end = 'Object class>>'.length;
    expect([input().selectionStart, input().selectionEnd]).toEqual([end, end]);
  });

  it('switches to the Methods tab for a class to search inside, from a tab that lists no methods', () => {
    const { view, posted } = mountOmniView({ categories: [], scopeId: 'classes' });

    view.onMessage({ data: { command: 'focusInput', seed: 'Object>>' } });

    expect(posted).toContainEqual({ command: 'setScope', scopeId: 'methods' });
    expect(posted).toContainEqual({ command: 'query', value: 'Object>>' });
  });

  it('turns regex mode off and lands on the Methods tab in one step, for a class to search inside', () => {
    const { view, posted } = mountOmniView({ categories: [], regex: true, regexAvailable: true });

    view.onMessage({ data: { command: 'focusInput', seed: 'Object class>>' } });

    expect(posted).toContainEqual({ command: 'toggleRegex', scopeId: 'methods' });
    expect(posted.map((m) => m.command)).not.toContain('setScope');
    expect(posted).toContainEqual({ command: 'query', value: 'Object class>>' });
  });

  it('leaves the tab and regex mode alone for ordinary text', () => {
    const { view, posted } = mountOmniView({ categories: [], scopeId: 'classes', regex: true });

    view.onMessage({ data: { command: 'focusInput', seed: 'printOn:' } });

    expect(posted.map((m) => m.command)).not.toContain('setScope');
    expect(posted.map((m) => m.command)).not.toContain('toggleRegex');
  });

  it('does not ask for the Methods tab when it is already showing', () => {
    const { view, posted } = mountOmniView({ categories: [], scopeId: 'methods' });

    view.onMessage({ data: { command: 'focusInput', seed: 'Object>>' } });

    expect(posted.map((m) => m.command)).not.toContain('setScope');
  });
});
