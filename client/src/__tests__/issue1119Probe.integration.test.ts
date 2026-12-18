import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { forceStopSupport } from './forceStopSupport';
import { appendFileSync } from 'node:fs';

const LOG = process.env.REPRO_LOG ?? '/dev/null';
const note = (m: string) => appendFileSync(LOG, `PROBE ${m}\n`);

describe('probe: what GemStone accepts while a finished answer is unread', () => {
  let session: ActiveSession;
  useIntegrationTest(
    (t) => {
      session = testActiveSession(t.gciLibrary, t.session);
    },
    { sessions: 3 },
  );
  const { armedSession } = forceStopSupport(() => session);

  it('reports what is accepted', async () => {
    const own = armedSession();
    const started = own.GciTsNbExecute('3 + 4', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0);
    expect(started.success).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    const gci = (own as unknown as { gci: Record<string, (...a: unknown[]) => unknown> }).gci;
    const handle = (own as unknown as { handle: () => unknown }).handle();
    const commit = gci.GciTsCommit(handle) as {
      success: boolean;
      err: { number: number; message: string };
    };
    note(`commit: success=${commit.success} err=${commit.err.number} ${commit.err.message}`);
    const exec = gci.GciTsExecute(
      handle,
      '(3 + 4) printString',
      OOP_CLASS_UTF8,
      OOP_ILLEGAL,
      OOP_NIL,
      0,
      0,
    ) as { result: unknown; err: { number: number; message: string } };
    note(`blocking execute: err=${exec.err.number} ${exec.err.message}`);
    const read = own.GciTsNbResult();
    note(`then read the answer: err=${read.err.number} result=${String(read.result)}`);
  }, 30_000);
});
