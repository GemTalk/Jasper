import { describe, it, expect, vi, onTestFinished } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { stringLiteralReferencesAsync } from '../../queries/methodSearch';
import { textExpression } from '../../queries/util';

/**
 * GemStone Search's Literals search for a string, against a live stone. Each test compiles its
 * fixture class on its own transient session and never commits it.
 */
describe('GemStone Search literals search (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
    },
    { sessions: 2 },
  );

  const FIXTURE = 'JasperLiteralsSearchFixture';

  /** A transient session holding a class whose methods answer the given Smalltalk expressions. */
  function sessionWithMethods(bodies: Record<string, string>): ActiveSession {
    const from = testActiveSession(gci, handle);
    const { session: transient, err } = from.transientLogin(from.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    onTestFinished(() => {
      transient.logout();
    });
    const compiles = Object.entries(bodies)
      .map(
        ([selector, body]) =>
          `cls compileMethod: ${textExpression(`${selector}\n  ^${body}`)}
  dictionaries: System myUserProfile symbolList category: 'fixture'.`,
      )
      .join('\n');
    q.executeFetchString(
      transient,
      `| cls |
cls := Object subclass: '${FIXTURE}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals.
${compiles}
'ok'`,
    );
    return transient;
  }

  const selectorsFound = async (s: ActiveSession, text: string, ignoreCase = false) => {
    const read = q.defaultQueryExecutorUsing(s);
    const rows = await stringLiteralReferencesAsync(async (code) => read(code), text, ignoreCase);
    return rows.filter((r) => r.className === FIXTURE).map((r) => r.selector);
  };

  it('finds a string', async () => {
    const s = sessionWithMethods({ plain: "'jasper cannot do that'" });

    expect(await selectorsFound(s, 'jasper cannot do that')).toEqual(['plain']);
  });

  it('finds a string that contains an apostrophe', async () => {
    const s = sessionWithMethods({ refusal: "'jasper can''t do that'" });

    expect(await selectorsFound(s, "jasper can't do that")).toEqual(['refusal']);
  });

  it('finds a string with an apostrophe when case is ignored', async () => {
    const s = sessionWithMethods({ refusal: "'Jasper Can''t Do That'" });

    expect(await selectorsFound(s, "jasper can't do that", true)).toEqual(['refusal']);
  });

  it('does not find a string with an apostrophe whose case differs when case matters', async () => {
    const s = sessionWithMethods({ refusal: "'Jasper Can''t Do That'" });

    expect(await selectorsFound(s, "jasper can't do that")).toEqual([]);
  });

  it('treats regular-expression characters in the string as plain text', async () => {
    const s = sessionWithMethods({ pattern: "'can''t.*'", text: "'can''t stop'" });

    expect(await selectorsFound(s, "can't.*")).toEqual(['pattern']);
  });

  it('finds a string with accented letters or emoji, case ignored or not', async () => {
    const s = sessionWithMethods({ accented: "'jasper café crème'", emoji: "'jasper party 🎉'" });

    expect(await selectorsFound(s, 'jasper café crème')).toEqual(['accented']);
    expect(await selectorsFound(s, 'JASPER CAFÉ CRÈME', true)).toEqual(['accented']);
    expect(await selectorsFound(s, 'jasper party 🎉')).toEqual(['emoji']);
  });

  it('still finds only the exact string, not one that contains it', async () => {
    const s = sessionWithMethods({
      exact: "'jasper won''t'",
      longer: "'jasper won''t stop'",
    });

    expect(await selectorsFound(s, "jasper won't")).toEqual(['exact']);
  });
});
