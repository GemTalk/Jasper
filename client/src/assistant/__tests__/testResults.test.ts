import { describe, it, expect } from 'vitest';
import type { AssistantTestResult } from '../../sunitTestController';
import { debugTestAnswer, testRunAnswer } from '../testResults';

function test(
  selector: string,
  outcome: AssistantTestResult['outcome'],
  message?: string,
): AssistantTestResult {
  return {
    dictName: 'UserGlobals',
    className: 'OrderTest',
    selector,
    category: 'tests',
    outcome,
    message,
    durationMs: outcome === 'notRun' ? undefined : 4,
  };
}

describe('an Assistant test run as an answer', () => {
  it('counts every outcome and gives the message of each failure, but lists no passes', () => {
    const { text } = testRunAnswer('Order tests', {
      tests: [
        test('testAdd', 'passed'),
        test('testTotal', 'failed', 'Assertion failed'),
        test('testTax', 'error', 'MessageNotUnderstood: nil does not understand #rate'),
      ],
      notFound: [],
    });

    expect(text).toBe(
      [
        'Ran 3 tests: 1 passed, 1 failed, 1 error.',
        '',
        'Failed or errored:',
        '- `OrderTest>>testTotal` failed: Assertion failed',
        '- `OrderTest>>testTax` error: MessageNotUnderstood: nil does not understand #rate',
      ].join('\n'),
    );
  });

  it('shows the first failure in the Test Explorer', () => {
    const { data } = testRunAnswer('Order tests', {
      tests: [
        test('testAdd', 'passed'),
        test('testTotal', 'failed', 'no'),
        test('testTax', 'error'),
      ],
      notFound: [],
    });

    expect(data?.kind === 'table' && data.panel).toEqual({
      kind: 'testExplorer',
      reveal: { dictName: 'UserGlobals', className: 'OrderTest', selector: 'testTotal' },
    });
  });

  it('shows the class of the first test when every test passed', () => {
    const { data } = testRunAnswer('Order tests', {
      tests: [test('testAdd', 'passed')],
      notFound: [],
    });

    expect(data?.kind === 'table' && data.panel).toEqual({
      kind: 'testExplorer',
      reveal: { dictName: 'UserGlobals', className: 'OrderTest', selector: undefined },
    });
  });

  it('lists every test as a row that opens its method', () => {
    const { data } = testRunAnswer('Order tests', {
      tests: [test('testTotal', 'failed', 'Assertion failed'), test('testTax', 'notRun')],
      notFound: [],
    });

    expect(data?.kind === 'table' && data.rows).toEqual([
      {
        cells: ['OrderTest>>testTotal', 'failed', '4 ms', 'Assertion failed'],
        opens: {
          kind: 'method',
          method: {
            dictName: 'UserGlobals',
            className: 'OrderTest',
            isMeta: false,
            selector: 'testTotal',
            category: 'tests',
            environmentId: 0,
          },
        },
      },
      expect.objectContaining({ cells: ['OrderTest>>testTax', 'not run', '', ''] }),
    ]);
  });

  it('says how many tests a stopped run left unrun', () => {
    const { text } = testRunAnswer('Order tests', {
      tests: [test('testAdd', 'passed'), test('testTax', 'notRun')],
      notFound: [],
    });

    expect(text).toBe(
      'Ran 2 tests: 1 passed, 0 failed, 0 errors, 1 not run (the run was stopped).',
    );
  });

  it('tells the model which names were not tests', () => {
    const { text } = testRunAnswer('Order tests', {
      tests: [test('testAdd', 'passed')],
      notFound: ['Order is not a test class.'],
    });

    expect(text).toContain('Not run, not being tests:\n- Order is not a test class.');
  });

  it('has nothing to show when no test ran', () => {
    const answer = testRunAnswer('Order tests', {
      tests: [],
      notFound: ['Order is not a test class.'],
    });

    expect(answer).toEqual({ text: 'No tests ran.\n- Order is not a test class.' });
  });
});

describe('debugging a test for the Assistant, as the model is told it', () => {
  const test = { className: 'OrderTest', selector: 'testTotal' };

  it('says the test stopped in the Debugger, with its error, and to read the stack next', () => {
    const text = debugTestAnswer(test, { outcome: 'raised', message: 'Assertion failed' });

    expect(text).toBe(
      "OrderTest>>testTotal stopped in Jasper's Debugger: Assertion failed. " +
        'Read its stack with read_debugger_stack.',
    );
  });

  it('says there was nothing to stop at when the test passed', () => {
    expect(debugTestAnswer(test, { outcome: 'passed' })).toMatch(/passed under the debugger/);
  });

  it('says nothing was debugged, and why, for a name that is not a test', () => {
    const text = debugTestAnswer(test, {
      outcome: 'notFound',
      message: 'OrderTest>>testTotal is not a test of OrderTest.',
    });

    expect(text).toBe('Nothing was debugged: OrderTest>>testTotal is not a test of OrderTest.');
  });
});
