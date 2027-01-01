import type {
  AssistantDebugOutcome,
  AssistantTestResult,
  AssistantTestRun,
} from '../sunitTestController';
import type { AnswerData } from './answerFormats';

const OUTCOME_WORD: Record<AssistantTestResult['outcome'], string> = {
  passed: 'passed',
  failed: 'failed',
  error: 'error',
  notRun: 'not run',
};

function testName(t: AssistantTestResult): string {
  return `${t.className}>>${t.selector}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * An Assistant test run as an answer: a table read from the Test Explorer, which shows the first
 * failure there (or the first class, when none failed), and the sentences the model answers from.
 * `data` is undefined when no test ran.
 */
export function testRunAnswer(
  title: string,
  run: AssistantTestRun,
): { data?: AnswerData; text: string } {
  const notFound = run.notFound.map((n) => `- ${n}`);
  if (run.tests.length === 0) {
    return { text: ['No tests ran.', ...notFound].join('\n') };
  }
  const count = (outcome: AssistantTestResult['outcome']) =>
    run.tests.filter((t) => t.outcome === outcome).length;
  const counts = [
    `${count('passed')} passed`,
    `${count('failed')} failed`,
    `${plural(count('error'), 'error')}`,
    ...(count('notRun') ? [`${count('notRun')} not run (the run was stopped)`] : []),
  ];
  const lines = [`Ran ${plural(run.tests.length, 'test')}: ${counts.join(', ')}.`];
  const bad = run.tests.filter((t) => t.outcome === 'failed' || t.outcome === 'error');
  if (bad.length) {
    lines.push('', 'Failed or errored:');
    for (const t of bad) lines.push(`- \`${testName(t)}\` ${t.outcome}: ${t.message ?? ''}`);
  }
  if (notFound.length) lines.push('', 'Not run, not being tests:', ...notFound);

  const shown = bad[0] ?? run.tests[0];
  const data: AnswerData = {
    kind: 'table',
    title,
    columns: ['Test', 'Result', 'Time', 'Message'],
    rows: run.tests.map((t) => ({
      cells: [
        testName(t),
        OUTCOME_WORD[t.outcome],
        t.durationMs === undefined ? '' : `${t.durationMs} ms`,
        t.message ?? '',
      ],
      opens: {
        kind: 'method',
        method: {
          dictName: t.dictName,
          className: t.className,
          isMeta: false,
          selector: t.selector,
          category: t.category,
          environmentId: 0,
        },
      },
    })),
    panel: {
      kind: 'testExplorer',
      reveal: {
        dictName: shown.dictName,
        className: shown.className,
        selector: bad[0] ? shown.selector : undefined,
      },
    },
  };
  return { data, text: lines.join('\n') };
}

/** What the model is told of debugging one test: stopped in the Debugger, with what to do next. */
export function debugTestAnswer(
  test: { className: string; selector: string },
  debugged: AssistantDebugOutcome,
): string {
  const name = `${test.className}>>${test.selector}`;
  switch (debugged.outcome) {
    case 'raised':
      return (
        `${name} stopped in Jasper's Debugger: ${debugged.message ?? 'it raised an error'}. ` +
        'Read its stack with read_debugger_stack.'
      );
    case 'passed':
      return `${name} passed under the debugger, so there was nothing to stop at.`;
    case 'notRun':
      return `${name} did not run: the run was stopped, or the session was busy.`;
    case 'notFound':
      return `Nothing was debugged: ${debugged.message ?? `${name} is not a test.`}`;
  }
}
