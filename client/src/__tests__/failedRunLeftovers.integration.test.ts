import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
import type { GciError, GciLibrary } from '../gciLibrary';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, toBigInt } from '../gciConstants';
import { clearStack, evaluateInFrame, evaluateInFrameNb } from '../debugger/debugQueries';
import { pinObject, unpinObjects } from '../exportSetPins';
import {
  executeFetchString,
  executeFetchStringAsync,
  executeFetchStringWithLimit,
} from '../browserQueries';
import { clearInBackground, runNbCall, stoppedRunHolds } from '../nbRunner';
import { clearFailedRun } from '../activeSession';
import { failCell } from '../notebookCellResult';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';

describe("what a failed run's error leaves in the session (integration)", () => {
  let session: ActiveSession;
  let gciLibrary: GciLibrary;

  useIntegrationTest((testContext) => {
    gciLibrary = testContext.gciLibrary;
    session = testActiveSession(testContext.gciLibrary, testContext.session);
  });

  function exportSet(): Set<bigint> {
    const listed = executeFetchString(
      session,
      `| ws | ws := WriteStream on: String new.
       (GsBitmap newForHiddenSet: #PureExportSet) asArray do: [:each | ws print: each asOop; space].
       ws contents`,
    ).trim();
    return new Set(listed === '' ? [] : listed.split(/\s+/).map(BigInt));
  }

  function gainedSince(before: Set<bigint>): bigint[] {
    return [...exportSet()].filter((oop) => !before.has(oop));
  }

  function failedExecute(code: string): GciError {
    const { err } = session.GciTsExecute(code, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0);
    expect(err.number).not.toBe(0);
    return err;
  }

  function newObject(): bigint {
    return session.GciTsExecute('Object new', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0).result;
  }

  async function sessionFree(): Promise<void> {
    await vi.waitFor(() => expect(stoppedRunHolds(session)).toBe(false), { timeout: 10_000 });
  }

  describe('a run that stops in a suspended process', () => {
    it('keeps the process and its error until the process is cleared, so the Debugger can use them', async () => {
      const before = exportSet();
      const err = failedExecute(`self error: 'oops'`);
      try {
        expect(gainedSince(before)).toEqual(
          expect.arrayContaining([toBigInt(err.context), toBigInt(err.exceptionObj)]),
        );
      } finally {
        await clearStack(session, toBigInt(err.context));
      }
    });

    it('releases the process, its exception and its args once the process is cleared, as closing the Debugger does', async () => {
      const before = exportSet();
      const err = failedExecute('Object new new');

      await clearStack(session, toBigInt(err.context));

      expect(gainedSince(before)).toEqual([]);
    });

    it('releases what every stop of the process left behind, as a Debugger Resume that hits another error does', async () => {
      const before = exportSet();
      const first = failedExecute(`self error: 'first'. Object new new`);
      const gsProcess = toBigInt(first.context);

      const { err: second } = session.GciTsContinueWith(gsProcess, OOP_ILLEGAL, null, 0);
      expect(second.number).not.toBe(0);
      await clearStack(session, gsProcess);

      expect(gainedSince(before)).toEqual([]);
    });

    it('releases what a stop left behind once the run is resumed and finishes, keeping the process until it is cleared', async () => {
      const before = exportSet();
      const halted = failedExecute(`self halt. 3`);
      const gsProcess = toBigInt(halted.context);

      const { result, err } = session.GciTsContinueWith(gsProcess, OOP_ILLEGAL, null, 0);

      expect(err.number).toBe(0);
      expect(toBigInt(result)).toBe(0x1an);
      expect(gainedSince(before)).toEqual([gsProcess]);
      await clearStack(session, gsProcess);
      expect(gainedSince(before)).toEqual([]);
    });

    it('releases them too when the run is resumed without blocking', async () => {
      const before = exportSet();
      const halted = failedExecute(`self halt. 3`);
      const gsProcess = toBigInt(halted.context);

      const { err } = await session.GciTsContinueWithAsync(gsProcess, OOP_ILLEGAL, null, 0);

      expect(err.number).toBe(0);
      expect(gainedSince(before)).toEqual([gsProcess]);
      await clearStack(session, gsProcess);
      expect(gainedSince(before)).toEqual([]);
    });

    describe.each([
      [
        'blocking',
        (gsProcess: bigint) => session.GciTsContinueWith(gsProcess, OOP_ILLEGAL, null, 0),
      ],
      [
        'without blocking',
        (gsProcess: bigint) => session.GciTsContinueWithAsync(gsProcess, OOP_ILLEGAL, null, 0),
      ],
    ])('a resumed run that finishes, %s', (_how, resume) => {
      it.each([
        ['an object its error named', `| x | x := Array new: 3. x at: 9. x`],
        ['a new object', `| x | x := Array new: 3. x at: 9. Object new`],
      ])('keeps its answer exported when the answer is %s', async (_answer, code) => {
        const err = failedExecute(code);
        const gsProcess = toBigInt(err.context);

        const { result, err: resumed } = await resume(gsProcess);
        const answer = toBigInt(result);
        try {
          expect(resumed.number).toBe(0);
          expect(exportSet().has(answer)).toBe(true);
        } finally {
          await clearStack(session, gsProcess);
          session.GciTsReleaseObjs([answer]);
        }
      });
    });

    it('keeps everything when clearing the process fails, as it may still be suspended', async () => {
      const err = failedExecute(`self error: 'oops'`);
      const gsProcess = toBigInt(err.context);
      const clear = vi
        .spyOn(gciLibrary, 'GciTsClearStackAsync')
        .mockImplementationOnce(async () => ({
          success: false,
          err: { ...err, number: 2203, message: 'busy' },
        }));
      try {
        await clearStack(session, gsProcess);
        expect(clear).toHaveBeenCalled();

        expect(exportSet().has(toBigInt(err.exceptionObj))).toBe(true);
      } finally {
        clear.mockRestore();
        await clearStack(session, gsProcess);
      }
    });

    it('keeps an arg an Inspector has pinned', async () => {
      const receiver = session.GciTsExecute(
        'Object new',
        OOP_CLASS_UTF8,
        OOP_ILLEGAL,
        OOP_NIL,
        0,
        0,
      ).result;
      pinObject(session, receiver);
      try {
        const err = failedExecute(`(Object _objectForOop: ${receiver}) new`);

        await clearStack(session, toBigInt(err.context));

        expect(exportSet().has(receiver)).toBe(true);
      } finally {
        unpinObjects(session, [receiver]);
      }
    });
  });

  describe('a failed run nothing will debug', () => {
    it('leaves nothing in the session once its process is cleared', () => {
      const before = exportSet();
      const err = failedExecute(`self error: 'oops'`);

      clearFailedRun(session, err);

      expect(gainedSince(before)).toEqual([]);
    });

    it('never clears a process the caller names as one being debugged', async () => {
      const err = failedExecute(`self error: 'oops'`);
      const gsProcess = toBigInt(err.context);
      try {
        clearFailedRun(session, err, [gsProcess]);

        expect(exportSet().has(gsProcess)).toBe(true);
      } finally {
        await clearStack(session, gsProcess);
      }
    });

    it("keeps a perform's receiver, which the caller still holds", async () => {
      const receiver = session.GciTsExecute(
        'Object new',
        OOP_CLASS_UTF8,
        OOP_ILLEGAL,
        OOP_NIL,
        0,
        0,
      ).result;
      try {
        const { err } = session.GciTsPerform(receiver, OOP_ILLEGAL, 'new', [], 0, 0);
        expect(err.number).not.toBe(0);

        await clearStack(session, toBigInt(err.context));

        expect(exportSet().has(receiver)).toBe(true);
      } finally {
        session.GciTsReleaseObjs([receiver]);
      }
    });

    it("keeps the object a run's code ran as self, which the caller still holds", async () => {
      const receiver = newObject();
      try {
        const { err } = session.GciTsExecute('self new', OOP_CLASS_UTF8, receiver, OOP_NIL, 0, 0);
        expect(err.number).not.toBe(0);

        await clearStack(session, toBigInt(err.context));

        expect(exportSet().has(receiver)).toBe(true);
      } finally {
        session.GciTsReleaseObjs([receiver]);
      }
    });

    it("keeps a non-blocking perform's receiver, which the caller still holds", async () => {
      const receiver = newObject();
      try {
        await expect(
          runNbCall(
            session,
            () => session.GciTsNbPerform(receiver, OOP_ILLEGAL, 'new', [], 0, 0),
            async () => {
              const { err } = session.GciTsNbResult();
              await clearInBackground(session, err.context);
              throw new Error(err.message);
            },
            { suppressNotification: true },
          ),
        ).rejects.toThrow('does not understand');

        expect(exportSet().has(receiver)).toBe(true);
      } finally {
        session.GciTsReleaseObjs([receiver]);
      }
    });

    it('leaves nothing in the session when a notebook cell fails', async () => {
      const before = exportSet();
      const err = failedExecute(`self error: 'oops'`);

      await expect(failCell(session, err)).rejects.toThrow('oops');

      expect(gainedSince(before)).toEqual([]);
    });
  });

  describe('a run that fails without a process', () => {
    it("leaves none of a compile error's objects in the session", () => {
      const before = exportSet();

      failedExecute('1 +');

      expect(gainedSince(before)).toEqual([]);
    });
  });

  describe('an expression the Debugger evaluates in a frame that fails', () => {
    /**
     * Only exceptions and processes: setting up the frame's bindings leaves
     * objects of its own behind, failed or not, which is not an error's doing.
     */
    function exceptionsAndProcesses(oops: bigint[]): string[] {
      return oops
        .map((oop) =>
          executeFetchString(
            session,
            `| o | o := Object _objectForOop: ${oop}.
             ((o isKindOf: AbstractException) or: [o isKindOf: GsProcess])
               ifTrue: [o class name] ifFalse: ['']`,
          ),
        )
        .filter((name) => name !== '');
    }

    async function leftBehindInADebuggedProcess(
      evaluate: (gsProcess: bigint) => Promise<unknown>,
    ): Promise<string[]> {
      const debugged = toBigInt(failedExecute(`self error: 'halted'`).context);
      try {
        const before = exportSet();
        await evaluate(debugged);
        await sessionFree();
        return exceptionsAndProcesses(gainedSince(before));
      } finally {
        await clearStack(session, debugged);
      }
    }

    it("leaves none of the error's objects in the session when it blocks", async () => {
      const leftBehind = await leftBehindInADebuggedProcess(async (gsProcess) => {
        expect(() => evaluateInFrame(session, gsProcess, '1/0', 1)).toThrow('ZeroDivide');
      });

      expect(leftBehind).toEqual([]);
    });

    it("leaves none of the error's objects in the session when it runs without blocking", async () => {
      const leftBehind = await leftBehindInADebuggedProcess((gsProcess) =>
        expect(evaluateInFrameNb(session, gsProcess, '1/0', 1)).rejects.toThrow('ZeroDivide'),
      );

      expect(leftBehind).toEqual([]);
    });
  });

  describe('an Explorer query that fails', () => {
    it('leaves nothing in the session when it runs without blocking', async () => {
      const before = exportSet();

      await expect(executeFetchStringAsync(session, `self error: 'oops'`)).rejects.toThrow('oops');
      await sessionFree();

      expect(gainedSince(before)).toEqual([]);
    });

    it('leaves nothing in the session when it fetches a large result', async () => {
      const before = exportSet();

      expect(() =>
        executeFetchStringWithLimit(session, 'test', `self error: 'oops'`, 1000),
      ).toThrow('oops');
      await sessionFree();

      expect(gainedSince(before)).toEqual([]);
    });
  });
});
