/**
 * Cancelling a refactoring panel, or closing its tab, while Apply is running must not hide
 * the change. The stone finishes an apply once it has started, so the panel waits for it and
 * hands back the real result: the caller then arms Undo, auto-commits and refreshes as for
 * any apply. One suite covers every preview panel that applies, as `applyOnceGuard` does.
 *
 * The fixtures are supersets that every panel's renderer can take (see `applyOnceGuard`).
 */
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';

// Like VS Code, a disposed panel refuses its webview, and disposing twice is harmless.
// VS Code throws on a closed panel's webview; a test can turn that off to show that a panel stops
// by itself rather than by that throw.
const mockWebview = vi.hoisted(() => ({ throwsWhenDisposed: true }));

vi.mock('vscode', () => ({
  ViewColumn: { Active: 1 },
  window: {
    createWebviewPanel: vi.fn(() => {
      const messageCbs: Array<(m: unknown) => void> = [];
      const disposeCbs: Array<() => void> = [];
      let disposed = false;
      const webview = {
        html: '',
        postMessage: vi.fn(),
        onDidReceiveMessage: (cb: (m: unknown) => void) => {
          messageCbs.push(cb);
          return { dispose() {} };
        },
      };
      return {
        get webview() {
          if (disposed && mockWebview.throwsWhenDisposed) throw new Error('Webview is disposed');
          return webview;
        },
        onDidDispose: (cb: () => void) => {
          disposeCbs.push(cb);
          return { dispose() {} };
        },
        dispose: () => {
          if (disposed) return;
          disposed = true;
          disposeCbs.forEach((c) => c());
        },
        __emit: (m: unknown) => messageCbs.forEach((c) => c(m)),
        __posted: webview.postMessage,
        get __disposed() {
          return disposed;
        },
      };
    }),
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
  },
}));

import * as vscode from 'vscode';
import { showChangeSignaturePanel } from '../changeSignaturePanel';
import { showExtractMethodPanel } from '../extractMethodPanel';
import { showExtractSuperclassPanel } from '../extractSuperclassPanel';
import { showExtractTemporaryPanel } from '../extractTemporaryPanel';
import { showInlineMethodPanel } from '../inlineMethodPanel';
import { showInlineTemporaryPanel } from '../inlineTemporaryPanel';
import { showInstVarRefactorPanel } from '../instVarRefactorPanel';
import { showInstVarStructurePanel } from '../instVarStructurePanel';
import { showMoveMethodPanel } from '../moveMethodPanel';
import { showPushMethodPanel } from '../pushMethodPanel';
import { showRenameClassPanel } from '../renameClassPanel';
import { showRenameClassVarPanel } from '../renameClassVarPanel';
import { showRenameMethodPanel } from '../renameMethodPanel';
import { showRenameTemporaryPanel } from '../renameTemporaryPanel';
import { showSplitClassPanel } from '../splitClassPanel';
import { showUndoRefactoringPanel } from '../undoRefactoringPanel';

interface MockPanel {
  __emit: (m: unknown) => void;
  __posted: ReturnType<typeof vi.fn>;
  __disposed: boolean;
  dispose: () => void;
}
function lastPanel(): MockPanel {
  const mock = vscode.window.createWebviewPanel as unknown as {
    mock: { results: Array<{ value: MockPanel }> };
  };
  return mock.mock.results[mock.mock.results.length - 1].value;
}

const change = {
  id: '1',
  kind: 'methodRecompile',
  dictName: 'UserGlobals',
  className: 'Foo',
  isMeta: false,
  selector: 'bar',
  newSelector: 'barX',
  newName: null,
  category: 'accessing',
  label: 'Foo>>bar',
  oldSource: 'bar\n\t^1',
  newSource: 'bar\n\t^2',
  warning: null,
};

const outOfScope = {
  decline: null,
  note: null,
  collision: null,
  references: 0,
  descendants: 0,
  skipped: 0,
  implementors: 0,
  senders: 0,
  willNotRecompile: [],
  actedOnClass: 'Foo',
  sessionHasUncommittedChanges: false,
};

const start = {
  token: 'tok',
  total: 1,
  sourceClass: 'Foo',
  newClass: 'Bar',
  sharedParent: 'Object',
  occurrenceCount: 1,
  lastSender: null,
  skippedMethods: [],
  label: 'Rename #bar to #barX',
  engine: 'GsRenameMethodRefactoring',
  mechanism: 'changeSet',
  reverseKind: null,
  deselection: 'perChange',
  dropCount: 0,
  sequence: 1,
  drifted: 0,
  outOfScope,
  page: { changes: [change], nextOffset: 2, done: true },
};

const applyResult = { applied: 1, failed: [], dropped: [], committed: false };

/** A preview with a page still to load, so More and Load all have something to fetch. */
const morePages = { ...start, total: 2, page: { ...start.page, done: false } };

/** Handlers whose `apply` runs until the test settles it, like a slow apply on the stone. */
function slowApply() {
  let succeed!: () => void;
  let fail!: (e: Error) => void;
  const running = new Promise<typeof applyResult>((resolve, reject) => {
    succeed = () => resolve(applyResult);
    fail = reject;
  });
  const apply = vi.fn(() => running);
  return {
    handlers: {
      loadPage: vi.fn(async () => ({ changes: [change], nextOffset: 3, done: true })),
      apply,
      abort: vi.fn(),
      cleanup: vi.fn(),
    },
    apply,
    succeed: () => succeed(),
    fail: (message: string) => fail(new Error(message)),
  };
}

function asPanelArg<T>(value: T): never {
  return value as unknown as never;
}

type Show = (start: never, handlers: never) => Promise<unknown>;

const PANELS: Array<{ name: string; show: Show }> = [
  { name: 'changeSignature', show: (s, h) => showChangeSignaturePanel('a', 'b', s, h) },
  { name: 'extractMethod', show: (s, h) => showExtractMethodPanel('newSel', s, h) },
  { name: 'extractSuperclass', show: (s, h) => showExtractSuperclassPanel('Extract Bar', s, h) },
  { name: 'extractTemporary', show: (s, h) => showExtractTemporaryPanel('t', s, true, h) },
  { name: 'inlineMethod', show: (s, h) => showInlineMethodPanel('bar', s, h) },
  { name: 'inlineTemporary', show: (s, h) => showInlineTemporaryPanel('t', s, h) },
  { name: 'instVarRefactor', show: (s, h) => showInstVarRefactorPanel('Add count', s, h) },
  { name: 'instVarStructure', show: (s, h) => showInstVarStructurePanel('Push up count', s, h) },
  { name: 'moveMethod', show: (s, h) => showMoveMethodPanel('Bar', s, h) },
  { name: 'pushMethod', show: (s, h) => showPushMethodPanel('Push down bar', s, h) },
  {
    name: 'renameClass',
    show: (s, h) =>
      showRenameClassPanel(
        'Foo',
        'Baz',
        s,
        { recompileSubclasses: false, migrateInstances: false, removeOldFromHistory: false },
        h,
      ),
  },
  { name: 'renameClassVar', show: (s, h) => showRenameClassVarPanel('C', 'D', s, h) },
  { name: 'renameMethod', show: (s, h) => showRenameMethodPanel('a', 'b', s, h) },
  { name: 'renameTemporary', show: (s, h) => showRenameTemporaryPanel('t', 'u', s, h) },
  { name: 'splitClass', show: (s, h) => showSplitClassPanel('Split Foo', s, h) },
  { name: 'undoRefactoring', show: (s, h) => showUndoRefactoringPanel(s, h) },
];

const applyMsg = { command: 'apply', deselected: [], ids: ['1'], options: null };
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Opens the panel and presses Apply; the apply is then running on the "stone". */
async function applying(show: Show, preview: object = start) {
  const slow = slowApply();
  const result = show(asPanelArg(preview), asPanelArg(slow.handlers));
  let outcome: { value: unknown } | undefined;
  void result.then((value) => (outcome = { value }));
  const panel = lastPanel();
  panel.__emit(applyMsg);
  await settle();
  expect(slow.apply).toHaveBeenCalledTimes(1);
  return { ...slow, result, panel, outcome: () => outcome };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('cancelling a refactoring while it applies', () => {
  it.each(PANELS)('$name: Cancel during Apply waits, then reports the change', async ({ show }) => {
    const run = await applying(show);

    run.panel.__emit({ command: 'cancel' });
    await settle();
    expect(run.outcome()).toBeUndefined();
    expect(run.panel.__disposed).toBe(false);

    run.succeed();
    await expect(run.result).resolves.toEqual(applyResult);
    expect(run.handlers.cleanup).toHaveBeenCalledTimes(1);
    expect(run.panel.__disposed).toBe(true);
  });

  it.each(PANELS)(
    '$name: closing the tab during Apply still reports the change',
    async ({ show }) => {
      const run = await applying(show);

      run.panel.dispose();
      await settle();
      expect(run.outcome()).toBeUndefined();
      expect(run.handlers.cleanup).not.toHaveBeenCalled();

      run.succeed();
      await expect(run.result).resolves.toEqual(applyResult);
      expect(run.handlers.cleanup).toHaveBeenCalledTimes(1);
    },
  );

  it.each(PANELS)(
    '$name: an apply that fails after the tab closed shows the error and ends as cancelled',
    async ({ show }) => {
      const run = await applying(show);

      run.panel.dispose();
      run.fail('lost the session');

      await expect(run.result).resolves.toBeUndefined();
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('lost the session'),
      );
      expect(run.handlers.cleanup).toHaveBeenCalledTimes(1);
    },
  );

  it.each(PANELS)('$name: Cancel before Apply still closes at once', async ({ show }) => {
    const slow = slowApply();
    const result = show(asPanelArg(start), asPanelArg(slow.handlers));
    const panel = lastPanel();

    panel.__emit({ command: 'cancel' });

    await expect(result).resolves.toBeUndefined();
    expect(slow.apply).not.toHaveBeenCalled();
    expect(slow.handlers.cleanup).toHaveBeenCalledTimes(1);
    expect(panel.__disposed).toBe(true);
  });

  it.each(PANELS)('$name: Cancel after a failed apply still closes the panel', async ({ show }) => {
    const run = await applying(show);
    run.fail('compile error');
    await settle();
    expect(run.panel.__disposed).toBe(false);

    run.panel.__emit({ command: 'cancel' });

    await expect(run.result).resolves.toBeUndefined();
    expect(run.handlers.cleanup).toHaveBeenCalledTimes(1);
  });
});

describe('an instance-variable refactoring that fails after its tab closed', () => {
  it('shows the failure the banner would have shown, and ends as not applied', async () => {
    let answer!: (r: unknown) => void;
    const handlers = {
      loadPage: vi.fn(),
      apply: vi.fn(() => new Promise((r) => (answer = r))),
      abort: vi.fn(),
      cleanup: vi.fn(),
    };
    const result = showInstVarRefactorPanel('Add count', asPanelArg(start), asPanelArg(handlers));
    const panel = lastPanel();
    panel.__emit(applyMsg);
    await settle();

    panel.dispose();
    answer({
      applied: 0,
      failed: [{ label: 'Foo', error: 'compile error' }],
      dropped: [],
      committed: false,
    });

    await expect(result).resolves.toBeUndefined();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('compile error'),
    );
    expect(handlers.cleanup).toHaveBeenCalledTimes(1);
  });
});

describe('paging while a refactoring applies, or as its tab closes', () => {
  it.each(PANELS)(
    '$name: More during Apply is ignored, so the apply is still reported',
    async ({ show }) => {
      const run = await applying(show, morePages);

      run.panel.__emit({ command: 'loadMore' });
      run.panel.dispose();
      await settle();
      expect(run.handlers.loadPage).not.toHaveBeenCalled();

      run.succeed();
      await expect(run.result).resolves.toEqual(applyResult);
      expect(run.handlers.cleanup).toHaveBeenCalledTimes(1);
    },
  );

  it.each(PANELS)(
    '$name: a tab closed during Load all ends when the page arrives, and loads no more',
    async ({ show }) => {
      let deliver!: () => void;
      const handlers = {
        loadPage: vi.fn(
          () =>
            new Promise((r) => {
              deliver = () => r({ changes: [change], nextOffset: 3, done: false });
            }),
        ),
        apply: vi.fn(),
        abort: vi.fn(),
        cleanup: vi.fn(),
      };
      mockWebview.throwsWhenDisposed = false;
      onTestFinished(() => {
        mockWebview.throwsWhenDisposed = true;
      });
      const result = show(asPanelArg(morePages), asPanelArg(handlers));
      const panel = lastPanel();

      panel.__emit({ command: 'loadAll' });
      await settle();
      panel.dispose();
      await settle();
      expect(handlers.cleanup).not.toHaveBeenCalled();

      deliver();
      await expect(result).resolves.toBeUndefined();
      await settle();
      expect(handlers.loadPage).toHaveBeenCalledTimes(1);
      expect(handlers.cleanup).toHaveBeenCalledTimes(1);
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    },
  );

  it.each(PANELS)(
    '$name: an Apply that arrives while a page loads is ignored',
    async ({ show }) => {
      let deliver!: () => void;
      const handlers = {
        loadPage: vi.fn(
          () =>
            new Promise((r) => {
              deliver = () => r({ changes: [change], nextOffset: 3, done: true });
            }),
        ),
        apply: vi.fn(async () => applyResult),
        abort: vi.fn(),
        cleanup: vi.fn(),
      };
      void show(asPanelArg(morePages), asPanelArg(handlers));
      const panel = lastPanel();

      panel.__emit({ command: 'loadMore' });
      await settle();
      panel.__emit({ command: 'apply', deselected: [] });
      await settle();
      expect(handlers.apply).not.toHaveBeenCalled();

      deliver();
      await settle();
      expect(handlers.apply).not.toHaveBeenCalled();
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    },
  );
});
