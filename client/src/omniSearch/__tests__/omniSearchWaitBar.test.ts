// @vitest-environment jsdom
/** GemStone Search's progress bar for a search waiting for a user's run, and the tab highlight
 *  that goes with it, on the real page. */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadOmniView, mountOmniView } from './omniViewHarness';

beforeAll(() => loadOmniView());

describe('GemStone Search view — waiting for a run', () => {
  const bar = () => document.getElementById('waitbar') as HTMLElement;

  it('shows a progress bar while a search waits for a run, and hides it when the wait ends', () => {
    const { view } = mountOmniView();
    expect(bar().hidden).toBe(true);

    view.onMessage({ data: { command: 'waiting', on: true } });
    expect(bar().hidden).toBe(false);
    expect(bar().getAttribute('role')).toBe('progressbar');

    view.onMessage({ data: { command: 'waiting', on: false } });
    expect(bar().hidden).toBe(true);
  });

  it('draws the bar along the top of the results, not in the search box, whose focused border would hide it', () => {
    mountOmniView();

    expect(bar().closest('#field')).toBeNull();
    expect(bar().parentElement?.id).toBe('body');
    expect(bar().parentElement?.firstElementChild).toBe(bar());
  });

  it('hides the bar when the panel resets to another session', () => {
    const { view } = mountOmniView();
    view.onMessage({ data: { command: 'waiting', on: true } });

    view.onMessage({ data: { command: 'reset' } });

    expect(bar().hidden).toBe(true);
  });
});

describe('GemStone Search view — clicking a scope tab', () => {
  const CATEGORIES = [
    { id: 'classes', label: 'Classes' },
    { id: 'source', label: 'Source', explicitOnly: true },
  ];
  const tab = (label: string) =>
    Array.from(document.querySelectorAll('#tabs .tab')).find((t) => t.textContent === label)!;

  it('highlights the tab clicked straight away, before its search answers', () => {
    const { view, posted } = mountOmniView();
    view.renderTabs(CATEGORIES, null);

    (tab('Source') as HTMLElement).click();

    expect(posted).toContainEqual(
      expect.objectContaining({ command: 'setScope', scopeId: 'source' }),
    );
    expect(tab('Source').classList.contains('active')).toBe(true);
    expect(tab('All').classList.contains('active')).toBe(false);
  });
});
