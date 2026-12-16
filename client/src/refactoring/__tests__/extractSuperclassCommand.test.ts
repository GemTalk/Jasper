import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  getSiblingClassNames: vi.fn(),
  candidatesForExtractSuperclass: vi.fn(),
  analyzeExtractSuperclass: vi.fn(),
  startExtractSuperclassPreview: vi.fn(),
  pageExtractSuperclassPreview: vi.fn(),
  applyExtractSuperclass: vi.fn(),
  clearExtractSuperclassPreview: vi.fn(),
  globalNameInUse: vi.fn(() => false),
  captureClassHistory: vi.fn(),
  commitHistoryRevert: vi.fn(),
  discardPendingCapture: vi.fn(),
  refactoringUndoStatus: vi.fn(() => '{"available":false}'),
}));
vi.mock('../extractSuperclassPanel', () => ({
  showExtractSuperclassPanel: vi.fn(),
}));

import * as vscode from 'vscode';
import * as queries from '../../browserQueries';
import { showExtractSuperclassPanel } from '../extractSuperclassPanel';
import {
  insertSuperclassCommand,
  extractSuperclassCommand,
  ExtractSuperContext,
} from '../extractSuperclassCommand';
import type { ActiveSession } from '../../sessionManager';
import { peekUndoEntry, resetUndoStacks } from '../../undo/undoStack';

/**
 * Drives the extract-superclass COMMAND orchestrator (not the engine). Pins the picker →
 * pre-flight → preview → apply → reveal flow and the "say why nothing happened" branches:
 * engine unavailable, name/picker cancellation, a decline, a failed apply, and the sibling +
 * member selection wiring. The parsers run for real; only the queries and the panel are mocked.
 */

const ctx = (over: Partial<ExtractSuperContext> = {}): ExtractSuperContext => ({
  session: { id: 1, rbSupportAvailable: true } as unknown as ActiveSession,
  className: 'Dog',
  dict: 3,
  ...over,
});

const analysisJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    decline: null,
    newClass: 'Pet',
    sharedParent: 'Animal',
    affectedCount: 3,
    ...over,
  });

const startJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    token: 'tok',
    total: 3,
    newClass: 'Pet',
    sharedParent: 'Animal',
    outOfScope: { decline: null, note: null },
    page: {
      changes: [
        {
          id: '1',
          kind: 'classAdd',
          className: 'Pet',
          isMeta: false,
          selector: null,
          category: null,
          oldSource: '',
          newSource: 'x',
        },
      ],
      nextOffset: 2,
      done: true,
    },
    ...over,
  });

const candidatesJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    decline: null,
    sharedParent: 'Animal',
    methods: [{ selector: 'eat', kind: 'identical', defaultChecked: true, reason: null }],
    instVars: [{ name: 'name', kind: 'identical', defaultChecked: true }],
    ...over,
  });

const setOpenDocs = (docs: unknown[]): void => {
  (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = docs;
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => setOpenDocs([]));

describe('insert superclass command', () => {
  it('does nothing when the engine is unavailable', async () => {
    const outcome = await insertSuperclassCommand(
      ctx({ session: { id: 1, rbSupportAvailable: false } as ActiveSession }),
    );

    expect(outcome).toBeUndefined();
    expect(queries.analyzeExtractSuperclass).not.toHaveBeenCalled();
  });

  it('does nothing when the name prompt is cancelled', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);

    const outcome = await insertSuperclassCommand(ctx());

    expect(outcome).toBeUndefined();
    expect(queries.analyzeExtractSuperclass).not.toHaveBeenCalled();
  });

  it('inserts with no siblings and no hoisted members, then reports the new class', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(analysisJson());
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({ applied: 3, failed: [] });

    const outcome = await insertSuperclassCommand(ctx());

    expect(outcome).toEqual({ newClass: 'Pet', applied: 3 });
    const [, , newName, siblings, hoist] = vi.mocked(queries.analyzeExtractSuperclass).mock
      .calls[0];
    expect(newName).toBe('Pet');
    expect(siblings).toEqual([]);
    expect(hoist).toEqual({ methods: [], instVars: [] });
  });

  it('refuses an analysis decline and never previews', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(
      analysisJson({ decline: 'a class of that name already exists' }),
    );

    await insertSuperclassCommand(ctx());

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('already exists'),
    );
    expect(queries.startExtractSuperclassPreview).not.toHaveBeenCalled();
  });
});

describe('extract superclass command', () => {
  it('threads the chosen siblings and hoisted members into the preview', async () => {
    vi.mocked(queries.getSiblingClassNames).mockReturnValue(['Cat', 'Fish']);
    vi.mocked(vscode.window.showQuickPick)
      .mockResolvedValueOnce(['Cat'] as never)
      .mockResolvedValueOnce([
        { label: 'eat', memberType: 'method', key: 'eat' },
        { label: 'name', memberType: 'ivar', key: 'name' },
      ] as never);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.candidatesForExtractSuperclass).mockResolvedValue(candidatesJson());
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(analysisJson());
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({ applied: 4, failed: [] });

    const outcome = await extractSuperclassCommand(ctx());

    expect(outcome).toEqual({ newClass: 'Pet', applied: 4 });
    const [, , , siblings, hoist] = vi.mocked(queries.analyzeExtractSuperclass).mock.calls[0];
    expect(siblings).toEqual(['Cat']);
    expect(hoist).toEqual({ methods: ['eat'], instVars: ['name'] });
  });

  it("opens the Assistant's extraction without analysing it again, since its tool already did", async () => {
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({ applied: 4, failed: [] });

    const outcome = await extractSuperclassCommand(ctx(), {
      newName: 'Pet',
      siblings: ['Cat'],
      hoist: { methods: ['eat'], instVars: [] },
    });

    expect(outcome).toEqual({ newClass: 'Pet', applied: 4 });
    expect(queries.analyzeExtractSuperclass).not.toHaveBeenCalled();
  });

  it("refuses the Assistant's extraction when the stone no longer allows it", async () => {
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(
      startJson({
        outOfScope: { decline: 'Cannot extract superclass: Pet is in use.', note: null },
      }),
    );

    const outcome = await extractSuperclassCommand(ctx(), {
      newName: 'Pet',
      siblings: [],
      hoist: { methods: [], instVars: [] },
    });

    expect(outcome).toBeUndefined();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('Pet is in use'),
    );
    expect(showExtractSuperclassPanel).not.toHaveBeenCalled();
  });

  it('saves dirty gemstone method editors before classifying, leaving other buffers alone', async () => {
    const dirtyMethod = vi.fn(async () => true);
    const cleanMethod = vi.fn(async () => true);
    const dirtyFile = vi.fn(async () => true);
    setOpenDocs([
      { isDirty: true, uri: { scheme: 'gemstone' }, save: dirtyMethod },
      { isDirty: false, uri: { scheme: 'gemstone' }, save: cleanMethod },
      { isDirty: true, uri: { scheme: 'file' }, save: dirtyFile },
    ]);
    vi.mocked(queries.getSiblingClassNames).mockReturnValue([]);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue([] as never);
    vi.mocked(queries.candidatesForExtractSuperclass).mockResolvedValue(candidatesJson());
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(analysisJson());
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({ applied: 1, failed: [] });

    await extractSuperclassCommand(ctx());

    expect(dirtyMethod).toHaveBeenCalledTimes(1);
    expect(cleanMethod).not.toHaveBeenCalled();
    expect(dirtyFile).not.toHaveBeenCalled();
    expect(queries.candidatesForExtractSuperclass).toHaveBeenCalled();
  });

  it('aborts before classifying when a dirty method buffer will not save', async () => {
    setOpenDocs([{ isDirty: true, uri: { scheme: 'gemstone' }, save: vi.fn(async () => false) }]);
    vi.mocked(queries.getSiblingClassNames).mockReturnValue([]);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');

    const outcome = await extractSuperclassCommand(ctx());

    expect(outcome).toBeUndefined();
    expect(queries.candidatesForExtractSuperclass).not.toHaveBeenCalled();
  });

  it('skips the sibling picker when the class is an only child', async () => {
    vi.mocked(queries.getSiblingClassNames).mockReturnValue([]);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.candidatesForExtractSuperclass).mockResolvedValue(candidatesJson());
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue([] as never);
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(analysisJson());
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({ applied: 1, failed: [] });

    await extractSuperclassCommand(ctx());

    const [, , , siblings] = vi.mocked(queries.analyzeExtractSuperclass).mock.calls[0];
    expect(siblings).toEqual([]);
  });

  it('does nothing when the sibling picker is cancelled', async () => {
    vi.mocked(queries.getSiblingClassNames).mockReturnValue(['Cat']);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);

    const outcome = await extractSuperclassCommand(ctx());

    expect(outcome).toBeUndefined();
    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
  });

  it('refuses a candidates decline', async () => {
    vi.mocked(queries.getSiblingClassNames).mockReturnValue([]);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.candidatesForExtractSuperclass).mockResolvedValue(
      candidatesJson({ decline: 'no can do' }),
    );

    await extractSuperclassCommand(ctx());

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('no can do'),
    );
    expect(queries.analyzeExtractSuperclass).not.toHaveBeenCalled();
  });

  it('offers to undo the extraction, on the toast and on the undo stack', async () => {
    // The extraction records its reversal in the stone; a bare toast left that record with no
    // way to reach it — no button, and nothing on the status bar or Ctrl+K U.
    resetUndoStacks();
    vi.mocked(queries.getSiblingClassNames).mockReturnValue([]);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.candidatesForExtractSuperclass).mockResolvedValue(candidatesJson());
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue([] as never);
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(analysisJson());
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({ applied: 3, failed: [] });
    vi.mocked(queries.refactoringUndoStatus).mockReturnValue(
      JSON.stringify({
        available: true,
        label: "Extract superclass 'Pet'",
        engine: 'GsExtractSuperclassRefactoring',
        sequence: 2,
        total: 3,
      }),
    );

    await extractSuperclassCommand(ctx());

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('applied 3 change(s)'),
      'Undo',
    );
    expect(peekUndoEntry(1)).toMatchObject({ kind: 'refactoring', sequence: 2 });
  });

  it('reports a failed apply and does not reveal', async () => {
    vi.mocked(queries.getSiblingClassNames).mockReturnValue([]);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Pet');
    vi.mocked(queries.candidatesForExtractSuperclass).mockResolvedValue(candidatesJson());
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue([] as never);
    vi.mocked(queries.analyzeExtractSuperclass).mockResolvedValue(analysisJson());
    vi.mocked(queries.startExtractSuperclassPreview).mockResolvedValue(startJson());
    vi.mocked(showExtractSuperclassPanel).mockResolvedValue({
      applied: 1,
      failed: [{ id: '2', label: 'Dog', error: 'boom' }],
    });

    const outcome = await extractSuperclassCommand(ctx());

    expect(outcome).toBeUndefined();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  // The new-superclass name must be checked against the SYMBOL LIST, not just its format. The
  // engine's collision precondition uses `environment classNamed:`, which answers nil for a
  // non-class global — so a name bound to, say, a collection passes the precondition and the
  // apply then rebinds that key to the new class, destroying the global. Mirrors the rename
  // guard (ExplorerController.validateRenameTarget).
  describe('new-superclass name validation', () => {
    const validatorFrom = (): ((v: string) => string | undefined) => {
      const opts = vi.mocked(vscode.window.showInputBox).mock.calls[0][0] as {
        validateInput: (v: string) => string | undefined;
      };
      return opts.validateInput;
    };

    it('rejects a name already bound to a global, while the user is still typing', async () => {
      vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);
      vi.mocked(queries.globalNameInUse).mockReturnValue(true);

      await insertSuperclassCommand(ctx());

      expect(validatorFrom()('Pet')).toMatch(/already in use/);
      expect(queries.globalNameInUse).toHaveBeenCalledWith(expect.anything(), 'Pet');
    });

    it('accepts a well-formed name that is not in use', async () => {
      vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);
      vi.mocked(queries.globalNameInUse).mockReturnValue(false);

      await insertSuperclassCommand(ctx());

      expect(validatorFrom()('Pet')).toBeUndefined();
    });

    it('reports a format problem without a round trip to the stone', async () => {
      vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);
      vi.mocked(queries.globalNameInUse).mockClear();

      await insertSuperclassCommand(ctx());

      expect(validatorFrom()('lowercase')).toMatch(/uppercase letter/);
      expect(queries.globalNameInUse).not.toHaveBeenCalled();
    });
  });
});
