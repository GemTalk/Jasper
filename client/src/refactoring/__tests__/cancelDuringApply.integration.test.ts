import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { requireServerPluginFeature } from '../../__tests__/requireServerPluginFeature';
import { pluginFeatures } from '../../serverPlugin/pluginFeatures';
import { PREVIEW_PAGE_BYTES, startRenameMethodPreview } from '../queries/previewRenameMethod';
import { applyRenameMethod as applyRenameMethodNow } from '../queries/previewRenameMethod';
import { startRenameClassPreview } from '../queries/previewRenameClass';
import { startRenameClassVarPreview } from '../queries/previewRenameClassVar';
import { startUndoRefactoringPreview } from '../queries/previewUndoRefactoring';
import * as renameMethod from '../renameMethodPreview';
import * as renameClass from '../renameClassPreview';
import * as renameClassVar from '../renameClassVarPreview';
import { parseUndoStartPreview, parseUndoPage } from '../undoRefactoringPreview';
import { parseApplyResult } from '../previewEnvelope';
import { showRenameMethodPanel } from '../renameMethodPanel';
import { showRenameClassPanel } from '../renameClassPanel';
import { showRenameClassVarPanel } from '../renameClassVarPanel';
import { showUndoRefactoringPanel } from '../undoRefactoringPanel';

/**
 * Cancelling a refactoring, or closing its tab, while a real apply is running on the stone.
 * The apply must land and be reported, and the preview must be dropped only after it, so the
 * session is free for the next call.
 *
 * Not timing-dependent: the Cancel or close is sent straight after the apply's non-blocking
 * call has gone to the gem, before anything is awaited, so it always arrives mid-apply however
 * fast the stone is. Many senders make each apply a real one, not a single compile.
 *
 * Fully transient: the harness aborts each test, so the fixture and the applied change go.
 * All Smalltalk here is ASCII-only for the 3.6.x matrix.
 */
describe('cancelling a refactoring while it applies on the stone (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const exec = (code: string): string => q.executeFetchString(session(), code);
  const asyncExec = (_label: string, code: string): Promise<string> => Promise.resolve(exec(code));

  const HOST = 'CdaItHost';
  const SENDERS = 1000;

  /** A class whose many methods each send `cdaTarget` and read the class and its class
   *  variable, so every refactoring below has SENDERS methods to recompile. */
  const defineFixture = (): void => {
    q.compileClassDefinition(
      session(),
      `Object subclass: '${HOST}' instVarNames: #() classVars: #(CdaRate) ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    q.compileMethod(session(), HOST, false, 'fixture', 'cdaTarget\n\t^ 42');
    // One call for every sender: compiling them one round trip at a time would dwarf the test.
    exec(`| cls syms |
cls := System myUserProfile symbolList objectNamed: #'${HOST}'.
syms := System myUserProfile symbolList.
1 to: ${SENDERS} do: [:i |
  cls
    compileMethod: 'cdaSender' , i printString , '
  ^ self cdaTarget + ' , i printString , ' + (CdaRate ifNil: [0]) + ${HOST} name size'
    dictionaries: syms
    category: 'fixture'
    environmentId: 0].
'ok'`);
  };

  const defines = (cls: string, selector: string): boolean =>
    exec(
      `((System myUserProfile symbolList objectNamed: #'${cls}') ifNil: [false] ifNotNil: [:c | ` +
        `(c compiledMethodAt: #'${selector}' environmentId: 0 otherwise: nil) notNil]) printString`,
    ).trim() === 'true';
  const senderSource = (cls: string, i: number): string =>
    exec(
      `((System myUserProfile symbolList objectNamed: #'${cls}') compiledMethodAt: #'cdaSender${i}') sourceString`,
    );

  type Interrupt = 'cancel' | 'close';

  interface MockPanel {
    dispose: () => void;
    webview: { onDidReceiveMessage: { mock: { calls: Array<[(m: unknown) => void]> } } };
  }
  const lastPanel = (): MockPanel => {
    const create = vscode.window.createWebviewPanel as unknown as {
      mock: { results: Array<{ value: MockPanel }> };
    };
    return create.mock.results[create.mock.results.length - 1].value;
  };
  const send = (panel: MockPanel, message: unknown): void => {
    for (const [handler] of panel.webview.onDidReceiveMessage.mock.calls) handler(message);
  };

  /**
   * Wraps a panel's real apply and clear. The apply goes to the gem, then the user cancels or
   * closes the tab at once. The clear records whether the apply had finished when it ran,
   * and any error it raised.
   */
  function interruptedRun(interrupt: Interrupt) {
    let applyDone = false;
    const clears: Array<{ afterApply: boolean; error?: string }> = [];
    return {
      apply<T>(run: () => Promise<T>): Promise<T> {
        const call = run().finally(() => (applyDone = true));
        const panel = lastPanel();
        if (interrupt === 'cancel') send(panel, { command: 'cancel' });
        else panel.dispose();
        return call;
      },
      clear(drop: () => unknown): void {
        try {
          drop();
          clears.push({ afterApply: applyDone });
        } catch (e) {
          clears.push({ afterApply: applyDone, error: e instanceof Error ? e.message : String(e) });
        }
      },
      clears,
    };
  }

  const pressApply = (): void => send(lastPanel(), { command: 'apply', deselected: [] });

  const INTERRUPTS: Interrupt[] = ['cancel', 'close'];

  it.for(INTERRUPTS)(
    'a method rename with many senders still lands and is reported (%s)',
    { timeout: 120_000 },
    async (interrupt, ctx) => {
      requireServerPluginFeature(pluginFeatures.refactoring, ctx, session());
      defineFixture();
      const token = `cda-rm-${interrupt}`;
      const start = renameMethod.parseStartPreview(
        await startRenameMethodPreview(
          asyncExec,
          HOST,
          'cdaTarget',
          ['cdaAnswer'],
          [],
          { kind: 'class' },
          token,
          PREVIEW_PAGE_BYTES,
        ),
      );
      const run = interruptedRun(interrupt);

      const shown = showRenameMethodPanel('cdaTarget', 'cdaAnswer', start, {
        loadPage: async (offset) =>
          renameMethod.parsePage(
            await q.pageRenameMethodPreview(session(), token, offset, PREVIEW_PAGE_BYTES),
          ),
        apply: (deselected) =>
          run.apply(async () =>
            renameMethod.parseApplyResult(
              await q.applyRenameMethod(session(), token, deselected, 'Rename #cdaTarget'),
            ),
          ),
        cleanup: () => run.clear(() => q.clearRenameMethodPreview(session(), token)),
      });
      pressApply();
      const result = await shown;

      expect(result).toMatchObject({ applied: start.total, failed: [] });
      expect(defines(HOST, 'cdaAnswer')).toBe(true);
      expect(senderSource(HOST, SENDERS)).toContain('self cdaAnswer');
      expect(run.clears).toEqual([{ afterApply: true }]);
    },
  );

  it.for(INTERRUPTS)(
    'a class rename with many references still lands and is reported (%s)',
    { timeout: 120_000 },
    async (interrupt, ctx) => {
      requireServerPluginFeature(pluginFeatures.refactoring, ctx, session());
      defineFixture();
      const token = `cda-rc-${interrupt}`;
      const RENAMED = 'CdaItRenamedHost';
      const options = {
        copyMethods: true,
        recompileSubclasses: true,
        migrateInstances: false,
        removeOldFromHistory: false,
      };
      const start = renameClass.parseStartPreview(
        await startRenameClassPreview(
          asyncExec,
          HOST,
          RENAMED,
          { kind: 'wholeSystem' },
          options,
          token,
          PREVIEW_PAGE_BYTES,
        ),
      );
      const run = interruptedRun(interrupt);

      const shown = showRenameClassPanel(HOST, RENAMED, start, options, {
        loadPage: async (offset) =>
          renameClass.parsePage(
            await q.pageRenameClassPreview(session(), token, offset, PREVIEW_PAGE_BYTES),
          ),
        apply: (deselected) =>
          run.apply(async () =>
            renameClass.parseApplyResult(await q.applyRenameClass(session(), token, deselected)),
          ),
        cleanup: () => run.clear(() => q.clearRenameClassPreview(session(), token)),
      });
      pressApply();
      const result = await shown;

      expect(result).toMatchObject({ applied: start.total, failed: [] });
      expect(senderSource(RENAMED, SENDERS)).toContain(`${RENAMED} name size`);
      expect(run.clears).toEqual([{ afterApply: true }]);
    },
  );

  it.for(INTERRUPTS)(
    'a class-variable rename with many readers still lands and is reported (%s)',
    { timeout: 120_000 },
    async (interrupt, ctx) => {
      requireServerPluginFeature(pluginFeatures.refactoring, ctx, session());
      defineFixture();
      const token = `cda-rcv-${interrupt}`;
      const start = renameClassVar.parseStartPreview(
        await startRenameClassVarPreview(
          asyncExec,
          HOST,
          'CdaRate',
          'CdaFactor',
          token,
          PREVIEW_PAGE_BYTES,
        ),
      );
      const run = interruptedRun(interrupt);

      const shown = showRenameClassVarPanel('CdaRate', 'CdaFactor', start, {
        loadPage: async (offset) =>
          renameClassVar.parsePage(
            await q.pageRenameClassVarPreview(session(), token, offset, PREVIEW_PAGE_BYTES),
          ),
        apply: () =>
          run.apply(async () =>
            renameClassVar.parseApplyResult(await q.applyRenameClassVar(session(), token)),
          ),
        cleanup: () => run.clear(() => q.clearRenameClassVarPreview(session(), token)),
      });
      pressApply();
      const result = await shown;

      expect(result).toMatchObject({ applied: start.total, failed: [] });
      expect(senderSource(HOST, SENDERS)).toContain('CdaFactor');
      expect(run.clears).toEqual([{ afterApply: true }]);
    },
  );

  it.for(INTERRUPTS)(
    'undoing a rename with many senders still lands and is reported (%s)',
    { timeout: 120_000 },
    async (interrupt, ctx) => {
      requireServerPluginFeature(pluginFeatures.refactoring, ctx, session());
      defineFixture();
      await startRenameMethodPreview(
        asyncExec,
        HOST,
        'cdaTarget',
        ['cdaAnswer'],
        [],
        { kind: 'class' },
        'cda-undo-forward',
        PREVIEW_PAGE_BYTES,
      );
      await applyRenameMethodNow(asyncExec, 'cda-undo-forward', [], 'Rename #cdaTarget');
      expect(defines(HOST, 'cdaAnswer')).toBe(true);

      const token = `cda-undo-${interrupt}`;
      const start = parseUndoStartPreview(
        await startUndoRefactoringPreview(asyncExec, token, PREVIEW_PAGE_BYTES),
      );
      const run = interruptedRun(interrupt);

      const shown = showUndoRefactoringPanel(start, {
        loadPage: async (offset) =>
          parseUndoPage(
            await q.pageUndoRefactoringPreview(session(), token, offset, PREVIEW_PAGE_BYTES),
          ),
        apply: (deselected) =>
          run.apply(async () =>
            parseApplyResult(await q.applyUndoRefactoring(session(), token, deselected)),
          ),
        cleanup: () => run.clear(() => q.clearUndoRefactoringPreview(session(), token)),
      });
      pressApply();
      const result = await shown;

      expect(result).toMatchObject({ applied: start.total, failed: [] });
      expect(defines(HOST, 'cdaTarget')).toBe(true);
      expect(defines(HOST, 'cdaAnswer')).toBe(false);
      expect(senderSource(HOST, SENDERS)).toContain('self cdaTarget');
      expect(run.clears).toEqual([{ afterApply: true }]);
    },
  );
});
