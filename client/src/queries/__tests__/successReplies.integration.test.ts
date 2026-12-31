import { describe, it, expect } from 'vitest';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import { deleteMethod } from '../deleteMethod';
import { deleteClass } from '../deleteClass';
import { removeDictionary } from '../removeDictionary';
import { moveClass } from '../moveClass';
import { recategorizeClass } from '../recategorizeClass';
import { checksNoReplyPasses, successReplyChecks } from './successReplyChecks';

/**
 * Each check the client makes on a delete, move, recategorize or dictionary removal, held against
 * the reply a real stone sends when the change works. A reworded reply, or a reworded check, fails
 * here instead of showing the user an error after a change that really happened.
 *
 * Fully transient: the harness aborts after each test. Nothing commits.
 */
const FROM = 'JasperReplyFrom';
const TO = 'JasperReplyTo';
const CLS = 'JasperReplyFixture';

describe('the success replies a stone sends, as the client reads them (integration)', () => {
  let gci: GciLibrary;
  let session: unknown;
  const exec = (code: string): string => gci.executeAndFetchString(session, code);

  useIntegrationTest((c) => {
    gci = c.gciLibrary;
    session = c.session;
  });

  /** Two dictionaries at the end of the symbol list, the fixture class in the first; their indexes. */
  function install(): { from: number; to: number } {
    const [from, to] = exec(`| sl from to cls |
sl := System myUserProfile symbolList.
from := SymbolDictionary new. from name: #${FROM}.
to := SymbolDictionary new. to name: #${TO}.
sl addLast: from; addLast: to.
cls := Object subclass: '${CLS}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: from options: #().
cls compileMethod: 'answer ^1' dictionaries: sl category: 'x' environmentId: 0.
(sl indexOf: from) printString , ' ' , (sl indexOf: to) printString`)
      .split(' ')
      .map(Number);
    return { from, to };
  }

  it('sends replies every check in the client accepts', () => {
    const { from, to } = install();

    const replies = {
      'deleting a method': deleteMethod(exec, CLS, false, 'answer', FROM),
      'recategorizing a class': recategorizeClass(exec, CLS, 'Jasper-Reply', FROM),
      'moving a class': moveClass(exec, from, to, CLS),
      'deleting a class': deleteClass(exec, TO, CLS),
      'removing a dictionary': removeDictionary(exec, FROM),
    };

    expect(checksNoReplyPasses(successReplyChecks(), Object.values(replies))).toEqual([]);
    for (const [query, reply] of Object.entries(replies)) {
      expect(
        successReplyChecks().some((c) => reply.startsWith(c.prefix)),
        `${query} answered '${reply}', which no check accepts`,
      ).toBe(true);
    }
  });
});
