import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { GciLibrary } from '../../gciLibrary';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { assistantCodeExecutor } from '../../assistant/queries/scanExecutor';
import type { ActiveSession } from '../../sessionManager';
import { OOP_ILLEGAL } from '../../gciConstants';
import { DebuggerPanel } from '../debuggerPanel';
import { continueExecution, type StepResult } from '../debugQueries';

/** What the Jasper Assistant reads of a real halt, through the Debugger that is open on it. */
describe('the stopped stack the Jasper Assistant reads (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  let session: ActiveSession;
  let opened: DebuggerPanel | undefined;
  let cleared: Promise<void>;

  const openDebuggerAt = (code: string): void => {
    const { err } = gci.GciTsExecute(
      handle,
      code,
      gci.utf8ClassOop(handle),
      OOP_ILLEGAL,
      gci.nilOop(),
      0,
      0,
    );
    expect(err.number).not.toBe(0);
    cleared = new Promise((resolve) => {
      opened = DebuggerPanel.create(
        session,
        BigInt(err.context ?? 0),
        err.message,
        undefined,
        resolve,
      );
    });
    const webview = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value.webview;
    for (const [listener] of vi.mocked(webview.onDidReceiveMessage).mock.calls) {
      (listener as (m: unknown) => void)({ command: 'ready' });
    }
  };
  const read = (frame?: number) =>
    DebuggerPanel.readForAssistant(session.id, assistantCodeExecutor(session), { frame });
  /** The Debugger's own side of its buttons. */
  const internals = () =>
    opened as unknown as {
      frames: { level: number; label: string }[];
      step(command: 'stepOver', level: number): Promise<void>;
      restartFrame(serverLevel: number): Promise<void>;
      handleContinueResult(result: StepResult): void;
    };
  const frameNamed = (listing: string, name: string) =>
    Number(
      listing
        .split('\n')
        .find((l) => /^\d+\. /.test(l) && l.includes(name))!
        .split('.')[0],
    );

  beforeEach(() => {
    session = testActiveSession(gci, handle);
    gci.executeAndFetchString(
      handle,
      `| cls |
cls := Object subclass: 'JasperMarkedOrder' instVarNames: #('total') classVars: #()
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals.
cls compileMethod: 'addTax: rate
  | added |
  added := rate + 1.
  ^ total * added'
  dictionaries: System myUserProfile symbolList category: 'test'.
'ok'`,
    );
  });
  afterEach(async () => {
    if (!opened) return;
    opened.close();
    opened = undefined;
    // The stopped process is cleared on a worker, which holds the session until it ends.
    await cleared;
  });

  it('lists the error, and each frame with its arguments and temporaries', async () => {
    openDebuggerAt('JasperMarkedOrder new addTax: 2');

    const listing = await read();

    expect(listing).toMatch(/^stack: \d+\nStopped with: .*\*/);
    expect(listing).toContain('JasperMarkedOrder>>#addTax:');
    expect(listing).toContain('rate = 2');
    expect(listing).toContain('added = 3');
    expect(listing).toContain('Executed Code');
  });

  it('gives one frame with its instance variables and the line it is stopped on', async () => {
    openDebuggerAt('JasperMarkedOrder new addTax: 2');
    const level = frameNamed(await read(), 'addTax:');

    const detail = await read(level);

    expect(detail).toContain('total = nil');
    expect(detail).toMatch(/^> +\^ total \* added$/m);
    expect(detail).toContain('Stopped at the send that begins: * added');
  });

  it('gives the code that was run, which is in no class, with the line it is stopped on', async () => {
    openDebuggerAt('| order |\norder := JasperMarkedOrder new.\norder addTax: 2');
    const level = frameNamed(await read(), 'Executed Code');

    const detail = await read(level);

    expect(detail).toMatch(/^> order addTax: 2$/m);
  });

  it('gives the variables of a block inside the code that was run, where it stopped', async () => {
    openDebuggerAt('[:given | given addTax: 2] value: JasperMarkedOrder new');
    const listing = await read();

    const detail = await read(frameNamed(listing, 'Executed Code'));

    expect(listing).toContain('given = aJasperMarkedOrder');
    expect(detail).toContain('given = aJasperMarkedOrder');
  });

  it('keeps the same stack, read correctly, after GemStone refuses to continue the code', async () => {
    gci.executeAndFetchString(
      handle,
      `JasperMarkedOrder compileMethod: 'failWith: kept
  Error signal: ''boom''.
  ^ kept'
  dictionaries: System myUserProfile symbolList category: 'test'.
'ok'`,
    );
    openDebuggerAt('| outer | outer := 7. JasperMarkedOrder new failWith: 3. outer');
    const { gsProcess } = opened as unknown as { gsProcess: bigint };
    const shown = internals().frames.map((f) => f.label);
    let result = continueExecution(session, gsProcess);
    while (result.errorNumber !== 6011) {
      internals().handleContinueResult(result);
      result = continueExecution(session, gsProcess);
    }

    internals().handleContinueResult(result);

    const listing = await read();
    expect(internals().frames.map((f) => f.label)).toEqual(shown);
    expect(await read(frameNamed(listing, 'failWith:'))).toContain('kept = 3');
    expect(await read(frameNamed(listing, 'Executed Code'))).toContain('outer = 7');
    expect(listing).not.toContain('UncontinuableError');
  });

  it('says which error a step ran into', async () => {
    openDebuggerAt('| order | order := JasperMarkedOrder new. order halt. order addTax: 2');

    for (let step = 0; step < 10 && !(await read()).includes('addTax:'); step++) {
      await internals().step('stepOver', internals().frames.at(-1)!.level);
    }

    expect(await read()).toMatch(/Stopped with: .*does not understand/);
  });

  it('says there was no error after an ordinary step', async () => {
    openDebuggerAt('| a | a := 3. self halt. a := a + 1. a');

    await internals().step('stepOver', 1);

    expect(await read()).toContain('Stopped with: (no error');
  });

  it('gives the error, not a notice the Debugger shows in its place', async () => {
    openDebuggerAt('JasperMarkedOrder new addTax: 2');

    await internals().restartFrame(1);

    expect(await read()).toMatch(/Stopped with: .*does not understand/);
  });

  it('leaves the stack as it is when the user steps during a slow read', async () => {
    gci.executeAndFetchString(
      handle,
      `JasperMarkedOrder compileMethod: 'printOn: aStream
  (Delay forMilliseconds: 800) wait.
  aStream nextPutAll: ''slow'''
  dictionaries: System myUserProfile symbolList category: 'test'.
'ok'`,
    );
    openDebuggerAt('JasperMarkedOrder new addTax: 2');
    const before = internals().frames.map((f) => f.label);
    const reading = read();
    await new Promise((resolve) => setTimeout(resolve, 100));

    await internals().step('stepOver', 1);

    expect(internals().frames.map((f) => f.label)).toEqual(before);
    expect(await reading).toContain('self = slow');
  });

  it('shows the variables of a frame chosen during a slow read once the read is done', async () => {
    openDebuggerAt('JasperMarkedOrder new addTax: 2');
    const webview = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value.webview;
    const execute = assistantCodeExecutor(session);
    const reading = DebuggerPanel.readForAssistant(session.id, (code) => {
      const answer = execute(code);
      for (const [listener] of vi.mocked(webview.onDidReceiveMessage).mock.calls) {
        (listener as (m: unknown) => void)({ command: 'selectFrame', level: 1 });
      }
      return answer;
    });

    await reading;

    const shown = vi
      .mocked(webview.postMessage)
      .mock.calls.map(([m]: unknown[]) => m as { command: string; groups?: { title: string }[] })
      .filter((m: { command: string }) => m.command === 'variables')
      .at(-1);
    expect(shown!.groups!.map((g: { title: string }) => g.title)).toContain('Receiver');
  });

  it('says so when no Debugger is open', async () => {
    await expect(read()).rejects.toThrow('No Debugger is open');
  });

  it('says so when asked for a frame the stack does not have', async () => {
    openDebuggerAt('JasperMarkedOrder new addTax: 2');

    await expect(read(999)).rejects.toThrow('no frame 999');
  });

  it('discards what it read when the Debugger moved on meanwhile', async () => {
    openDebuggerAt('JasperMarkedOrder new addTax: 2');
    const execute = assistantCodeExecutor(session);

    const reading = DebuggerPanel.readForAssistant(session.id, async (code) => {
      const answer = await execute(code);
      (opened as unknown as { refresh(): void }).refresh();
      return answer;
    });

    await expect(reading).rejects.toThrow('moved on');
  });
});
