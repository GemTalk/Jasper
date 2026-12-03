import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: {
    createOutputChannel: () => ({ appendLine: () => {} }),
  },
}));

vi.mock('../browserQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../browserQueries')>()),
  executeFetchStringAsync: vi.fn(),
}));

import { ActiveSession } from '../sessionManager';
import { executeFetchStringAsync } from '../browserQueries';
import { NbCancelledError } from '../nbRunner';
import {
  fetchPrintString,
  fetchFullPrintString,
  fullPrintStringCode,
  parseFullPrintString,
  FULL_PRINT_STRING_MAX_CHARS,
} from '../debugger/debugQueries';
import { sessionOn } from './fakeActiveSession';

const noErr = {
  number: 0,
  message: '',
  context: 0n,
  category: 0,
  fatal: false,
  argCount: 0,
  exceptionObj: 0n,
  args: [],
};

/** A session whose capped print answers `raw`: `T` or `F` (cut or not), then the text. */
function createPrintStringSession(raw: string, errNumber = 0): ActiveSession {
  return sessionOn({
    utf8ClassOop: vi.fn(() => 42n),
    GciTsExecuteFetchBytes: vi.fn(() => ({
      bytesReturned: raw.length,
      data: raw,
      err: { ...noErr, number: errNumber, message: errNumber === 0 ? '' : 'GCI error' },
    })),
  });
}

describe('fetchPrintString', () => {
  it('answers a print that fits whole, not marked as cut', () => {
    const session = createPrintStringSession('Fhello');

    expect(fetchPrintString(session, 1000n, 10)).toEqual({ value: 'hello', truncated: false });
  });

  it('marks a print that filled its stream as cut, and drops what ran past the cap', () => {
    const session = createPrintStringSession('THello World...');

    expect(fetchPrintString(session, 1000n, 5)).toEqual({ value: 'Hello', truncated: true });
  });

  it.each([
    ['ends in an ellipsis', 'foo bar...'],
    ['ends in an ellipsis and a closing parenthesis', 'AnOrderedCollection (1 2 3...)'],
    [
      'has ellipses inside and one at the end',
      'AnOrderedCollection (1 2 3 ... 4 5 6 ... 7 8 9 ...)',
    ],
  ])('marks as cut a print GemStone stopped on its own, which %s', (_, text) => {
    const session = createPrintStringSession(`F${text}`);

    expect(fetchPrintString(session, 1000n, 100)).toEqual({ value: text, truncated: true });
  });

  it('does not mark a print as cut for ellipses inside it', () => {
    const session = createPrintStringSession('FAnOrderedCollection (1 ... 5 ... 9) size = 3');

    expect(fetchPrintString(session, 1000n, 100).truncated).toBe(false);
  });

  it('prints into a stream one character past the cap, in one call, as UTF-8', () => {
    const fetchBytes = vi.fn((..._args: unknown[]) => ({
      bytesReturned: 6,
      data: 'Fhello',
      err: noErr,
    }));
    const session = sessionOn({
      utf8ClassOop: vi.fn(() => 42n),
      GciTsExecuteFetchBytes: fetchBytes,
    });

    fetchPrintString(session, 1000n, 10);

    expect(fetchBytes).toHaveBeenCalledTimes(1);
    const [, code, , , , , maxResultSize] = fetchBytes.mock.calls[0];
    expect(code).toContain('PrintStream printingOn: String new maxSize: 11');
    expect(code).toContain('_objectForOop: 1000');
    expect(code).toMatch(/\] value encodeAsUTF8$/);
    expect(maxResultSize).toBeGreaterThanOrEqual(11 * 4);
  });

  it('answers the error, not marked as cut, when the print fails', () => {
    const session = createPrintStringSession('', 2010);

    const result = fetchPrintString(session, 1000n, 10);

    expect(result.value).toMatch(/^<error: /);
    expect(result.truncated).toBe(false);
  });

  it('answers the error, not marked as cut, when the library throws', () => {
    const session = sessionOn({
      utf8ClassOop: vi.fn(() => 42n),
      GciTsExecuteFetchBytes: vi.fn(() => {
        throw new Error('connection lost');
      }),
    });

    expect(fetchPrintString(session, 1000n, 10)).toEqual({
      value: '<error: connection lost>',
      truncated: false,
    });
  });
});

describe('fullPrintStringCode', () => {
  it('prints the object at the oop into a PrintStream one character past the cap', () => {
    expect.assertions(2);
    const code = fullPrintStringCode(99999n, 1000);
    expect(code).toContain('(Object _objectForOop: 99999) printOn: ws');
    // One past the cap: a PrintStream is full once it holds maxSize characters,
    // so a print of exactly the cap must not read as cut short.
    expect(code).toContain('PrintStream printingOn: String new maxSize: 1001');
  });

  it('never prints into an unlimited WriteStream', () => {
    expect.assertions(1);
    expect(fullPrintStringCode(1n, 10)).not.toContain('WriteStream');
  });

  it('answers the cut-short flag ahead of the text', () => {
    expect.assertions(1);
    expect(fullPrintStringCode(1n, 10)).toContain(
      "(ws isFull ifTrue: ['T'] ifFalse: ['F']) , ws _collection",
    );
  });
});

describe('parseFullPrintString', () => {
  it('reads a leading T as cut short at the cap', () => {
    expect.assertions(1);
    expect(parseFullPrintString("T'aaaa...", 4)).toEqual({ text: "'aaaa...", cutShortAt: 4 });
  });

  it('reads a leading F as whole', () => {
    expect.assertions(1);
    expect(parseFullPrintString('Fan Account', 10)).toEqual({ text: 'an Account', cutShortAt: 0 });
  });

  it('keeps a text that itself starts with T or F', () => {
    expect.assertions(1);
    expect(parseFullPrintString('FTrue story', 10)).toEqual({ text: 'True story', cutShortAt: 0 });
  });

  it('reads an empty print as whole', () => {
    expect.assertions(1);
    expect(parseFullPrintString('F', 10)).toEqual({ text: '', cutShortAt: 0 });
  });
});

describe('fetchFullPrintString', () => {
  const session = {} as ActiveSession;
  const fetchMock = vi.mocked(executeFetchStringAsync);

  it('runs the capped print without blocking and answers the text', async () => {
    expect.assertions(3);
    fetchMock.mockResolvedValue('Fthis is the full print string');
    const result = await fetchFullPrintString(session, 1000n);
    expect(result).toEqual({ text: 'this is the full print string', cutShortAt: 0 });
    expect(fetchMock.mock.lastCall?.[0]).toBe(session);
    expect(fetchMock.mock.lastCall?.[1]).toBe(
      fullPrintStringCode(1000n, FULL_PRINT_STRING_MAX_CHARS),
    );
  });

  it('reports a print the default cap cut short, and where', async () => {
    expect.assertions(1);
    fetchMock.mockResolvedValue('T#( 1, 2, 3...');
    expect(await fetchFullPrintString(session, 1000n)).toEqual({
      text: '#( 1, 2, 3...',
      cutShortAt: FULL_PRINT_STRING_MAX_CHARS,
    });
  });

  it('reports the cap it was given, not the default, as where a print was cut', async () => {
    expect.assertions(1);
    fetchMock.mockResolvedValue('T#( 1, 2...');
    expect(await fetchFullPrintString(session, 1000n, 50)).toEqual({
      text: '#( 1, 2...',
      cutShortAt: 50,
    });
  });

  it('passes a smaller cap through to the Smalltalk', async () => {
    expect.assertions(1);
    fetchMock.mockResolvedValue('F1');
    await fetchFullPrintString(session, 7n, 50);
    expect(fetchMock.mock.lastCall?.[1]).toBe(fullPrintStringCode(7n, 50));
  });

  it('answers a failed print as an error instead of rejecting', async () => {
    expect.assertions(1);
    fetchMock.mockImplementation(() =>
      Promise.reject(new Error('a MessageNotUnderstood occurred')),
    );
    expect(await fetchFullPrintString(session, 1000n)).toEqual({
      error: 'a MessageNotUnderstood occurred',
    });
  });

  it('answers a Cancel as an error instead of rejecting', async () => {
    expect.assertions(1);
    fetchMock.mockImplementation(() => Promise.reject(new NbCancelledError()));
    expect(await fetchFullPrintString(session, 1000n)).toEqual({
      error: 'GemStone operation cancelled',
    });
  });

  it('answers a non-Error rejection as an error', async () => {
    expect.assertions(1);
    fetchMock.mockImplementation(() => Promise.reject('session busy'));
    expect(await fetchFullPrintString(session, 1000n)).toEqual({ error: 'session busy' });
  });
});
