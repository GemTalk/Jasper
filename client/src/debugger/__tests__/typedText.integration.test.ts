import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Real GCI, but stub the `vscode` module the query layer pulls in via gciLog.
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import type { ActiveSession } from '../../sessionManager';
import {
  OOP_NIL,
  OOP_ILLEGAL,
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GS_ERR_HALT,
} from '../../gciConstants';
import {
  clearStack,
  evaluateInFrameNb,
  evaluateInFrameToOop,
  evaluateWithReceiverToOop,
  getFrameInfo,
  getObjectPrintString,
  setFrameTemp,
} from '../debugQueries';
import { testActiveSession } from '../../__tests__/testActiveSession';

// Each expression with the print string it must answer. The comparison would
// raise error 2718 if the text reached the compiler as Unicode, and the
// gemVersionAt: one does so for ASCII text too.
const EXPRESSIONS: [string, string][] = [
  ["'café' size", '4'],
  ["'Zürich' size", '6'],
  ["'日本語' size", '3'],
  ["'😀' size", '1'],
  ["'l''été' size", '5'],
  ['"café" 3 + 4', '7'],
  ["| a |\na := 'Zürich – 😀'.\na size", '10'],
  ["| a |\r\na := 'é'.\r\na size", '1'],
  ["'ü' = (String with: (Character codePoint: 252))", 'true'],
  ["'Ω' = (String with: (Character codePoint: 937))", 'true'],
  ["'😀' = (String with: (Character codePoint: 128512))", 'true'],
  ["'Zürich' class == String", 'true'],
  ["'日本' class == DoubleByteString", 'true'],
  ["'😀' class == QuadByteString", 'true'],
  ["'Zürich'", "'Zürich'"],
  ["'日本語'", "'日本語'"],
  ["'a😀b'", "'a😀b'"],
  ["(System gemVersionAt: 'gsRelease') size > 0", 'true'],
];

const LONG_TEXT = `'${'é'.repeat(5000)}' size`;

describe('text typed into the debugger or the Inspector keeps its characters (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);

  let gsProcess: bigint;

  // Halts inside a compiled method with a temporary `t`. The class is
  // session-local; the harness's per-test abort discards it.
  beforeEach(() => {
    const exec = (code: string, flags: number) =>
      gci.GciTsExecute(
        handle,
        code,
        gci.resolveSymbol(handle, 'String'),
        OOP_ILLEGAL,
        OOP_NIL,
        flags,
        0,
      );
    const compiled = exec(
      `| cls |
cls := Object subclass: 'ZzTypedTextProbe' instVarNames: #() classVars: #() classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #().
cls compileMethod: 'probe | t | t := 1. self halt. ^ t' dictionaries: System myUserProfile symbolList category: #probe.
'compiled'`,
      0,
    );
    expect(compiled.err.number).toBe(0);

    const { err } = exec('ZzTypedTextProbe new probe', GCI_PERFORM_FLAG_ENABLE_DEBUG);
    expect(err.number).toBe(GS_ERR_HALT);
    gsProcess = err.context;
  });

  afterEach(async () => {
    await clearStack(session(), gsProcess);
  });

  /** The level of the probe method's frame; how many frames the halt adds above it varies by release. */
  function levelWithT(): number {
    for (let level = 1; level <= 30; level++) {
      if (getFrameInfo(session(), gsProcess, level).argAndTempNames.includes('t')) return level;
    }
    throw new Error('no frame has the temporary t');
  }

  /** Smalltalk answering the code points of `expression`'s value, as `'90 252 '`. */
  const codePointsOf = (expression: string) =>
    `| ws | ws := WriteStream on: String new. (${expression}) do: [:c | ws print: c codePoint; space]. ws contents`;

  const expectedCodePoints = (text: string) =>
    `'${[...text].map((c) => `${c.codePointAt(0)} `).join('')}'`;

  const inFrame = (expression: string, level = 1) =>
    getObjectPrintString(session(), evaluateInFrameToOop(session(), gsProcess, expression, level));

  const inInspector = (expression: string, receiverOop: bigint = OOP_NIL) =>
    getObjectPrintString(session(), evaluateWithReceiverToOop(session(), receiverOop, expression));

  it.each(EXPRESSIONS)('evaluates %j in a debugger frame', (expression, expected) => {
    expect(inFrame(expression)).toBe(expected);
  });

  it.each(EXPRESSIONS)(
    "evaluates %j from the debugger's eval bar",
    async (expression, expected) => {
      await expect(evaluateInFrameNb(session(), gsProcess, expression, 1)).resolves.toBe(expected);
    },
  );

  it.each(EXPRESSIONS)("evaluates %j in the Inspector's Evaluate tab", (expression, expected) => {
    expect(inInspector(expression)).toBe(expected);
  });

  it('evaluates a 5000-character accented expression on every path', async () => {
    expect(inFrame(LONG_TEXT)).toBe('5000');
    await expect(evaluateInFrameNb(session(), gsProcess, LONG_TEXT, 1)).resolves.toBe('5000');
    expect(inInspector(LONG_TEXT)).toBe('5000');
  });

  it("stores an accented value set into a frame's temporary as typed", () => {
    const level = levelWithT();
    const offset = getFrameInfo(session(), gsProcess, level).argAndTempNames.indexOf('t') + 1;

    const valueOop = evaluateInFrameToOop(session(), gsProcess, "'Zürich'", level);
    setFrameTemp(session(), gsProcess, level, offset, valueOop);

    expect(inFrame(codePointsOf('t'), level)).toBe(expectedCodePoints('Zürich'));
    expect(inFrame('t class == String', level)).toBe('true');
    expect(inFrame('t', level)).toBe("'Zürich'");
  });

  it('keeps the accent when a temporary that already holds one is edited elsewhere', () => {
    const level = levelWithT();
    const offset = getFrameInfo(session(), gsProcess, level).argAndTempNames.indexOf('t') + 1;
    const cafe = evaluateInFrameToOop(
      session(),
      gsProcess,
      '(String withAll: (#(99 97 102 233) collect: [:c | Character codePoint: c]))',
      level,
    );
    setFrameTemp(session(), gsProcess, level, offset, cafe);

    // The editor opens holding the value's print string; the user adds a word.
    const shown = getObjectPrintString(session(), cafe);
    expect(shown).toBe("'café'");
    const edited = `${shown.slice(0, -1)} noir'`;
    setFrameTemp(
      session(),
      gsProcess,
      level,
      offset,
      evaluateInFrameToOop(session(), gsProcess, edited, level),
    );

    expect(inFrame(codePointsOf('t'), level)).toBe(expectedCodePoints('café noir'));
  });

  it("still sees the frame's temporaries when the expression is accented", async () => {
    const level = levelWithT();

    expect(inFrame("t + 'é' size", level)).toBe('2');
    await expect(evaluateInFrameNb(session(), gsProcess, "t + 'é' size", level)).resolves.toBe('2');
  });

  it('still binds the receiver as self when the expression is accented', () => {
    const receiverOop = gci.execute(handle, '#(10 20 30)');

    expect(inInspector("self size + 'é' size", receiverOop)).toBe('4');
  });

  it.each([
    ['a compile error', "'café' +", /CompileError.*error 1001/],
    ['an error it raises', "'café' foo", /error 2010.*#'foo'/],
  ])(
    "reports %s in an accented expression with GemStone's own message",
    async (_, text, message) => {
      expect(() => inFrame(text)).toThrow(message);
      await expect(evaluateInFrameNb(session(), gsProcess, text, 1)).rejects.toThrow(message);
      expect(() => inInspector(text)).toThrow(message);
    },
  );
});
