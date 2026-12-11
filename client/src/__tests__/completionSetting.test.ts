import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { __setConfig, __resetConfig, __configUpdates } from '../__mocks__/vscode';
import {
  completionEnabled,
  completionMiddleware,
  syncWordSuggestionRecordAcrossMachines,
  syncWordSuggestions,
  userSettings,
  type WordSuggestionSettings,
} from '../completionSetting';

const document = { uri: vscode.Uri.parse('file:///x/foo.gs') } as vscode.TextDocument;
const position = {} as vscode.Position;
const context = {} as vscode.CompletionContext;
const token = {} as vscode.CancellationToken;
const serverItems = [{ label: 'ifTrue:' }] as vscode.CompletionItem[];
const withNoSession = completionMiddleware(() => false);
const withSession = completionMiddleware(() => true);

describe('the autocomplete setting', () => {
  afterEach(() => {
    __resetConfig();
  });

  it('is on when nobody has set it', () => {
    expect(completionEnabled()).toBe(true);
  });

  it('passes completion requests through to the language server while on', () => {
    const next = vi.fn(() => serverItems);

    expect(withNoSession(document, position, context, token, next)).toBe(serverItems);
    expect(next).toHaveBeenCalledWith(document, position, context, token);
  });

  it('keeps completion requests from the language server while off', () => {
    __setConfig('gemstone', 'autoCompletion.enabled', false);
    const next = vi.fn(() => serverItems);

    expect(withSession(document, position, context, token, next)).toEqual([]);
    expect(withNoSession(document, position, context, token, next)).toEqual([]);
    expect(next).not.toHaveBeenCalled();
  });
});

describe("the language server's own suggestions", () => {
  const { Method, Variable, Keyword, Constant } = vscode.CompletionItemKind;
  const fromServer = () =>
    [
      { label: 'aTemp', kind: Variable },
      { label: 'self', kind: Keyword },
      { label: 'nil', kind: Constant },
      { label: '=', kind: Method },
      { label: 'printString', kind: Method },
    ] as vscode.CompletionItem[];
  const labels = (r: unknown) =>
    (Array.isArray(r) ? r : (r as vscode.CompletionList).items).map(
      (i: vscode.CompletionItem) => i.label,
    );

  it("leave out the server's fixed method names while a session offers the real ones", async () => {
    const result = await withSession(document, position, context, token, () => fromServer());

    expect(labels(result)).toEqual(['aTemp', 'self', 'nil']);
  });

  it('keep every suggestion when no session can offer method names', async () => {
    const result = await withNoSession(document, position, context, token, () => fromServer());

    expect(labels(result)).toEqual(['aTemp', 'self', 'nil', '=', 'printString']);
  });

  it('are filtered the same when the server answers later, as a list', async () => {
    const list = new vscode.CompletionList(fromServer(), true);
    const result = (await withSession(document, position, context, token, () =>
      Promise.resolve(list),
    )) as vscode.CompletionList;

    expect(labels(result)).toEqual(['aTemp', 'self', 'nil']);
    expect(result.isIncomplete).toBe(true);
  });

  it('pass an empty answer from the server through', async () => {
    expect(await withSession(document, position, context, token, () => null)).toBeNull();
  });

  it('ask about the session of the document being completed', async () => {
    const hasSession = vi.fn(() => true);

    await completionMiddleware(hasSession)(document, position, context, token, () => []);

    expect(hasSession).toHaveBeenCalledWith(document);
  });
});

describe("VS Code's word suggestions in GemStone files", () => {
  const LANGUAGES = ['gemstone-smalltalk', 'gemstone-topaz'];

  /** The user's settings, per language, and Jasper's memory of what it wrote. */
  function fakes(values: Record<string, unknown> = {}) {
    const stored = new Map<string, unknown>();
    const memento = {
      get: <T>(key: string, fallback: T) => (stored.has(key) ? stored.get(key) : fallback) as T,
      update: vi.fn(async (key: string, value: unknown) => void stored.set(key, value)),
    } as unknown as vscode.Memento;
    const settings: WordSuggestionSettings & { write: ReturnType<typeof vi.fn> } = {
      read: (language) => values[language],
      write: vi.fn(async (language: string, value: unknown) => {
        values[language] = value;
      }),
    };
    return { memento, settings, values };
  }
  const turnOff = () => __setConfig('gemstone', 'autoCompletion.enabled', false);
  const turnOn = () => __setConfig('gemstone', 'autoCompletion.enabled', true);

  afterEach(() => {
    __resetConfig();
    vi.mocked(vscode.window.showWarningMessage).mockClear();
  });

  it('are turned off in every GemStone language when autocomplete is turned off', async () => {
    const { memento, settings, values } = fakes();
    turnOff();

    await syncWordSuggestions(memento, LANGUAGES, settings);

    expect(values).toEqual({ 'gemstone-smalltalk': 'off', 'gemstone-topaz': 'off' });
  });

  it('come back when autocomplete is turned back on', async () => {
    const { memento, settings, values } = fakes();
    turnOff();
    await syncWordSuggestions(memento, LANGUAGES, settings);

    turnOn();
    await syncWordSuggestions(memento, LANGUAGES, settings);

    expect(values).toEqual({ 'gemstone-smalltalk': undefined, 'gemstone-topaz': undefined });
  });

  it('are left as the user set them, whether autocomplete is turned off or on', async () => {
    const { memento, settings, values } = fakes({ 'gemstone-smalltalk': 'allDocuments' });
    turnOff();
    await syncWordSuggestions(memento, LANGUAGES, settings);
    turnOn();
    await syncWordSuggestions(memento, LANGUAGES, settings);

    expect(values['gemstone-smalltalk']).toBe('allDocuments');
    expect(settings.write).not.toHaveBeenCalledWith('gemstone-smalltalk', expect.anything());
  });

  it('are left alone when autocomplete comes back on if the user changed them meanwhile', async () => {
    const { memento, settings, values } = fakes();
    turnOff();
    await syncWordSuggestions(memento, LANGUAGES, settings);
    values['gemstone-smalltalk'] = 'currentDocument';

    turnOn();
    await syncWordSuggestions(memento, LANGUAGES, settings);

    expect(values['gemstone-smalltalk']).toBe('currentDocument');
  });

  it('are not touched while autocomplete stays on', async () => {
    const { memento, settings } = fakes({ 'gemstone-smalltalk': 'off' });

    await syncWordSuggestions(memento, LANGUAGES, settings);

    expect(settings.write).not.toHaveBeenCalled();
  });

  it('say so when the settings cannot be written, and never undo a write that failed', async () => {
    const { memento, settings, values } = fakes();
    settings.write.mockRejectedValueOnce(new Error('settings.json has errors'));
    turnOff();
    await syncWordSuggestions(memento, LANGUAGES, settings);

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('settings.json has errors'),
    );
    expect(values).toEqual({ 'gemstone-topaz': 'off' });

    values['gemstone-smalltalk'] = 'off';
    turnOn();
    await syncWordSuggestions(memento, LANGUAGES, settings);
    expect(values['gemstone-smalltalk']).toBe('off');
    expect(values['gemstone-topaz']).toBeUndefined();
  });

  it("travel with Settings Sync together with Jasper's record of turning them off", async () => {
    const { memento, settings } = fakes();
    const globalState = { setKeysForSync: vi.fn() };
    turnOff();

    syncWordSuggestionRecordAcrossMachines(globalState);
    await syncWordSuggestions(memento, LANGUAGES, settings);

    const [recordKey] = vi.mocked(memento.update).mock.calls[0];
    expect(globalState.setKeysForSync).toHaveBeenCalledWith([recordKey]);
  });
});

describe('turning word suggestions back on in the user settings', () => {
  afterEach(() => {
    __resetConfig();
  });

  it("removes a language's block once nothing is left in it", async () => {
    __setConfig('', '[gemstone-smalltalk]', {});

    await userSettings.write('gemstone-smalltalk', undefined);

    expect(__configUpdates).toContainEqual(
      expect.objectContaining({ section: '', key: '[gemstone-smalltalk]', value: undefined }),
    );
  });

  it("keeps a language's block that still holds another setting", async () => {
    __setConfig('', '[gemstone-smalltalk]', { 'editor.tabSize': 2 });

    await userSettings.write('gemstone-smalltalk', undefined);

    expect(__configUpdates.map((u) => u.key)).toEqual(['wordBasedSuggestions']);
  });

  it("never removes a language's block when turning them off", async () => {
    __setConfig('', '[gemstone-smalltalk]', {});

    await userSettings.write('gemstone-smalltalk', 'off');

    expect(__configUpdates.map((u) => u.key)).toEqual(['wordBasedSuggestions']);
  });
});
