import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

const quiet = vi.hoisted(() => ({ on: false }));
vi.mock('../browserQueries', async (importOriginal) => {
  const { BrowserQueryError, isBusyRefusal } =
    await importOriginal<typeof import('../browserQueries')>();
  return {
    BrowserQueryError,
    isBusyRefusal,
    quietly: <T>(query: () => T): T => {
      quiet.on = true;
      try {
        return query();
      } finally {
        quiet.on = false;
      }
    },
    sendersOf: vi.fn(() => []),
    implementorsOf: vi.fn(() => []),
  };
});

import { EventEmitter, Uri } from 'vscode';
import { __resetConfig, __setConfig } from '../__mocks__/vscode';
import { announceMethodsChanged } from '../methodsChanged';
import type { TextDocument, CodeLens } from 'vscode';
import {
  CODE_LENS_SELECTORS,
  GemStoneCodeLensProvider,
  RECOUNT_AFTER_CHANGE_MS,
} from '../gemstoneCodeLensProvider';
import { SessionManager, ActiveSession } from '../sessionManager';
import * as queries from '../browserQueries';
import { SMALLTALK_LANGUAGE } from '../languageIds';
import {
  GCI_ERR_BAD_SESSION_ID,
  GCI_ERR_OP_IN_PROGRESS,
  GS_ERR_HALT,
  GS_ERR_SESSION_SHUTDOWN,
  NET_ERROR,
} from '../gciConstants';
import { GciLibraryError } from '../gciLibraryError';
import { fakeActiveSession, sessionOn } from './fakeActiveSession';

function busyRefusal(): Error {
  return new queries.BrowserQueryError('Session is busy', GCI_ERR_OP_IN_PROGRESS);
}

function createMockSession(): ActiveSession {
  return fakeActiveSession({
    id: 1,
    gci: {},
    handle: {},
    login: {
      label: 'Test',
      version: '3.7.2',
      gem_host: 'localhost',
      stone: 'gs64stone',
      gs_user: 'DataCurator',
      gs_password: '',
      netldi: 'gs64ldi',
      host_user: '',
      host_password: '',
    },
    stoneVersion: '3.7.2',
  });
}

/** Build a partial TextDocument mock, confining the one unavoidable cast here. */
function createMockDocument(text: string, scheme = 'file'): TextDocument {
  return {
    uri:
      scheme === 'gemstone'
        ? Uri.parse('gemstone://1/UserGlobals/MyClass/instance/accessing/name')
        : Uri.file('/test.gs'),
    getText: () => text,
    languageId: scheme === 'gemstone' ? SMALLTALK_LANGUAGE : 'gemstone-topaz',
    lineAt: vi.fn(),
    lineCount: text.split('\n').length,
  } as unknown as TextDocument;
}

describe('GemStoneCodeLensProvider', () => {
  let sessionManager: SessionManager;
  let provider: GemStoneCodeLensProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps a stand-in a test installed; test order is shuffled.
    vi.mocked(queries.sendersOf).mockReset().mockReturnValue([]);
    vi.mocked(queries.implementorsOf).mockReset().mockReturnValue([]);
    vi.useFakeTimers();
    sessionManager = new SessionManager();
    provider = new GemStoneCodeLensProvider(sessionManager);
  });

  afterEach(() => {
    provider.dispose();
    vi.useRealTimers();
  });

  // Both links run the SAME command -- File In reads the file and picks its own
  // reader -- so they are told apart by title, not by command id.
  const isFileIn = (lens: CodeLens) =>
    lens.command?.command === 'gemstone.fileInFile' && !lens.command.title.includes('Tonel');
  const isTonelFileIn = (lens: CodeLens) =>
    lens.command?.command === 'gemstone.fileInFile' && lens.command.title.includes('Tonel');
  const fileInLenses = (lenses: CodeLens[]) => lenses.filter(isFileIn);
  const tonelFileInLenses = (lenses: CodeLens[]) => lenses.filter(isTonelFileIn);
  // Everything that is not one of the two file-in links, i.e. the senders/
  // implementors lenses on methods.
  const methodLenses = (lenses: CodeLens[]) =>
    lenses.filter((l) => !isFileIn(l) && !isTonelFileIn(l));

  // The count is computed off the resolve path (so a spinner can paint first),
  // so resolving twice with the deferred work flushed in between yields the count.
  function resolveCount(lens: CodeLens): CodeLens {
    provider.resolveCodeLens(lens); // first resolve → spinner + schedules the lookup
    vi.runAllTimers(); // run the deferred sendersOf/implementorsOf
    return provider.resolveCodeLens(lens); // re-resolve → cache hit → the count
  }

  describe('provideCodeLenses', () => {
    // Each method gets two lenses on the same line: one for senders, one
    // for implementors. The pair is the VS Code convention — see e.g.
    // TypeScript's "N references | M implementations". Each is
    // independently clickable and dispatches to its own command.
    it('returns a senders+implementors lens pair per method in topaz files', () => {
      const doc = createMockDocument(`category: 'accessing'
method: MyClass
name
  ^ name
%
category: 'accessing'
method: MyClass
name: aString
  name := aString
%`);
      const lenses = provider.provideCodeLenses(doc);
      // 2 methods × 2 lenses, behind the File In link the file itself carries.
      expect(lenses).toHaveLength(5);
      expect(methodLenses(lenses)).toHaveLength(4);
    });

    it('returns no lenses for gemstone:// method URIs (#432: the selector hover owns those)', () => {
      // The editable gemstone:// method editor no longer carries a
      // senders/implementors CodeLens (it jiggled the source on open). Those counts
      // now live in the selector hover (GemStoneHoverProvider) as clickable links,
      // so the CodeLens provider emits nothing there.
      const doc = createMockDocument('name\n  ^ name', 'gemstone');
      const lenses = provider.provideCodeLenses(doc);
      expect(lenses).toHaveLength(0);
    });

    it('returns no lenses for an unsaved new-method template', () => {
      const doc = {
        uri: Uri.parse('gemstone://1/UserGlobals/MyClass/instance/accessing/new-method'),
        getText: () => 'messageSelector\n  ^ self',
        languageId: SMALLTALK_LANGUAGE,
        lineAt: vi.fn(),
        lineCount: 2,
      } as unknown as TextDocument;

      const lenses = provider.provideCodeLenses(doc);

      expect(lenses).toHaveLength(0);
    });

    it('returns no lenses for empty files', () => {
      const doc = createMockDocument('');
      const lenses = provider.provideCodeLenses(doc);
      expect(lenses).toHaveLength(0);
    });

    it('returns no method lenses for doit-only files', () => {
      const doc = createMockDocument(`run
true
%`);
      const lenses = provider.provideCodeLenses(doc);
      // Nothing to count senders of — but the file is still one File In can read.
      expect(methodLenses(lenses)).toHaveLength(0);
    });

    it('returns no method lenses for a workspace, which evaluates code rather than defining it', () => {
      // A workspace is a scratch pad of expressions. There is no method
      // definition for a lens to sit above, so none is drawn.
      const doc = createMockDocument('| x |\nx := Array new: 3.\nx size', 'untitled');
      expect(methodLenses(provider.provideCodeLenses(doc))).toHaveLength(0);
    });

    it('returns no method lenses for Tonel source, which this parser does not read', () => {
      // Only a Topaz `method:`/`classmethod:` block yields a lens. Tonel states
      // its methods in a different syntax, so nothing is found — worth pinning,
      // since the provider IS registered for .st files and silently finds none.
      const doc = createMockDocument('Object subclass: #MyClass\n\nMyClass >> name [\n  ^ name\n]');
      expect(methodLenses(provider.provideCodeLenses(doc))).toHaveLength(0);
    });
  });

  // A user holding a `.gs` had only an icon in the title bar, an entry in a
  // right-click menu, or the palette wording to already know (#539).
  describe('the File In link on a Topaz file', () => {
    it('puts one at the top of the document, naming that file', () => {
      const doc = createMockDocument('run\ntrue\n%');

      const lens = fileInLenses(provider.provideCodeLenses(doc))[0];

      expect(lens?.range.start.line).toBe(0);
      expect(lens?.command?.title).toContain('File In');
      expect(lens?.command?.arguments).toEqual([doc.uri]);
    });

    it('arrives already resolved, so it cannot shove the source down later', () => {
      // The jiggle #432 took the senders/implementors lenses off gemstone:// methods
      // for: a lens whose title lands after first paint moves every line below it.
      const lens = fileInLenses(provider.provideCodeLenses(createMockDocument('run\ntrue\n%')))[0];

      expect(lens?.isResolved).toBe(true);
    });

    it('offers nothing on an empty file — there is nothing to file in', () => {
      expect(fileInLenses(provider.provideCodeLenses(createMockDocument('   \n')))).toEqual([]);
    });

    it('stays off a gemstone:// method, which is not a file on disk', () => {
      const doc = createMockDocument('name\n  ^ name', 'gemstone');

      expect(fileInLenses(provider.provideCodeLenses(doc))).toEqual([]);
    });

    it('stays off a file whose language is not Topaz', () => {
      // The provider also runs on `.gst`/`.st` files. A `.st` IS readable now —
      // Tonel file in reads it (issue #616) — but by a different reader, so it gets
      // its own lens below and must not get this one. Handing a Tonel file to the
      // Topaz reader fails in a way that reads as a broken file.
      const doc = { ...createMockDocument('run\ntrue\n%'), languageId: 'gemstone-tonel' };

      expect(fileInLenses(provider.provideCodeLenses(doc))).toEqual([]);
    });

    it('offers the Tonel lens on a .st file', () => {
      const doc = {
        ...createMockDocument("Class {\n\t#name : 'Widget'\n}\n"),
        languageId: 'gemstone-tonel',
      };
      const lenses = tonelFileInLenses(provider.provideCodeLenses(doc));

      expect(lenses).toHaveLength(1);
      expect(lenses[0].command?.title).toContain('Tonel');
    });

    it('keeps the Tonel lens off a Topaz file', () => {
      // The two formats have different readers; each file gets exactly one link.
      expect(
        tonelFileInLenses(provider.provideCodeLenses(createMockDocument('run\ntrue\n%'))),
      ).toEqual([]);
    });

    it('keeps the Tonel lens off a gemstone:// method, which is not a file on disk', () => {
      const doc = {
        ...createMockDocument('name\n  ^ name', 'gemstone'),
        languageId: 'gemstone-tonel',
      };

      expect(tonelFileInLenses(provider.provideCodeLenses(doc))).toEqual([]);
    });

    it('keeps the Tonel lens off an empty file', () => {
      // Same rule as the Topaz lens: nothing to file in, so no offer to.
      const doc = { ...createMockDocument('   \n'), languageId: 'gemstone-tonel' };

      expect(tonelFileInLenses(provider.provideCodeLenses(doc))).toEqual([]);
    });

    it('comes back from resolveCodeLens exactly as it went in', () => {
      // This lens carries its own command and is deliberately not a
      // MethodCountLens, so resolve returns it untouched. Nothing else pins
      // that at run time: break the guard and the lens silently resolves to the senders/
      // implementors treatment — "No session" here — while every other test passes.
      const lens = fileInLenses(provider.provideCodeLenses(createMockDocument('run\ntrue\n%')))[0];
      const before = { ...lens.command };

      const after = provider.resolveCodeLens(lens);

      expect(after.command).toEqual(before);
      expect(after.command?.command).toBe('gemstone.fileInFile');
    });

    it('never shares a line with a method lens, even in the tightest file', () => {
      // The worst case for collision: a file whose very first line opens a method
      // chunk. Even then the method lens anchors on the SELECTOR, which the
      // `method:` directive must precede — so it lands on line 1 at the earliest
      // and the File In lens keeps line 0 to itself. Ordering is therefore
      // positional, and does not rely on VS Code preserving insertion order
      // within a range.
      const doc = createMockDocument('method: MyClass\nfoo\n  ^ 42\n%');

      const lenses = provider.provideCodeLenses(doc);

      expect(isFileIn(lenses[0])).toBe(true);
      expect(lenses[0].range.start.line).toBe(0);
      expect(methodLenses(lenses).length).toBeGreaterThan(0);
      for (const m of methodLenses(lenses)) expect(m.range.start.line).toBeGreaterThan(0);
    });
  });

  // Where the provider is attached at all. Registering it on a document it can
  // never draw in means every class comment and class definition asks it for
  // lenses just to be told there are none.
  describe('CODE_LENS_SELECTORS', () => {
    it('is not registered for the gemstone:// scheme', () => {
      // Its counts live in the selector hover instead, which is out of the
      // document flow and so cannot shove the source down.
      expect(CODE_LENS_SELECTORS.some((f) => f.scheme === 'gemstone')).toBe(false);
    });

    it('names a language in every filter, never a scheme on its own', () => {
      // A scheme-only filter matches every document behind that scheme —
      // including the class comments and class definitions that hold no method.
      expect(CODE_LENS_SELECTORS.filter((f) => f.language === undefined)).toEqual([]);
    });

    it('covers the Topaz files the lens actually appears in', () => {
      expect(CODE_LENS_SELECTORS).toEqual(
        expect.arrayContaining([{ scheme: 'file', language: 'gemstone-topaz' }]),
      );
    });

    it('attaches only to editors holding GemStone source', () => {
      const SOURCE_LANGUAGES = [SMALLTALK_LANGUAGE, 'gemstone-topaz', 'gemstone-tonel'];
      const offenders = CODE_LENS_SELECTORS.filter(
        (f) => !SOURCE_LANGUAGES.includes(f.language as string),
      );
      expect(offenders).toEqual([]);
    });
  });

  describe('resolveCodeLens', () => {
    it('shows a non-clickable spinner placeholder while the count is still loading', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      const loading = provider.resolveCodeLens(lenses[0]); // before the deferred lookup runs

      expect(loading.command?.title).toContain('$(loading~spin)');
      expect(loading.command?.command).toBe(''); // not clickable while counting
      expect(queries.sendersOf).not.toHaveBeenCalled(); // the lookup is deferred, not run inline
    });

    it('replaces the spinner with the real count once the lookup completes', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lens = methodLenses(provider.provideCodeLenses(doc))[0];

      expect(provider.resolveCodeLens(lens).command?.title).toContain('$(loading~spin)');
      vi.runAllTimers(); // the deferred lookup runs and caches the count
      expect(provider.resolveCodeLens(lens).command?.title).toBe('2 senders');
    });

    // VS Code resolves a lens only once it scrolls into view, which can be long
    // after another open file has had its lenses provided.
    it("counts a file's lens even after another file's lenses were provided", () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);
      const first = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const second = createMockDocument(`method: OtherClass
bar
  ^ 7
%`);

      const lens = methodLenses(provider.provideCodeLenses(first))[0];
      provider.provideCodeLenses(second);

      const resolved = resolveCount(lens);
      expect(resolved.command?.title).toBe('2 senders');
      expect(resolved.command?.arguments).toEqual([{ selector: 'foo', sessionId: session.id }]);
    });

    // A busy session would otherwise raise the Stop notice for every lens counted.
    it('counts quietly', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      const quietly: boolean[] = [];
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
        quietly.push(quiet.on);
        return [{}];
      });
      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);

      resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);

      expect(quietly.length).toBeGreaterThan(0);
      expect(quietly.every(Boolean)).toBe(true);
    });

    it('returns "No session" when no session is selected', () => {
      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      expect(lenses).toHaveLength(2);

      // Both lenses report no session — neither computes a count when
      // there's nothing to query against.
      for (const lens of lenses) {
        const resolved = provider.resolveCodeLens(lens);
        expect(resolved.command?.title).toBe('No session');
      }
    });

    it('emits the senders lens first, dispatching to gemstone.sendersOfSelector', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;

      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([
        { dictName: 'D', className: 'C', isMeta: false, selector: 'foo', category: 'c' },
        { dictName: 'D', className: 'D', isMeta: false, selector: 'foo', category: 'c' },
      ]);
      (queries.implementorsOf as ReturnType<typeof vi.fn>).mockReturnValue([
        { dictName: 'D', className: 'MyClass', isMeta: false, selector: 'foo', category: 'c' },
      ]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      const sendersLens = resolveCount(lenses[0]);

      expect(sendersLens.command?.title).toBe('2 senders');
      expect(sendersLens.command?.command).toBe('gemstone.sendersOfSelector');
      expect(sendersLens.command?.arguments).toEqual([{ selector: 'foo', sessionId: session.id }]);
    });

    it('emits the implementors lens second, dispatching to gemstone.implementorsOfSelector', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;

      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([
        { dictName: 'D', className: 'C', isMeta: false, selector: 'foo', category: 'c' },
        { dictName: 'D', className: 'D', isMeta: false, selector: 'foo', category: 'c' },
      ]);
      (queries.implementorsOf as ReturnType<typeof vi.fn>).mockReturnValue([
        { dictName: 'D', className: 'MyClass', isMeta: false, selector: 'foo', category: 'c' },
      ]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      const implementorsLens = resolveCount(lenses[1]);

      expect(implementorsLens.command?.title).toBe('1 implementor');
      expect(implementorsLens.command?.command).toBe('gemstone.implementorsOfSelector');
      expect(implementorsLens.command?.arguments).toEqual([
        { selector: 'foo', sessionId: session.id },
      ]);
    });

    // Each lens computes only its own count, so a senders lens never
    // queries implementorsOf and vice versa. Catches a regression where
    // the resolve path computed both for every lens (doubling the GCI work
    // for the two-lens pair).
    it('the senders lens does not call implementorsOf', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([]);
      (queries.implementorsOf as ReturnType<typeof vi.fn>).mockReturnValue([]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      resolveCount(lenses[0]); // senders lens

      expect(queries.sendersOf).toHaveBeenCalled();
      expect(queries.implementorsOf).not.toHaveBeenCalled();
    });

    it('the implementors lens does not call sendersOf', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([]);
      (queries.implementorsOf as ReturnType<typeof vi.fn>).mockReturnValue([]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      resolveCount(lenses[1]); // implementors lens

      expect(queries.implementorsOf).toHaveBeenCalled();
      expect(queries.sendersOf).not.toHaveBeenCalled();
    });

    it('handles singular counts on each lens', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;

      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([
        { dictName: 'D', className: 'C', isMeta: false, selector: 'foo', category: 'c' },
      ]);
      (queries.implementorsOf as ReturnType<typeof vi.fn>).mockReturnValue([
        { dictName: 'D', className: 'C', isMeta: false, selector: 'foo', category: 'c' },
      ]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      expect(resolveCount(lenses[0]).command?.title).toBe('1 sender');
      expect(resolveCount(lenses[1]).command?.title).toBe('1 implementor');
    });

    it('caches counts so a re-resolve does not re-run the server lookup', () => {
      // A re-resolve happens whenever another CodeLens provider on the same
      // document changes (e.g. the debugger's inline-values toggle). The count
      // must come from cache then — no extra sendersOf/implementorsOf calls.
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}, {}]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lenses = methodLenses(provider.provideCodeLenses(doc));
      expect(resolveCount(lenses[0]).command?.title).toBe('3 senders');
      // Re-provide + re-resolve (fresh lens objects, as VS Code does on a refresh):
      // the count comes from cache, so no second server lookup.
      const again = methodLenses(provider.provideCodeLenses(doc));
      expect(provider.resolveCodeLens(again[0]).command?.title).toBe('3 senders');
      expect(queries.sendersOf as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(1);
    });

    it('counts a selector once for every visible method that defines it', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      vi.mocked(queries.sendersOf).mockReturnValue([{}, {}, {}] as never);
      vi.mocked(queries.implementorsOf).mockReturnValue([{}, {}] as never);
      const doc = createMockDocument(`method: Account
initialize
  ^ self
%
method: Savings
initialize
  ^ self
%
classmethod: Account
initialize
  ^ self
%`);

      const lenses = methodLenses(provider.provideCodeLenses(doc));
      lenses.forEach((lens) => provider.resolveCodeLens(lens));
      vi.runAllTimers();
      const titles = lenses.map((lens) => provider.resolveCodeLens(lens).command?.title);

      expect(titles).toEqual([
        '3 senders',
        '2 implementors',
        '3 senders',
        '2 implementors',
        '3 senders',
        '2 implementors',
      ]);
      expect(queries.sendersOf).toHaveBeenCalledTimes(1);
      expect(queries.implementorsOf).toHaveBeenCalledTimes(1);
    });

    // A refusal fires a change, and VS Code then provides and resolves every lens again. If the
    // methods sharing a selector disagreed on whether to ask again, each redraw would ask, and
    // a session busy in a way isBusy() can't see would be asked forever.
    it('asks a session that refuses once, for every method sharing the selector', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      vi.mocked(queries.sendersOf).mockImplementation(() => {
        throw busyRefusal();
      });
      const doc = createMockDocument(`method: Account
initialize
  ^ self
%
method: Savings
initialize
  ^ self
%`);
      const sendersLenses = () =>
        methodLenses(provider.provideCodeLenses(doc)).filter((_lens, i) => i % 2 === 0);
      let redrawAsked = false;
      provider.onDidChangeCodeLenses(() => (redrawAsked = true));

      const redraw = () =>
        sendersLenses().map((lens) => provider.resolveCodeLens(lens).command?.title);
      let titles = redraw();
      for (let round = 0; round < 5; round++) {
        vi.runOnlyPendingTimers();
        if (!redrawAsked) break;
        redrawAsked = false;
        titles = redraw();
      }

      expect(queries.sendersOf).toHaveBeenCalledTimes(1);
      expect(redrawAsked).toBe(false);
      expect(titles).toEqual(['senders', 'senders']);
    });

    it('says why the count is unavailable on every method sharing the selector, asking once', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      vi.mocked(queries.sendersOf).mockImplementation(() => {
        throw new Error('The connection to the gem was lost');
      });
      const doc = createMockDocument(`method: Account
initialize
  ^ self
%
method: Savings
initialize
  ^ self
%`);
      const senders = methodLenses(provider.provideCodeLenses(doc)).filter(
        (_lens, i) => i % 2 === 0,
      );
      senders.forEach((lens) => provider.resolveCodeLens(lens));
      vi.runAllTimers();

      const shown = senders.map((lens) => provider.resolveCodeLens(lens).command);

      expect(shown.map((c) => c?.title)).toEqual(['senders', 'senders']);
      expect(shown.map((c) => c?.tooltip)).toEqual([
        'Count unavailable: The connection to the gem was lost',
        'Count unavailable: The connection to the gem was lost',
      ]);
      expect(queries.sendersOf).toHaveBeenCalledTimes(1);
    });

    it('counts each selector on its own', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      vi.mocked(queries.sendersOf).mockImplementation(
        (_s, selector) => (selector === 'name' ? [{}] : [{}, {}]) as never,
      );
      const doc = createMockDocument(`method: Account
name
  ^ name
%
method: Account
balance
  ^ balance
%`);

      const senders = methodLenses(provider.provideCodeLenses(doc)).filter(
        (_lens, i) => i % 2 === 0,
      );
      senders.forEach((lens) => provider.resolveCodeLens(lens));
      vi.runAllTimers();

      expect(senders.map((lens) => provider.resolveCodeLens(lens).command?.title)).toEqual([
        '1 sender',
        '2 senders',
      ]);
    });

    it('shows no count while the session refuses the lookup', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw busyRefusal();
      });
      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);

      const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);

      expect(lens.command?.title).toBe('senders');
    });

    it('counts again once a refused lookup can be answered', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(() => {
          throw busyRefusal();
        })
        .mockReturnValue([{}, {}]);
      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      const lens = methodLenses(provider.provideCodeLenses(doc))[0];
      resolveCount(lens);

      const again = resolveCount(lens);

      expect(again.command?.title).toBe('2 senders');
    });

    // The change fired after a lookup makes VS Code resolve the lens again; if
    // that resolve looked up again, a busy session would be asked forever.
    it('does not look up again on the resolve its own refused lookup triggers', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw busyRefusal();
      });
      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);

      resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);
      vi.runAllTimers();

      expect(queries.sendersOf).toHaveBeenCalledTimes(1);
    });

    describe('once a busy session frees up', () => {
      const doc = () =>
        createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      let session: ActiveSession;
      let announceFree: (id: number) => void;
      let redraws: number;

      beforeEach(() => {
        const freed = new EventEmitter<number>();
        announceFree = (id) => freed.fire(id);
        // The manager fires its event only for a session it logged in itself.
        Object.assign(sessionManager, { onDidFreeSession: freed.event });
        provider.dispose();
        provider = new GemStoneCodeLensProvider(sessionManager);
        redraws = 0;
        provider.onDidChangeCodeLenses(() => redraws++);
        session = createMockSession();
        sessionManager.getSelectedSession = () => session;
        sessionManager.getSession = (id) => (id === session.id ? session : undefined);
      });

      function freeUp(id: number): void {
        announceFree(id);
        vi.runAllTimers();
      }

      function refuseOnce(): void {
        (queries.sendersOf as ReturnType<typeof vi.fn>)
          .mockImplementationOnce(() => {
            throw busyRefusal();
          })
          .mockReturnValue([{}, {}]);
      }

      function refuseOneLens(): void {
        refuseOnce();
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        redraws = 0;
      }

      it('redraws the lenses whose lookup it refused', () => {
        refuseOneLens();

        freeUp(session.id);

        expect(redraws).toBe(1);
      });

      it('counts a refused lookup even when it frees up before the lens shows no number', () => {
        refuseOnce();
        const lens = methodLenses(provider.provideCodeLenses(doc()))[0];
        provider.resolveCodeLens(lens);
        vi.runAllTimers();
        freeUp(session.id);

        const again = resolveCount(lens);

        expect(again.command?.title).toBe('2 senders');
      });

      // A run made of many calls frees the session for a moment between them.
      it('does not redraw for a session busy again a moment after it freed up', () => {
        refuseOneLens();
        announceFree(session.id);
        vi.spyOn(session, 'isBusy').mockReturnValue(true);

        vi.runAllTimers();

        expect(redraws).toBe(0);
      });

      it('does not count again, or redraw, when the session frees up after a lookup that failed', () => {
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
          throw new Error('the query failed');
        });
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        redraws = 0;

        freeUp(session.id);
        freeUp(session.id);

        expect(redraws).toBe(0);
        expect(queries.sendersOf).toHaveBeenCalledTimes(1);
      });

      it('redraws once a session that was busy again frees up for good', () => {
        refuseOneLens();
        const busy = vi.spyOn(session, 'isBusy').mockReturnValue(true);
        freeUp(session.id);
        busy.mockReturnValue(false);

        freeUp(session.id);

        expect(redraws).toBe(1);
      });

      it('asks a busy session once for a method open in two editors', () => {
        const busy = vi.spyOn(session, 'isBusy').mockReturnValue(false);
        const bothEditors = () => {
          provider.resolveCodeLens(methodLenses(provider.provideCodeLenses(doc()))[0]);
          provider.resolveCodeLens(methodLenses(provider.provideCodeLenses(doc()))[0]);
        };
        bothEditors();
        busy.mockReturnValue(true);
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
          throw busyRefusal();
        });
        vi.runOnlyPendingTimers();

        for (let redraw = 0; redraw < 3; redraw++) {
          bothEditors();
          vi.runOnlyPendingTimers();
        }

        expect(queries.sendersOf).toHaveBeenCalledTimes(1);
      });

      it('counts a lens it found the session too busy to ask for, once the session frees up', () => {
        const busy = vi.spyOn(session, 'isBusy').mockReturnValue(true);
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);
        provider.resolveCodeLens(methodLenses(provider.provideCodeLenses(doc()))[0]);
        busy.mockReturnValue(false);

        freeUp(session.id);

        expect(redraws).toBe(1);
        expect(
          resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]).command?.title,
        ).toBe('2 senders');
      });

      it('does not redraw for a session that logged out before it could', () => {
        refuseOneLens();
        announceFree(session.id);
        sessionManager.getSession = () => undefined;

        vi.runAllTimers();

        expect(redraws).toBe(0);
      });

      it('does not redraw again for refusals a refresh already recounted', () => {
        refuseOneLens();
        announceFree(session.id);
        provider.refresh();
        redraws = 0;

        vi.runAllTimers();

        expect(redraws).toBe(0);
      });

      it('does not redraw when a session that refused nothing frees up', () => {
        refuseOneLens();

        freeUp(session.id + 1);

        expect(redraws).toBe(0);
      });

      it('does not redraw when no lookup was refused', () => {
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}]);
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        redraws = 0;

        freeUp(session.id);

        expect(redraws).toBe(0);
      });

      it('redraws only once for refusals it already redrew for', () => {
        refuseOneLens();
        freeUp(session.id);
        redraws = 0;

        freeUp(session.id);

        expect(redraws).toBe(0);
      });
    });

    // A broken connection to the gem fails this way, and `0 senders` would read as an answer.
    describe('when a lookup fails for a reason other than a busy session', () => {
      const doc = () =>
        createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      let session: ActiveSession;

      beforeEach(() => {
        session = createMockSession();
        sessionManager.getSelectedSession = () => session;
      });

      afterEach(() => {
        __resetConfig();
      });

      // Through the real lookups and the real wrapping of a GCI failure, so a
      // cause the wrapping turned into a busy refusal (or lost) would show here.
      describe.each(['senders', 'implementors'] as const)('the %s lens', (kind) => {
        const lookup = kind === 'senders' ? queries.sendersOf : queries.implementorsOf;
        let actual: typeof import('../browserQueries');

        beforeEach(async () => {
          actual = await vi.importActual<typeof import('../browserQueries')>('../browserQueries');
          vi.mocked(queries.sendersOf).mockImplementation(actual.sendersOf);
          vi.mocked(queries.implementorsOf).mockImplementation(actual.implementorsOf);
        });

        function sessionFailingWith(error: Error): ActiveSession {
          return sessionOn({
            executeAndFetchString: vi.fn(() => {
              throw error;
            }),
            logout: () => ({ sessionFreed: true }),
          });
        }

        function lensOf(): CodeLens {
          const lenses = methodLenses(provider.provideCodeLenses(doc()));
          return lenses[kind === 'senders' ? 0 : 1];
        }

        it.each([
          ['the connection to the gem is lost', NET_ERROR, 'network error, peer closed'],
          ['the stone shut the session down', GS_ERR_SESSION_SHUTDOWN, 'session shut down'],
          ['the session is no longer valid', GCI_ERR_BAD_SESSION_ID, 'invalid session id'],
          ['the lookup raises a Smalltalk error', 2010, 'a Foo does not understand #bar'],
          ['the lookup stops at a halt', GS_ERR_HALT, 'halt encountered'],
        ])('shows no count, and says why, when %s', (_cause, number, message) => {
          const error = GciLibraryError.fromGciError({ number, message });
          session = sessionFailingWith(error);

          const lens = resolveCount(lensOf());

          expect(lens.command?.title).toBe(kind);
          expect(lens.command?.tooltip).toBe(`Count unavailable: ${error.message}`);
        });

        it('shows no count, and says why, when the library refuses the call itself', () => {
          session = sessionFailingWith(GciLibraryError.withMessage('No GCI library is loaded'));

          const lens = resolveCount(lensOf());

          expect(lens.command?.tooltip).toBe('Count unavailable: No GCI library is loaded');
        });

        it('shows no count, and says why, when the session was logged out', () => {
          session = sessionFailingWith(new Error('never reached'));
          session.logout();

          const lens = resolveCount(lensOf());

          expect(lens.command?.tooltip).toBe(
            'Count unavailable: The GemStone session is logged out.',
          );
        });

        it('does not ask the stone again after a failure', () => {
          session = sessionFailingWith(
            GciLibraryError.fromGciError({ number: NET_ERROR, message: 'lost' }),
          );
          const lens = lensOf();
          resolveCount(lens);

          resolveCount(lens);

          expect(lookup).toHaveBeenCalledTimes(1);
        });

        it('treats the stone saying a call is in progress as busy, not as a failure', () => {
          session = sessionFailingWith(
            GciLibraryError.fromGciError({ number: GCI_ERR_OP_IN_PROGRESS, message: 'busy' }),
          );

          const lens = resolveCount(lensOf());

          expect(lens.command?.title).toBe(kind);
          expect(lens.command?.tooltip).toBeUndefined();
        });
      });

      function failSenders(): void {
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
          throw new queries.BrowserQueryError('The connection to the gem was lost');
        });
      }

      it('shows no count', () => {
        failSenders();

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.title).toBe('senders');
      });

      it('stays clickable, since the list runs its own lookup', () => {
        failSenders();

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.command).toBe('gemstone.sendersOfSelector');
      });

      it('says why the count is unavailable when the lens is hovered', () => {
        failSenders();

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.tooltip).toBe('Count unavailable: The connection to the gem was lost');
      });

      it('says what was thrown when it is not an Error', () => {
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementation(() => {
          throw 'gem gone';
        });

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.tooltip).toBe('Count unavailable: gem gone');
      });

      it('gives the first failure when several environments fail', () => {
        __setConfig('gemstone', 'maxEnvironment', 1);
        (queries.sendersOf as ReturnType<typeof vi.fn>)
          .mockImplementationOnce(() => {
            throw new queries.BrowserQueryError('first');
          })
          .mockImplementationOnce(() => {
            throw new queries.BrowserQueryError('second');
          });

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.tooltip).toBe('Count unavailable: first');
      });

      it('does not look up again on later resolves', () => {
        failSenders();
        const lens = methodLenses(provider.provideCodeLenses(doc()))[0];
        resolveCount(lens);

        const again = resolveCount(lens);

        expect(again.command?.title).toBe('senders');
        expect(queries.sendersOf).toHaveBeenCalledTimes(1);
      });

      it("shows no count when one environment's lookup fails and another's succeeds", () => {
        __setConfig('gemstone', 'maxEnvironment', 1);
        (queries.sendersOf as ReturnType<typeof vi.fn>)
          .mockReturnValueOnce([{}, {}])
          .mockImplementationOnce(() => {
            throw new queries.BrowserQueryError('The connection to the gem was lost');
          });

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.title).toBe('senders');
      });

      it("counts again once the session frees up, when another environment's lookup was refused as busy", () => {
        __setConfig('gemstone', 'maxEnvironment', 1);
        (queries.sendersOf as ReturnType<typeof vi.fn>)
          .mockImplementationOnce(() => {
            throw busyRefusal();
          })
          .mockImplementationOnce(() => {
            throw new queries.BrowserQueryError('The connection to the gem was lost');
          })
          .mockReturnValue([{}, {}]);
        const lens = methodLenses(provider.provideCodeLenses(doc()))[0];
        resolveCount(lens);

        const again = resolveCount(lens);

        expect(again.command?.title).toBe('4 senders');
      });

      it('counts afresh for a new login', () => {
        failSenders();
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);
        const newLogin = fakeActiveSession({ id: 2 });
        sessionManager.getSelectedSession = () => newLogin;

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.title).toBe('2 senders');
      });

      it('looks up again after a refresh', () => {
        failSenders();
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);
        provider.refresh();

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);

        expect(lens.command?.title).toBe('2 senders');
      });
    });

    it('dispose() cancels a pending count lookup (no blocking GCI after teardown)', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      provider.resolveCodeLens(methodLenses(provider.provideCodeLenses(doc))[0]); // schedules the lookup

      provider.dispose();
      vi.runAllTimers(); // a still-pending timer would fire here

      expect(queries.sendersOf).not.toHaveBeenCalled();
    });

    it('counts again when any part of Jasper announces that methods changed', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValueOnce([{}]);
      resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);

      announceMethodsChanged();
      vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS);

      const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);
      expect(lens.command?.title).toBe('2 senders');
    });

    describe('when methods change on the stone', () => {
      const doc = () =>
        createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      let methodsChanged: EventEmitter<void>;

      beforeEach(() => {
        methodsChanged = new EventEmitter<void>();
        provider.dispose();
        provider = new GemStoneCodeLensProvider(sessionManager, methodsChanged.event);
        const session = createMockSession();
        sessionManager.getSelectedSession = () => session;
      });

      it('counts again', () => {
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValueOnce([{}]);
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);

        methodsChanged.fire();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS);

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        expect(lens.command?.title).toBe('2 senders');
      });

      it('looks up again a count that could not be had', () => {
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
          throw new queries.BrowserQueryError('The connection to the gem was lost');
        });
        resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}]);

        methodsChanged.fire();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS);

        const lens = resolveCount(methodLenses(provider.provideCodeLenses(doc()))[0]);
        expect(lens.command?.title).toBe('2 senders');
      });

      it('counts once when refreshed while a count is waiting to run', () => {
        const lens = methodLenses(provider.provideCodeLenses(doc()))[0];
        provider.resolveCodeLens(lens); // schedules the lookup

        provider.refresh();
        provider.resolveCodeLens(methodLenses(provider.provideCodeLenses(doc()))[0]);
        vi.runAllTimers();

        expect(queries.sendersOf).toHaveBeenCalledTimes(1);
      });

      it('redraws the lenses once the announcements stop', () => {
        let redraws = 0;
        provider.onDidChangeCodeLenses(() => redraws++);

        methodsChanged.fire();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS - 1);
        expect(redraws).toBe(0);
        vi.advanceTimersByTime(1);

        expect(redraws).toBe(1);
      });

      it('counts once for a burst of announcements', () => {
        // Extract Method announces twice, with its new method's editor opening in between.
        const resolveAndCount = () => {
          provider.resolveCodeLens(methodLenses(provider.provideCodeLenses(doc()))[0]);
          vi.advanceTimersByTime(0);
        };
        resolveAndCount();
        const refresh = vi.spyOn(provider, 'refresh');

        methodsChanged.fire();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS - 1);
        resolveAndCount(); // the editor opening redraws the lenses before the second announcement
        methodsChanged.fire();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS);
        resolveAndCount();

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(queries.sendersOf).toHaveBeenCalledTimes(2);
      });

      it('redraws once when refreshed while waiting for announcements to stop', () => {
        let redraws = 0;
        provider.onDidChangeCodeLenses(() => redraws++);

        methodsChanged.fire();
        provider.refresh();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS);

        expect(redraws).toBe(1);
      });

      it('forgets an announcement still waiting once disposed', () => {
        const refresh = vi.spyOn(provider, 'refresh');

        methodsChanged.fire();
        provider.dispose();
        vi.advanceTimersByTime(RECOUNT_AFTER_CHANGE_MS);

        expect(refresh).not.toHaveBeenCalled();
      });

      it('stops listening for method changes once disposed', () => {
        const release = vi.fn();
        const lens = new GemStoneCodeLensProvider(sessionManager, () => ({ dispose: release }));

        lens.dispose();

        expect(release).toHaveBeenCalledTimes(1);
      });
    });

    it('refresh() clears the count cache (so a recompile can recount)', () => {
      const session = createMockSession();
      sessionManager.getSelectedSession = () => session;
      (queries.sendersOf as ReturnType<typeof vi.fn>).mockReturnValue([{}, {}, {}]);

      const doc = createMockDocument(`method: MyClass
foo
  ^ 42
%`);
      resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);
      provider.refresh();
      resolveCount(methodLenses(provider.provideCodeLenses(doc))[0]);
      expect(queries.sendersOf as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(2);
    });
  });

  it('fires a command the extension actually contributes', () => {
    // A lens can carry any string, and a wrong one fails only at click time with
    // "command not found" -- no test, no type error, no compile error catches it.
    // This is how `gemstone.fileInTonelFile` survived after it was retired.
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'package.json'), 'utf-8'),
    ) as { contributes: { commands: Array<{ command: string }> } };
    const declared = new Set(pkg.contributes.commands.map((c) => c.command));

    const topaz = createMockDocument('run\ntrue\n%');
    const tonel = {
      ...createMockDocument("Class {\n\t#name : 'Widget'\n}\n"),
      languageId: 'gemstone-tonel',
    };
    const emitted = [...provider.provideCodeLenses(topaz), ...provider.provideCodeLenses(tonel)]
      .map((l) => l.command?.command)
      .filter((c): c is string => typeof c === 'string');

    expect(emitted.length).toBeGreaterThan(0);
    for (const id of emitted) {
      expect(declared.has(id), `code lens fires undeclared command: ${id}`).toBe(true);
    }
  });
});
