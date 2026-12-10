// @vitest-environment jsdom
/**
 * What the GemStone Search panel shows for Jasper's settings: the logged-out layout, where Settings is
 * the only scope, the details pane for a selected setting, and the right-click menu on a setting row.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { loadOmniView, mountOmniView } from './omniViewHarness';
import { placeholderFor, renderOmniHtml } from '../omniSearchShared';

beforeAll(loadOmniView);

const SETTINGS_TAB = { id: 'settings', label: 'Settings', explicitOnly: true, cheap: true };
const SOURCE_TAB = { id: 'source', label: 'Source', explicitOnly: true };
const CLASSES_TAB = { id: 'classes', label: 'Classes', explicitOnly: false };

const loggedOut = {
  categories: [SETTINGS_TAB],
  scopeId: 'settings',
  settingsOnly: true,
};

const SETTING_ROW = {
  id: 4,
  label: 'gemstone.omniSearch.matchMode',
  description: 'How a search term matches a name.',
  categoryId: 'settings',
  categoryLabel: 'Setting',
  icon: 'settings-gear',
  ranges: [],
  referenceable: false,
};

const CLASS_ROW = {
  id: 5,
  label: 'Object',
  categoryId: 'classes',
  categoryLabel: 'Class',
  icon: 'symbol-class',
  ranges: [],
  referenceable: false,
};

const DETAILS = {
  key: 'gemstone.omniSearch.matchMode',
  title: 'Omni Search: Match Mode',
  section: 'GemStone Search',
  description: 'How a search term matches a name.',
  value: '"substring"',
  source: 'User',
  defaultValue: '"fuzzy"',
  modified: true,
  options: [
    { value: 'fuzzy', description: 'Letters in order.', current: false },
    { value: 'substring', description: 'One contiguous run.', current: true },
  ],
};

function results(rows: unknown[]) {
  return { rows, shownCount: rows.length, hasMore: false, exact: true, truncations: [] };
}

const tabLabels = (): string[] =>
  Array.from(document.querySelectorAll('#tabs .tab')).map((t) => t.textContent ?? '');

describe('before anyone logs in', () => {
  it('shows only the Settings tab, and says why', () => {
    mountOmniView(loggedOut);
    expect(tabLabels()).toEqual(['Settings']);
    expect(document.body.classList.contains('settings-only')).toBe(true);
    const hint = document.getElementById('scopehint') as HTMLElement;
    expect(hint.style.display).toBe('block');
    expect(hint.textContent).toMatch(/Not logged in/);
  });

  it('does not Tab away from Settings, the only scope there is', () => {
    const { posted } = mountOmniView(loggedOut);
    const input = document.getElementById('query') as HTMLInputElement;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(posted.some((m) => m.command === 'setScope')).toBe(false);
  });

  it('brings back All and the other tabs once someone logs in', () => {
    const { view } = mountOmniView(loggedOut);
    view.onMessage({
      data: {
        command: 'config',
        categories: [CLASSES_TAB, SETTINGS_TAB],
        scopeId: null,
        settingsOnly: false,
      },
    });
    expect(tabLabels()).toEqual(['All', 'Classes', 'Settings']);
    expect(document.body.classList.contains('settings-only')).toBe(false);
  });
});

describe('the Settings tab', () => {
  it('drops the slow-scan marker the other tab-only scopes wear', () => {
    mountOmniView({ categories: [SOURCE_TAB, SETTINGS_TAB], scopeId: null });
    const [source, settings] = Array.from(document.querySelectorAll('#tabs .tab.explicit'));
    expect(source.classList.contains('cheap')).toBe(false);
    expect(settings.classList.contains('cheap')).toBe(true);
  });
});

describe('a selected setting', () => {
  function showDetails(query = '') {
    const { view, posted } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    (document.getElementById('query') as HTMLInputElement).value = query;
    view.renderResults(results([SETTING_ROW]));
    view.onMessage({ data: { command: 'settingPreview', id: 4, setting: DETAILS } });
    return { view, posted, pane: document.getElementById('preview') as HTMLElement };
  }

  it('shows its title, key, value, where the value is set, and the default it overrides', () => {
    const { pane } = showDetails();
    const text = pane.textContent ?? '';
    expect(text).toContain('GemStone Search › Omni Search: Match Mode');
    expect(text).toContain('gemstone.omniSearch.matchMode');
    expect(text).toContain('"substring"');
    expect(text).toContain('User · Modified');
    expect(text).toContain('Default"fuzzy"');
  });

  it('lists every choice and marks the current one', () => {
    const { pane } = showDetails();
    const items = Array.from(pane.querySelectorAll('.setting-options li'));
    expect(items.map((li) => li.classList.contains('current'))).toEqual([false, true]);
    expect(items[1].textContent).toBe('substring (current) — One contiguous run.');
  });

  it('marks each searched word in the description', () => {
    const { pane } = showDetails('term name');
    const marks = Array.from(pane.querySelectorAll('.setting-desc mark')).map((m) => m.textContent);
    expect(marks).toEqual(['term', 'name']);
  });

  it('warns when the setting is deprecated, and says so only then', () => {
    const { view, pane } = showDetails();
    expect(pane.querySelector('.setting-deprecated')).toBeNull();
    view.onMessage({
      data: {
        command: 'settingPreview',
        id: 4,
        setting: { ...DETAILS, deprecationMessage: 'Use gemstone.omniSearch.mode.' },
      },
    });
    expect(pane.querySelector('.setting-deprecated')?.textContent).toBe(
      'Deprecated: Use gemstone.omniSearch.mode.',
    );
  });

  it('ignores details for a row that is no longer selected', () => {
    const { view, pane } = showDetails();
    view.renderResults(results([CLASS_ROW, SETTING_ROW]));
    pane.textContent = '';
    view.onMessage({ data: { command: 'settingPreview', id: 4, setting: DETAILS } });
    expect(pane.textContent).toBe('');
  });

  it('opens on a double-click', () => {
    const { posted } = showDetails();
    const row = document.querySelector('#results .row') as HTMLElement;
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(posted).toContainEqual({ command: 'activate', id: 4, side: false });
  });
});

describe('a setting changed while the panel shows it', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const previewRequests = (posted: Array<Record<string, unknown>>) =>
    posted.filter((m) => m.command === 'preview');

  it('reads the selected setting again, so the pane shows its new value', () => {
    vi.useFakeTimers();
    const { view, posted } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    view.renderResults(results([SETTING_ROW]));
    vi.advanceTimersByTime(500);
    view.onMessage({ data: { command: 'settingPreview', id: 4, setting: DETAILS } });
    posted.length = 0;

    view.onMessage({ data: { command: 'settingsChanged' } });
    vi.advanceTimersByTime(500);

    expect(previewRequests(posted)).toEqual([{ command: 'preview', id: 4 }]);
  });

  it('leaves the pane alone when the selected row is not a setting', () => {
    vi.useFakeTimers();
    const { view, posted } = mountOmniView({ categories: [CLASSES_TAB], scopeId: null });
    view.renderResults(results([CLASS_ROW]));
    view.onMessage({ data: { command: 'preview', id: 5, source: 'Object', title: 'Object' } });
    vi.advanceTimersByTime(500);
    posted.length = 0;

    view.onMessage({ data: { command: 'settingsChanged' } });
    vi.advanceTimersByTime(500);

    expect(previewRequests(posted)).toEqual([]);
  });

  it('leaves the pane alone once a different row is selected', () => {
    vi.useFakeTimers();
    const { view, posted } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    view.renderResults(results([SETTING_ROW]));
    view.onMessage({ data: { command: 'settingPreview', id: 4, setting: DETAILS } });
    view.renderResults(results([CLASS_ROW, SETTING_ROW]));
    vi.advanceTimersByTime(500);
    posted.length = 0;

    view.onMessage({ data: { command: 'settingsChanged' } });
    vi.advanceTimersByTime(500);

    expect(previewRequests(posted)).toEqual([]);
  });

  it('leaves the pane alone when a new search puts a class where the setting row was', () => {
    vi.useFakeTimers();
    const { view, posted } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    view.renderResults(results([SETTING_ROW]));
    view.onMessage({ data: { command: 'settingPreview', id: 4, setting: DETAILS } });
    view.onMessage({
      data: {
        command: 'results',
        ...results([{ ...CLASS_ROW, id: 4 }]),
        categories: [CLASSES_TAB],
        scopeId: null,
      },
    });
    vi.advanceTimersByTime(500);
    posted.length = 0;

    view.onMessage({ data: { command: 'settingsChanged' } });
    vi.advanceTimersByTime(500);

    expect(previewRequests(posted)).toEqual([]);
  });

  it('leaves the pane alone once a class preview replaces the setting', () => {
    vi.useFakeTimers();
    const { view, posted } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    view.renderResults(results([SETTING_ROW]));
    view.onMessage({ data: { command: 'settingPreview', id: 4, setting: DETAILS } });
    view.onMessage({ data: { command: 'preview', id: 4, source: 'Object', title: 'Object' } });
    vi.advanceTimersByTime(500);
    posted.length = 0;

    view.onMessage({ data: { command: 'settingsChanged' } });
    vi.advanceTimersByTime(500);

    expect(previewRequests(posted)).toEqual([]);
  });
});

describe('picking the Settings tab', () => {
  const settingsTab = () =>
    Array.from(document.querySelectorAll('#tabs .tab')).find(
      (t) => t.textContent === 'Settings',
    ) as HTMLElement;

  it('switches to Settings and leaves the box as it is, empty or not', () => {
    const { posted } = mountOmniView({ categories: [CLASSES_TAB, SETTINGS_TAB], scopeId: null });
    settingsTab().click();
    expect((document.getElementById('query') as HTMLInputElement).value).toBe('');
    expect(posted).toEqual([{ command: 'setScope', scopeId: 'settings' }]);
  });

  it('keeps what is already typed', () => {
    const { posted } = mountOmniView({ categories: [CLASSES_TAB, SETTINGS_TAB], scopeId: null });
    (document.getElementById('query') as HTMLInputElement).value = 'timeout';
    settingsTab().click();
    expect((document.getElementById('query') as HTMLInputElement).value).toBe('timeout');
    expect(posted).toEqual([{ command: 'setScope', scopeId: 'settings' }]);
  });

  it('leaves an empty box empty for every other tab', () => {
    const { posted } = mountOmniView({ categories: [CLASSES_TAB, SETTINGS_TAB], scopeId: null });
    (Array.from(document.querySelectorAll('#tabs .tab'))[1] as HTMLElement).click();
    expect(posted).toEqual([{ command: 'setScope', scopeId: 'classes' }]);
  });
});

describe('opening on every setting from the Databases gear', () => {
  it('clears whatever was in the box and searches the empty box', () => {
    const { view, posted } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    const input = document.getElementById('query') as HTMLInputElement;
    input.value = 'Object';
    view.onMessage({ data: { command: 'focusInput', seed: '' } });
    expect(input.value).toBe('');
    expect(posted).toContainEqual({ command: 'query', value: '' });
  });

  it('leaves the box alone when opened with no seed at all', () => {
    const { view } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    const input = document.getElementById('query') as HTMLInputElement;
    input.value = 'Object';
    view.onMessage({ data: { command: 'focusInput' } });
    expect(input.value).toBe('Object');
  });
});

describe('the Settings search box', () => {
  it('tells the user most setting names start with gemstone.', () => {
    expect(placeholderFor('settings')).toMatch(/start with gemstone\./);
  });
});

describe('a setting row', () => {
  it('keeps the whole name visible and shortens the description instead', () => {
    const { view } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    view.renderResults(results([SETTING_ROW, CLASS_ROW]));
    const [settingRow, classRow] = Array.from(document.querySelectorAll('#results .row'));
    expect(settingRow.classList.contains('setting-row')).toBe(true);
    expect(classRow.classList.contains('setting-row')).toBe(false);
    const css = renderOmniHtml({ showPin: false });
    expect(css).toContain('.row.setting-row .label { flex: 0 0 auto;');
  });
});

describe('right-clicking a result', () => {
  function rightClick(el: Element): boolean {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }

  it('offers a setting row its own menu, naming the setting', () => {
    const { view } = mountOmniView({ categories: [SETTINGS_TAB], scopeId: 'settings' });
    view.renderResults(results([SETTING_ROW]));
    const row = document.querySelector('#results .row') as HTMLElement;
    expect(JSON.parse(row.getAttribute('data-vscode-context') ?? '{}')).toEqual({
      webviewSection: 'settingRow',
      settingKey: 'gemstone.omniSearch.matchMode',
      preventDefaultContextMenuItems: true,
    });
    expect(rightClick(row.querySelector('.label') as Element)).toBe(false);
  });

  it('still suppresses the copy/paste menu on a code row', () => {
    const { view } = mountOmniView({ categories: [CLASSES_TAB], scopeId: null });
    view.renderResults(results([CLASS_ROW]));
    const row = document.querySelector('#results .row') as HTMLElement;
    expect(row.hasAttribute('data-vscode-context')).toBe(false);
    expect(rightClick(row)).toBe(true);
  });
});
