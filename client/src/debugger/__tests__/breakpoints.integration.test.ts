import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { GciLibrary } from '../../gciLibrary';
import * as queries from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';

/**
 * Pins the GemStone breakpoint semantics the breakpoint manager is built on,
 * against a live stone. Every one of these is a decision the design depends on
 * and none of them is documented anywhere we control:
 *
 * - `disableBreakAtStepPoint:` is a **no-op** when nothing is set at that step
 *   point, which is why a disabled breakpoint has to be applied as
 *   set-then-disable rather than disable alone.
 * - `setBreakAtStepPoint:` is also the **enable**; there is no separate enable
 *   primitive on the instance side.
 * - An out-of-range step point is **silently ignored**, not an error — so step
 *   points must be validated client-side or a breakpoint vanishes without a word.
 * - Breakpoints are **per-gem** state, outside the repository entirely: they are
 *   invisible to `commit` and, as this test's own `beforeEach` has to allow for,
 *   they survive a transaction **abort** too.
 * - `_allMethodBreakpoints`' tuple stride differs across releases (3 fields on
 *   3.6.2, 4 on 3.7.5), which is why `getAllBreakpoints` reads the kernel's own
 *   `_breakReport:` rather than decoding that primitive itself. These tests are
 *   the guard on that: they run against whichever stone CI provides.
 *
 * Ungated: needs only a running stone. The harness aborts afterward, so the
 * throwaway class never reaches the repository, and the breakpoints go away with
 * the session regardless.
 */
describe('GemStone breakpoint semantics (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;

  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);

  const TEST_CLASS = 'VsCodeBreakpointTest';
  const TEST_SELECTOR = 'vsCodeBreakpointFixture';

  /**
   * A method with several step points on purpose — `^a` at the end plus the
   * assignments and the send — so a test can tell one step point from another.
   */
  const fixture = (): void => {
    const defined = queries.compileClassDefinition(
      session(),
      `Object subclass: '${TEST_CLASS}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
    );
    expect(defined).toBe(TEST_CLASS);

    queries.compileMethod(
      session(),
      TEST_CLASS,
      false,
      'test-vscode-extension',
      `${TEST_SELECTOR}\n  | a |\n  a := 1.\n  a := a + 2.\n  ^ a printString`,
    );
    expect(queries.getAllSelectors(session(), TEST_CLASS)).toContain(TEST_SELECTOR);
  };

  /** Breakpoints on the fixture method only, so a shared stone can't confuse us. */
  const onFixture = async () =>
    (await queries.getAllBreakpointsInTurn(session())).filter(
      (b) => b.className === TEST_CLASS && b.selector === TEST_SELECTOR,
    );

  const setBreak = (stepPoint: number) =>
    queries.setBreakAtStepPoint(session(), TEST_CLASS, false, TEST_SELECTOR, stepPoint);
  const disableBreak = (stepPoint: number) =>
    queries.disableBreakAtStepPoint(session(), TEST_CLASS, false, TEST_SELECTOR, stepPoint);
  const clearBreak = (stepPoint: number) =>
    queries.clearBreakAtStepPoint(session(), TEST_CLASS, false, TEST_SELECTOR, stepPoint);

  beforeEach(() => {
    // Sweep the whole gem, not just this method. Breakpoints are gem state, so
    // they survive the harness's per-test transaction abort — while the fixture
    // class is rolled back and rebuilt as a *new* class object each test. A
    // per-method clear would therefore miss the previous test's breakpoints,
    // which are still reported under the same class name and selector.
    queries.removeAllBreakpoints(session());
    fixture();
  });

  /**
   * The one-round-trip step point query, against a real stone.
   *
   * `getStepPointBundle` replaced three proven queries — `getMethodSource`,
   * `getSourceOffsets` and `getStepPointSelectorRanges` — with a single doit that
   * frames all three answers into one reply. Every other test in the suite mocks
   * it away, so nothing else would notice a syntax error in that doit, a
   * `WriteStream` method missing on an older boundary, or a difference in what
   * `sourceString` / `_sourceOffsets` return between releases. It is the hot path
   * for hover and inlay hints: if it fails, step point numbers stop entirely.
   *
   * So these compare the bundle's three parts against the three queries it
   * replaced, on whichever stone is running.
   */
  describe('the one-round-trip step point bundle', () => {
    const FRAMING_SELECTOR = 'vsCodeBundleFramingFixture';

    /**
     * A method whose source is hostile to the reply's framing: a tab-indented
     * line, blank lines, a comma-separated string that looks like the offsets
     * header, and a tab inside a string literal that looks like a selector row.
     * The format is line-framed and length-counted precisely so source text
     * cannot be mistaken for a header — this is what proves it.
     */
    const framingFixture = (): void => {
      queries.compileMethod(
        session(),
        TEST_CLASS,
        false,
        'test-vscode-extension',
        `${FRAMING_SELECTOR}\n\t"tab-indented comment"\n\n  | a b |\n  a := '1,2,3'.\n  b := '4\t5\t6'.\n\n  ^ a size + b size`,
      );
      expect(queries.getAllSelectors(session(), TEST_CLASS)).toContain(FRAMING_SELECTOR);
    };

    it('answers exactly what the three separate queries answer', () => {
      const bundle = queries.getStepPointBundle(session(), TEST_CLASS, false, TEST_SELECTOR);

      expect(bundle.source).toBe(
        queries.getMethodSource(session(), TEST_CLASS, false, TEST_SELECTOR),
      );
      expect(bundle.offsets).toEqual(
        queries.getSourceOffsets(session(), TEST_CLASS, false, TEST_SELECTOR),
      );
      expect(bundle.selectors).toEqual(
        queries.getStepPointSelectorRanges(session(), TEST_CLASS, false, TEST_SELECTOR),
      );
    });

    it('answers a usable bundle at all, not an empty one', () => {
      // A doit that fails to parse, or a stone that answers something
      // unexpected, would parse into empty parts rather than throw — so equality
      // with the other queries is not enough on its own.
      const bundle = queries.getStepPointBundle(session(), TEST_CLASS, false, TEST_SELECTOR);

      expect(bundle.source).toContain(TEST_SELECTOR);
      expect(bundle.offsets.length).toBeGreaterThan(2);
      expect(Math.min(...bundle.offsets)).toBeGreaterThanOrEqual(1);
      // `printString` starts on an identifier, so it must come back as a
      // selector range; the offsets it reports must land on that text.
      const printString = bundle.selectors.find((r) => r.selectorText === 'printString');
      expect(printString).toBeDefined();
      expect(
        bundle.source.slice(
          printString!.selectorOffset,
          printString!.selectorOffset + printString!.selectorLength,
        ),
      ).toBe('printString');
    });

    it('carries source containing tabs, blank lines and header-shaped text verbatim', () => {
      framingFixture();

      const bundle = queries.getStepPointBundle(session(), TEST_CLASS, false, FRAMING_SELECTOR);
      const source = queries.getMethodSource(session(), TEST_CLASS, false, FRAMING_SELECTOR);

      expect(bundle.source).toBe(source);
      expect(bundle.source).toContain('\t"tab-indented comment"');
      expect(bundle.source).toContain("'1,2,3'");
      expect(bundle.source).toContain('\n\n');
      expect(bundle.offsets).toEqual(
        queries.getSourceOffsets(session(), TEST_CLASS, false, FRAMING_SELECTOR),
      );
      expect(bundle.selectors).toEqual(
        queries.getStepPointSelectorRanges(session(), TEST_CLASS, false, FRAMING_SELECTOR),
      );
    });
  });

  it('the fixture method has step points to break at', () => {
    const offsets = queries.getSourceOffsets(session(), TEST_CLASS, false, TEST_SELECTOR);
    expect(offsets.length).toBeGreaterThan(2);
    // _sourceOffsets is 1-based — the whole model converts on the way in.
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(1);
  });

  it('reports a breakpoint it just set, resolved back to the step point', async () => {
    setBreak(1);
    const found = await onFixture();
    expect(found).toHaveLength(1);
    expect(found[0].stepPoint).toBe(1);
    expect(found[0].disabled).toBe(false);
    expect(found[0].isMeta).toBe(false);
    expect(found[0].dictName).toBe('UserGlobals');
  });

  it('disableBreakAtStepPoint: does nothing when no breakpoint is set there', async () => {
    // The reason a disabled breakpoint must be applied as set-then-disable.
    disableBreak(2);
    expect(await onFixture()).toHaveLength(0);
  });

  it('set-then-disable leaves a breakpoint that is present but disabled', async () => {
    setBreak(2);
    disableBreak(2);
    const found = await onFixture();
    expect(found).toHaveLength(1);
    expect(found[0].stepPoint).toBe(2);
    expect(found[0].disabled).toBe(true);
  });

  it('setBreakAtStepPoint: re-enables a disabled breakpoint', async () => {
    setBreak(2);
    disableBreak(2);
    expect((await onFixture())[0].disabled).toBe(true);

    setBreak(2);
    const found = await onFixture();
    expect(found).toHaveLength(1);
    expect(found[0].disabled).toBe(false);
  });

  it('clearBreakAtStepPoint: removes it outright', async () => {
    setBreak(1);
    clearBreak(1);
    expect(await onFixture()).toHaveLength(0);
  });

  it('clearAllBreaks drops every breakpoint on the method', async () => {
    setBreak(1);
    setBreak(2);
    expect(await onFixture()).toHaveLength(2);

    queries.clearAllBreaks(session(), TEST_CLASS, false, TEST_SELECTOR);
    expect(await onFixture()).toHaveLength(0);
  });

  it('silently ignores an out-of-range step point', async () => {
    // No error is raised, so nothing downstream can notice — which is why step
    // points are resolved against _sourceOffsets before they are ever sent.
    const offsets = queries.getSourceOffsets(session(), TEST_CLASS, false, TEST_SELECTOR);
    setBreak(offsets.length + 500);
    expect(await onFixture()).toHaveLength(0);
  });

  it('reports several breakpoints on one method separately', async () => {
    setBreak(1);
    setBreak(2);
    const found = (await onFixture()).sort((a, b) => a.stepPoint - b.stepPoint);
    expect(found.map((b) => b.stepPoint)).toEqual([1, 2]);
  });

  it('session-wide disable turns off a breakpoint without removing it', async () => {
    setBreak(1);
    queries.disableAllBreakpoints(session());
    const found = await onFixture();
    expect(found).toHaveLength(1);
    expect(found[0].disabled).toBe(true);
  });

  it('session-wide enable turns a disabled breakpoint back on', async () => {
    setBreak(1);
    queries.disableAllBreakpoints(session());
    queries.enableAllBreakpoints(session());
    expect((await onFixture())[0].disabled).toBe(false);
  });

  it('session-wide remove clears the gem', async () => {
    setBreak(1);
    setBreak(2);
    queries.removeAllBreakpoints(session());
    expect(await onFixture()).toHaveLength(0);
    expect(queries.hasBreakpoints(session())).toBe(false);
  });

  it('hasBreakpoints tracks whether the gem holds any', () => {
    queries.removeAllBreakpoints(session());
    expect(queries.hasBreakpoints(session())).toBe(false);

    setBreak(1);
    expect(queries.hasBreakpoints(session())).toBe(true);
  });

  it('reaches a breakpoint by method OOP, the way a doit has to be reached', async () => {
    setBreak(1);
    const oop = (await onFixture())[0].methodOop;
    expect(oop).toMatch(/^\d+$/);

    queries.breakpointByOop(session(), oop, 'disableBreakAtStepPoint:', 1);
    expect((await onFixture())[0].disabled).toBe(true);

    queries.breakpointByOop(session(), oop, 'clearBreakAtStepPoint:', 1);
    expect(await onFixture()).toHaveLength(0);
  });

  it('reports a class-side breakpoint as isMeta with the base class name', async () => {
    queries.compileMethod(
      session(),
      TEST_CLASS,
      true,
      'test-vscode-extension',
      'vsCodeBreakpointClassSide\n  ^ 3 + 4',
    );
    queries.setBreakAtStepPoint(session(), TEST_CLASS, true, 'vsCodeBreakpointClassSide', 1);

    const found = (await queries.getAllBreakpointsInTurn(session())).filter(
      (b) => b.className === TEST_CLASS && b.selector === 'vsCodeBreakpointClassSide',
    );
    expect(found).toHaveLength(1);
    expect(found[0].isMeta).toBe(true);
    // The base name, not 'VsCodeBreakpointTest class' — the manager matches it
    // against a method URI's className, which is always the base.
    expect(found[0].className).toBe(TEST_CLASS);
  });

  it('reads breakpoints after a document read already running on the session, not refused by it', async () => {
    const s = session();
    setBreak(2);
    const documentRead = queries.queuedNbQueryExecutorUsing(s)(
      `(Delay forMilliseconds: 200) wait. 'source'`,
    );

    // Settled together, so a failure can't leave the document read running into the next test.
    const [read, breakpoints] = await Promise.allSettled([
      documentRead,
      queries.getAllBreakpointsInTurn(s),
    ]);

    expect(read).toEqual({ status: 'fulfilled', value: 'source' });
    if (breakpoints.status === 'rejected') throw breakpoints.reason;
    const onMethod = breakpoints.value.filter(
      (b) => b.className === TEST_CLASS && b.selector === TEST_SELECTOR,
    );
    expect(onMethod.map((b) => b.stepPoint)).toEqual([2]);
  });
});
