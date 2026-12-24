// Throwaway CI probe for issue #1102 (branch eric/wip/issue1102-delay-probe). Not for merge.
import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));
import type { GciLibrary } from '../gciLibrary';
import { GCI_PERFORM_FLAG_ENABLE_DEBUG, GCI_PERFORM_FLAG_INTERPRETED, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { useIntegrationTest } from './useIntegrationTest';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FLAGS = GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED;
const DELAY_2S = `| t | t := Time millisecondClockValue. (Delay forMilliseconds: 2000) wait. (Time millisecondClockValue - t) printString`;
const SEMA_2S = `| t r | t := Time millisecondClockValue. r := Semaphore new waitForMilliseconds: 2000. (Time millisecondClockValue - t) printString`;
const SETTLE = `(Delay forMilliseconds: 1) wait. 'settled'`;

describe('probe #1102: timed waits after a stopped Delay (integration)', () => {
  let gci: GciLibrary;
  let session: unknown;
  useIntegrationTest((t) => {
    gci = t.gciLibrary;
    session = t.session;
  });
  const sh = (c: string) => gci.executeAndFetchString(session, c);

  async function stopDelayWithSoftBreak() {
    gci.GciTsNbExecute(session, '(Delay forSeconds: 20) wait. 42', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, FLAGS, 0);
    await sleep(300);
    gci.GciTsBreak(session, false);
    const r = gci.GciTsNbResult(session);
    gci.GciTsClearStack(session, BigInt(r.err.context as unknown as bigint));
    return r.err.number;
  }

  async function measure(code: string, settle: boolean) {
    const version = sh('System gemVersionReport at: #gsRelease');
    const err = await stopDelayWithSoftBreak();
    if (settle) sh(SETTLE);
    await sleep(1000);
    const first = Number(sh(code));
    const second = Number(sh(code));
    return { version, platform: process.platform, err, first, second };
  }

  for (const settle of [false, true]) {
    const how = settle ? 'with the 1 ms settle' : 'raw';
    it(`${how}: the next 2 s Delay after a stop waits its full time`, async () => {
      const m = await measure(DELAY_2S, settle);
      expect(m.first, `PROBE1102 ${how} Delay ${JSON.stringify(m)}`).toBeGreaterThanOrEqual(1900);
      expect(m.second, `PROBE1102 ${how} Delay ${JSON.stringify(m)}`).toBeGreaterThanOrEqual(1900);
    }, 60_000);
    it(`${how}: the next 2 s Semaphore timeout after a stop waits its full time`, async () => {
      const m = await measure(SEMA_2S, settle);
      expect(m.first, `PROBE1102 ${how} Semaphore ${JSON.stringify(m)}`).toBeGreaterThanOrEqual(1900);
    }, 60_000);
  }
});
