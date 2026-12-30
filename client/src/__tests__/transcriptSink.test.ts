import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', () => ({
  logInfo: vi.fn(),
  logError: vi.fn(),
}));

import {
  TRANSCRIPT_SINK_INSTALL_CODE,
  CLIENT_FORWARDER_SEND_ERR,
  TRANSCRIPT_CLIENT_OBJECT,
  installTranscriptSink,
  startClientForwarderMode,
  endClientForwarderMode,
  drainTranscript,
  isForwarderSendError,
  decodeTranscriptForwarderSend,
  settleNbResult,
  RELEASE_EVERY_WRITES,
} from '../transcriptSink';
import type { ActiveSession } from '../sessionManager';
import type { GciError } from '../gciLibrary';
import { GciLibraryError } from '../gciLibraryError';
import { fakeActiveSession } from './fakeActiveSession';
import { keepProcessesWhere } from '../nbRunner';

const OOP_ILLEGAL = 0x01n;

// A GciError for a forwarder send carrying `selector` applied to `text`.
// Oop values are arbitrary handles the mock gci resolves.
function forwarderError(overrides: Partial<GciError> = {}): GciError {
  return {
    number: CLIENT_FORWARDER_SEND_ERR,
    context: 0x999n,
    argCount: 4,
    args: [0x10n, 0x11n, 0x12n, 0x13n], // receiver, clientObject, selector, argArray
    category: 0n,
    exceptionObj: 0n,
    fatal: 0,
    message: 'clientForwarderSend',
    reason: '',
    ...overrides,
  };
}

function makeGci(overrides: Record<string, unknown> = {}) {
  return {
    // args[1] (0x11n) → clientObject 2; args[2] (0x12n) → #nextPutAll:;
    // args[3] (0x13n) → the argument Array whose first element is the text.
    GciTsOopToI64: vi.fn(() => ({
      success: true,
      value: BigInt(TRANSCRIPT_CLIENT_OBJECT),
      err: { number: 0 },
    })),
    GciTsFetchUtf8: vi.fn((_h: unknown, oop: bigint) =>
      oop === 0x12n
        ? { data: 'nextPutAll:', err: { number: 0 } }
        : { data: 'hello world', err: { number: 0 } },
    ),
    GciTsFetchOops: vi.fn(() => ({ result: 1, oops: [0x77n], err: { number: 0 } })),
    executeAndFetchString: vi.fn(() => ''),
    GciTsNbResult: vi.fn(() => ({ result: 42n, err: { number: 0, context: 0n } })),
    GciTsContinueWithAsync: vi.fn(async () => ({ result: 42n, err: { number: 0, context: 0n } })),
    GciTsClearStackAsync: vi.fn(() => ({ success: true, err: { number: 0 } })),
    GciTsReleaseObjsAsync: vi.fn(async () => ({ success: true, err: { number: 0 } })),
    ...overrides,
  };
}

function makeSession(gci = makeGci()): ActiveSession {
  return fakeActiveSession({
    id: 1,
    gci,
    handle: {},
    login: { label: 'Test' },
    stoneVersion: '3.7.5',
  });
}

describe('transcriptSink', () => {
  describe('install code', () => {
    it('replaces the kernel session stream and registers the sink under its own key', () => {
      expect(TRANSCRIPT_SINK_INSTALL_CODE).toContain(
        'tmps at: #TranscriptStream_SessionStream put: sink',
      );
      expect(TRANSCRIPT_SINK_INSTALL_CODE).toContain('tmps at: #JasperTranscriptSink put: sink');
    });

    it('never commits — the sink lives only in SessionTemps', () => {
      expect(TRANSCRIPT_SINK_INSTALL_CODE).not.toContain('commit');
    });

    it('signals through a ClientForwarder with the Transcript client-object id', () => {
      expect(TRANSCRIPT_SINK_INSTALL_CODE).toContain(
        `ClientForwarder new clientObject: ${TRANSCRIPT_CLIENT_OBJECT}`,
      );
    });

    it('implements the four messages the kernel Transcript delegates to its stream', () => {
      for (const method of ['nextPutAll:', 'nextPut:', 'contents', 'reset']) {
        expect(TRANSCRIPT_SINK_INSTALL_CODE).toContain(`'${method.split(':')[0]}`);
      }
    });

    it('is idempotent within a session', () => {
      expect(TRANSCRIPT_SINK_INSTALL_CODE).toContain(
        '(tmps at: #JasperTranscriptSink otherwise: nil) ifNotNil:',
      );
    });
  });

  describe('installTranscriptSink', () => {
    it('reports success when the install doit runs cleanly', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => 'installed'),
      });

      expect(installTranscriptSink(makeSession(gci))).toBe(true);
    });

    it('is non-fatal when the server rejects the install', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => {
          throw GciLibraryError.withMessage('nope');
        }),
      });

      expect(installTranscriptSink(makeSession(gci))).toBe(false);
    });

    it('is non-fatal when the GCI call throws', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => {
          throw new Error('socket closed');
        }),
      });

      expect(installTranscriptSink(makeSession(gci))).toBe(false);
    });
  });

  describe('startClientForwarderMode / endClientForwarderMode / drainTranscript', () => {
    const sentCode = (gci: ReturnType<typeof makeGci>, call = 0): string =>
      (gci.executeAndFetchString as ReturnType<typeof vi.fn>).mock.calls[call][1] as string;

    it('returns the text drained when the mode starts', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => 'buffered output'),
      });

      expect(startClientForwarderMode(makeSession(gci), '3 + 4')).toBe('buffered output');
    });

    it('hands the sink the exact source, quotes doubled, so it can recognise the process', () => {
      const gci = makeGci();

      startClientForwarderMode(makeSession(gci), "Transcript show: 'it''s'. 42");

      expect(sentCode(gci)).toContain(
        "jasperStartClientForwarderModeFor: 'Transcript show: ''it''''s''. 42'",
      );
    });

    it('sends non-ASCII source as UTF-8 hex, keeping the doit ASCII for the 3.6.x compiler', () => {
      const gci = makeGci();

      startClientForwarderMode(makeSession(gci), "'caf\u00e9'");

      expect(sentCode(gci)).toContain(
        "jasperStartClientForwarderModeFor: ((ByteArray fromHexString: '27636166c3a927') decodeFromUTF8)",
      );
      expect(sentCode(gci)).toMatch(/^\p{ASCII}*$/u);
    });

    it('drops the Transcript mutex when the mode starts, not when it ends', () => {
      const gci = makeGci();
      const session = makeSession(gci);

      startClientForwarderMode(session, 'nil');
      endClientForwarderMode(session);

      expect(sentCode(gci, 0)).toContain('removeKey: #TranscriptStream_SessionMutex');
      expect(sentCode(gci, 1)).toContain('jasperEndClientForwarderMode');
      expect(sentCode(gci, 1)).not.toContain('TranscriptStream_SessionMutex');
    });

    it('lets the call run without streaming when the start fails for an ordinary reason', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => {
          throw GciLibraryError.fromGciError({ number: 2010, message: 'doesNotUnderstand' });
        }),
      });

      expect(startClientForwarderMode(makeSession(gci), 'nil')).toBe('');
    });

    it.each([
      [3007, 'an abort'],
      [3008, 'a lost object table'],
    ])(
      'passes on the gem having serviced %i (%s), so the call reports the discarded changes',
      (number) => {
        const gci = makeGci({
          executeAndFetchString: vi.fn(() => {
            throw GciLibraryError.fromGciError({ number, message: 'TransactionBacklog' });
          }),
        });

        const start = () => startClientForwarderMode(makeSession(gci), 'nil');

        expect(start).toThrow(/Your view of the repository was refreshed/);
      },
    );

    it('returns empty (not an exception) when the end is refused', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => {
          throw new Error('session has a GciTsNb operation in progress');
        }),
      });

      expect(endClientForwarderMode(makeSession(gci))).toBe('');
    });

    it('drains via the sink and returns empty when nothing is buffered', () => {
      const gci = makeGci();

      expect(drainTranscript(makeSession(gci))).toBe('');
      const code = (gci.executeAndFetchString as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as string;
      expect(code).toContain('jasperDrain');
    });

    it('returns empty (not an exception) when the sink call fails', () => {
      const gci = makeGci({
        executeAndFetchString: vi.fn(() => {
          throw GciLibraryError.withMessage('busy');
        }),
      });

      expect(drainTranscript(makeSession(gci))).toBe('');
    });
  });

  describe('decodeTranscriptForwarderSend', () => {
    it('decodes the written text from a transcript forwarder send', () => {
      const session = makeSession();

      const text = decodeTranscriptForwarderSend(session, forwarderError());

      expect(text).toBe('hello world');
    });

    it('rejects a forwarder send for a different client object', () => {
      const gci = makeGci({
        GciTsOopToI64: vi.fn(() => ({ success: true, value: 1n, err: { number: 0 } })),
      });

      expect(decodeTranscriptForwarderSend(makeSession(gci), forwarderError())).toBeNull();
    });

    it('rejects a forwarder send with a different selector', () => {
      const gci = makeGci({
        GciTsFetchUtf8: vi.fn(() => ({ data: 'show:', err: { number: 0 } })),
      });

      expect(decodeTranscriptForwarderSend(makeSession(gci), forwarderError())).toBeNull();
    });

    it('rejects a non-forwarder error', () => {
      const session = makeSession();

      const err = forwarderError({ number: 2010 });

      expect(decodeTranscriptForwarderSend(session, err)).toBeNull();
    });
  });

  describe('isForwarderSendError', () => {
    it('matches only error 2336', () => {
      expect(isForwarderSendError(forwarderError())).toBe(true);
      expect(isForwarderSendError(forwarderError({ number: 2010 }))).toBe(false);
    });
  });

  describe('settleNbResult', () => {
    it('passes a clean result straight through', async () => {
      const session = makeSession();
      const onTranscript = vi.fn();

      const { result, err } = await settleNbResult(session, onTranscript);

      expect(result).toBe(42n);
      expect(err.number).toBe(0);
      expect(onTranscript).not.toHaveBeenCalled();
    });

    it('displays each transcript send and resumes until the real result arrives', async () => {
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
        GciTsContinueWithAsync: vi
          .fn()
          .mockResolvedValueOnce({ result: OOP_ILLEGAL, err: forwarderError() })
          .mockResolvedValueOnce({ result: 42n, err: { number: 0, context: 0n } }),
      });
      const session = makeSession(gci);
      const onTranscript = vi.fn();

      const { result, err } = await settleNbResult(session, onTranscript);

      expect(result).toBe(42n);
      expect(err.number).toBe(0);
      expect(onTranscript).toHaveBeenCalledTimes(2);
      expect(onTranscript).toHaveBeenCalledWith('hello world');
      expect(gci.GciTsContinueWithAsync).toHaveBeenCalledTimes(2);
      // Resumes the suspended GsProcess from the error's context.
      expect((gci.GciTsContinueWithAsync as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(
        0x999n,
      );
    });

    it('resumes each write with the flags the run started with', async () => {
      // With 0, the debug flag is dropped for the rest of the run and every
      // breakpoint after the first Transcript write is disarmed.
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
      });

      await settleNbResult(makeSession(gci), vi.fn(), undefined, 0x21);

      expect((gci.GciTsContinueWithAsync as ReturnType<typeof vi.fn>).mock.calls[0][4]).toBe(0x21);
    });

    it('resumes with flags 0 when none are given', async () => {
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
      });

      await settleNbResult(makeSession(gci), vi.fn());

      expect((gci.GciTsContinueWithAsync as ReturnType<typeof vi.fn>).mock.calls[0][4]).toBe(0);
    });

    it('still resumes a foreign forwarder send without displaying it', async () => {
      const gci = makeGci({
        // clientObject decodes to something other than the Transcript id.
        GciTsOopToI64: vi.fn(() => ({ success: true, value: 7n, err: { number: 0 } })),
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
        GciTsContinueWithAsync: vi.fn(async () => ({
          result: 42n,
          err: { number: 0, context: 0n },
        })),
      });
      const onTranscript = vi.fn();

      const { result } = await settleNbResult(makeSession(gci), onTranscript);

      expect(result).toBe(42n);
      expect(onTranscript).not.toHaveBeenCalled();
      expect(gci.GciTsContinueWithAsync).toHaveBeenCalledTimes(1);
    });

    it('returns other errors untouched for the caller to handle', async () => {
      const haltErr = { number: 2010, context: 0x555n, message: 'halt', args: [], argCount: 0 };
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: haltErr })),
      });
      const onTranscript = vi.fn();

      const { err } = await settleNbResult(makeSession(gci), onTranscript);

      expect(err.number).toBe(2010);
      expect(err.context).toBe(0x555n);
      expect(gci.GciTsContinueWithAsync).not.toHaveBeenCalled();
    });

    it('hands back, without resuming, a write from a process an open Debugger owns', async () => {
      keepProcessesWhere((_id, process) => process === 0x4242n);
      try {
        const debuggersWrite = forwarderError({ context: 0x4242n });
        const gci = makeGci({
          GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: debuggersWrite })),
        });
        const onTranscript = vi.fn();

        const { err } = await settleNbResult(makeSession(gci), onTranscript);

        expect(err).toBe(debuggersWrite);
        expect(onTranscript).not.toHaveBeenCalled();
        expect(gci.GciTsContinueWithAsync).not.toHaveBeenCalled();
        expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
        expect(gci.GciTsReleaseObjsAsync).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.arrayContaining([0x4242n]),
        );
      } finally {
        keepProcessesWhere(() => false);
      }
    });

    describe('once the runner has given up on the run', () => {
      // The caller has already been handed NbCancelledError, so whatever the
      // break stopped is this loop's to clean up. A process stopped inside a
      // Transcript write holds the session's Transcript semaphore, and every
      // later write fails until it is cleared (measured on 3.6.2 and 3.7.5).
      it('clears the process the break stopped', async () => {
        const cancelled = new AbortController();
        const brokenErr = { number: 6003, context: 0x4242n, message: 'soft break', args: [] };
        const gci = makeGci({
          GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
          GciTsContinueWithAsync: vi.fn(async () => {
            cancelled.abort();
            return { result: OOP_ILLEGAL, err: brokenErr };
          }),
        });

        await settleNbResult(makeSession(gci), vi.fn(), cancelled.signal);

        expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
      });

      it('keeps, and leaves exported, a stopped process an open Debugger owns', async () => {
        keepProcessesWhere((_id, process) => process === 0x4242n);
        try {
          const cancelled = new AbortController();
          const brokenErr = { number: 6003, context: 0x4242n, message: 'soft break', args: [] };
          const gci = makeGci({
            GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
            GciTsContinueWithAsync: vi.fn(async () => {
              cancelled.abort();
              return { result: OOP_ILLEGAL, err: brokenErr };
            }),
          });

          await settleNbResult(makeSession(gci), vi.fn(), cancelled.signal);

          expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
          expect(gci.GciTsReleaseObjsAsync).not.toHaveBeenCalledWith(
            expect.anything(),
            expect.arrayContaining([0x4242n]),
          );
        } finally {
          keepProcessesWhere(() => false);
        }
      });

      it('clears a suspended writer instead of resuming it', async () => {
        const cancelled = new AbortController();
        const gci = makeGci({
          GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
          GciTsContinueWithAsync: vi
            .fn()
            .mockImplementationOnce(async () => {
              cancelled.abort();
              return { result: OOP_ILLEGAL, err: forwarderError({ context: 0x888n }) };
            })
            // Only reached if the loop wrongly resumes; ends it rather than
            // looping forever on a scripted forwarder send.
            .mockResolvedValue({ result: 42n, err: { number: 0, context: 0n } }),
        });

        await settleNbResult(makeSession(gci), vi.fn(), cancelled.signal);

        expect(gci.GciTsContinueWithAsync).toHaveBeenCalledTimes(1);
        expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x888n);
      });

      it('leaves a finished run alone', async () => {
        const cancelled = new AbortController();
        const gci = makeGci({
          GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: forwarderError() })),
          GciTsContinueWithAsync: vi.fn(async () => {
            cancelled.abort();
            return { result: 42n, err: { number: 0, context: 0n } };
          }),
        });

        await settleNbResult(makeSession(gci), vi.fn(), cancelled.signal);

        expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      });
    });
  });
  describe('what the writes leave in the session', () => {
    // Each write's send carries its own exception and argument Array; the
    // forwarder (args[0]) and #nextPutAll: (args[2]) are shared, and args[1]
    // is a SmallInteger that is never exported.
    const send = (n: number, context = 0x999n) =>
      forwarderError({
        context,
        exceptionObj: BigInt(0x1000 + n),
        args: [0x10n, 0x11n, 0x12n, BigInt(0x2000 + n)],
      });
    const done = { result: 42n, err: { number: 0, context: 0n } };

    /** A session whose run makes `count` writes, then answers `last`. */
    function writes(count: number, last: unknown = done) {
      const continued = vi.fn();
      for (let n = 2; n <= count; n++) {
        continued.mockResolvedValueOnce({ result: OOP_ILLEGAL, err: send(n) });
      }
      continued.mockResolvedValueOnce(last);
      return makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: send(1) })),
        GciTsContinueWithAsync: continued,
      });
    }
    const releaseCalls = (gci: ReturnType<typeof makeGci>) =>
      (gci.GciTsReleaseObjsAsync as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[1] as bigint[],
      );
    const released = (gci: ReturnType<typeof makeGci>) => new Set(releaseCalls(gci).flat());
    const ofWrite = (n: number) => [BigInt(0x1000 + n), BigInt(0x2000 + n)];

    it('frees nothing for a run that never writes', async () => {
      const gci = makeGci();

      await settleNbResult(makeSession(gci), vi.fn());

      expect(gci.GciTsReleaseObjsAsync).not.toHaveBeenCalled();
    });

    it('frees every write and its process once, in one call, when the run ends', async () => {
      const gci = writes(3);

      await settleNbResult(makeSession(gci), vi.fn());

      expect(releaseCalls(gci)).toHaveLength(1);
      expect(released(gci)).toEqual(
        new Set([0x10n, 0x12n, ...ofWrite(1), ...ofWrite(2), ...ofWrite(3), 0x999n]),
      );
    });

    it('frees each full batch of writes before resuming the run, and the rest at its end', async () => {
      const gci = writes(RELEASE_EVERY_WRITES + 1);

      await settleNbResult(makeSession(gci), vi.fn());

      const [batch, rest] = releaseCalls(gci);
      expect(releaseCalls(gci)).toHaveLength(2);
      expect(batch).toContain(BigInt(0x1000 + RELEASE_EVERY_WRITES));
      expect(batch).not.toContain(0x999n);
      expect(rest).toEqual(expect.arrayContaining([...ofWrite(RELEASE_EVERY_WRITES + 1), 0x999n]));
      // The batch went before the resume that followed the write that filled it.
      const freedAt = (gci.GciTsReleaseObjsAsync as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      const resumedAt = (gci.GciTsContinueWithAsync as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[RELEASE_EVERY_WRITES - 1];
      expect(freedAt).toBeLessThan(resumedAt);
    });

    it('keeps the process a failed run stops in, for the debugger, and frees its writes', async () => {
      const failed = { result: OOP_ILLEGAL, err: { number: 2010, context: 0x999n, args: [] } };
      const gci = writes(2, failed);

      await settleNbResult(makeSession(gci), vi.fn());

      expect(released(gci).has(0x999n)).toBe(false);
      expect(released(gci)).toEqual(new Set([0x10n, 0x12n, ...ofWrite(1), ...ofWrite(2)]));
    });

    it('frees the writes and the writer when a resume fails, after clearing it', async () => {
      const gci = writes(2);
      (gci.GciTsContinueWithAsync as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockResolvedValueOnce({ result: OOP_ILLEGAL, err: send(2) })
        .mockRejectedValueOnce(new Error('connection lost'));

      await expect(settleNbResult(makeSession(gci), vi.fn())).rejects.toThrow('connection lost');

      expect(released(gci)).toEqual(new Set([0x10n, 0x12n, ...ofWrite(1), ...ofWrite(2), 0x999n]));
      const clearedAt = (gci.GciTsClearStackAsync as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      const freedAt = (gci.GciTsReleaseObjsAsync as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      expect(clearedAt).toBeLessThan(freedAt);
    });

    it('frees the writes and the writer when showing a write fails', async () => {
      const gci = writes(1);
      const onTranscript = vi.fn(() => {
        throw new Error('channel closed');
      });

      await expect(settleNbResult(makeSession(gci), onTranscript)).rejects.toThrow(
        'channel closed',
      );

      expect(released(gci)).toEqual(new Set([0x10n, 0x12n, ...ofWrite(1), 0x999n]));
    });

    it('frees a run stopped between two writes after clearing it', async () => {
      const cancelled = new AbortController();
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: send(1) })),
        GciTsContinueWithAsync: vi
          .fn()
          .mockResolvedValueOnce({ result: OOP_ILLEGAL, err: send(2) })
          .mockImplementationOnce(async () => {
            cancelled.abort();
            return { result: OOP_ILLEGAL, err: send(3) };
          }),
      });

      await settleNbResult(makeSession(gci), vi.fn(), cancelled.signal);

      expect(released(gci)).toEqual(
        new Set([0x10n, 0x12n, ...ofWrite(1), ...ofWrite(2), ...ofWrite(3), 0x999n]),
      );
      const clearedAt = (gci.GciTsClearStackAsync as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      const freedAt = (gci.GciTsReleaseObjsAsync as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      expect(clearedAt).toBeLessThan(freedAt);
    });

    it('frees a run stopped by a break, with the break, after clearing it', async () => {
      const cancelled = new AbortController();
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({ result: OOP_ILLEGAL, err: send(1) })),
        GciTsContinueWithAsync: vi
          .fn()
          .mockResolvedValueOnce({ result: OOP_ILLEGAL, err: send(2) })
          .mockImplementationOnce(async () => {
            cancelled.abort();
            return {
              result: OOP_ILLEGAL,
              err: { number: 6003, context: 0x999n, exceptionObj: 0x3000n, args: [] },
            };
          }),
      });

      await settleNbResult(makeSession(gci), vi.fn(), cancelled.signal);

      expect(released(gci)).toEqual(
        new Set([0x10n, 0x12n, ...ofWrite(1), ...ofWrite(2), 0x3000n, 0x999n]),
      );
    });

    it('a free that fails never fails the run, which still answers its result', async () => {
      const gci = writes(1);
      (gci.GciTsReleaseObjsAsync as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('session gone'),
      );

      const { result, err } = await settleNbResult(makeSession(gci), vi.fn());

      expect(err.number).toBe(0);
      expect(result).toBe(42n);
    });
  });
});
