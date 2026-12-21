// When the gem answers a SigAbort for an idle session, GemStone reports it once,
// to whichever call comes next. The session must hear of it whatever that call
// is, and a Smalltalk cell that gets it must say so rather than run on the
// refreshed view. https://github.com/GemTalk/Jasper/issues/972
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
import * as queries from '../browserQueries';
import type { GciLibrary } from '../gciLibrary';
import { setGemAutoServiceSigAbort, setTransactionMode } from '../queries/transactionMode';
import { evalSmalltalk } from '../smalltalkNotebookController';
import { endClientForwarderMode, installTranscriptSink } from '../transcriptSink';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest, type GciTestContext } from './useIntegrationTest';

const KEY = '#JasperIssue972Value';
const READ_CELL = `UserGlobals at: ${KEY} otherwise: nil`;

describe('the gem aborting an idle session by itself (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let context: GciTestContext;

  useIntegrationTest(
    (testContext) => {
      context = testContext;
      gci = testContext.gciLibrary;
      handle = testContext.session;
    },
    { sessions: 2 },
  );

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const exec = (code: string): string => gci.executeAndFetchString(handle, code);

  // As a manualBegin session that has written outside a transaction: Jasper arms
  // GemAutoServiceSigAbort whenever a session enters manualBegin.
  beforeEach(() => {
    expect(installTranscriptSink(session())).toBe(true);
    setTransactionMode(exec, 'manualBegin');
    setGemAutoServiceSigAbort(exec, true);
    exec(`System abortTransaction. 'ok'`);
    expect(exec('System inTransaction printString').trim()).toBe('false');
    exec(`UserGlobals at: ${KEY} put: 42. 'ok'`);
  });

  afterEach(() => {
    endClientForwarderMode(session());
    setGemAutoServiceSigAbort(exec, false);
    setTransactionMode(exec, 'autoBegin');
  });

  /** Have a second session ask this one for its commit record, then give the gem time to answer. */
  async function sigAbortFromAnotherSession(): Promise<void> {
    const sessionId = exec('System session printString').trim();
    context.withTransientSession((other) => {
      // A positive argument is read as a serial number; a session id goes negated.
      gci.executeAndFetchString(
        other,
        `System sendSigAbortToSession: ${sessionId} negated. 'sent'`,
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  it('lets a cell see its own uncommitted value when no SigAbort came', async () => {
    expect(await evalSmalltalk(session(), READ_CELL)).toBe('42');
  });

  it('stops a cell that gets it, saying the uncommitted changes were discarded', async () => {
    await sigAbortFromAnotherSession();

    await expect(evalSmalltalk(session(), READ_CELL)).rejects.toThrow(
      /Your view of the repository was refreshed.*GemStone error 300[78].*discarded/s,
    );
  }, 15_000);

  it('is heard by the session even when the call that gets it drops the error', async () => {
    const watched = session();
    const heard = vi.fn();
    watched.onGemAutoAbort(heard);
    await sigAbortFromAnotherSession();

    try {
      queries.getDictionaryNames(watched);
    } catch {
      // As the Explorer does when the active session changes.
    }

    expect(heard).toHaveBeenCalledOnce();
  }, 15_000);
});
