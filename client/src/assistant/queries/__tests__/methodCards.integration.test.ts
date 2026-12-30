// The Smalltalk behind the method cards: only a real stone shows that it compiles and answers
// what the cards parse.
import { describe, it, expect, vi } from 'vitest';
import { knownGemStoneBugs, skipForKnownGemStoneBug } from '../../../__tests__/knownGemStoneBugs';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../../__tests__/testActiveSession';
import { GciLibrary } from '../../../gciLibrary';
import * as q from '../../../browserQueries';
import type { NbQueryExecutor, QueryExecutor } from '../../../queries/types';
import { cardsFromNamed, implementorsNear, readCard } from '../methodCards';

describe('method cards read from the stone (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let execute: QueryExecutor;
  let nb: NbQueryExecutor;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
    execute = (code) => gci.executeAndFetchString(handle, code);
    nb = (code) => Promise.resolve(execute(code));
  });

  const CLS = 'MethodCardsDemo';
  const SUB = 'MethodCardsDemoSub';

  /** A transient fixture, rolled back by the harness's abort. */
  function defineFixture(comment = 'runs it'): void {
    const session = testActiveSession(gci, handle);
    for (const [name, sup] of [
      [CLS, 'Object'],
      [SUB, CLS],
    ]) {
      q.compileClassDefinition(
        session,
        `${sup} subclass: '${name}' instVarNames: #() classVars: #() ` +
          'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
      );
    }
    q.compileMethod(session, CLS, false, 'running', `run\n\t"${comment}"\n\t^self step: 3 with: 4`);
    q.compileMethod(session, CLS, false, 'running', 'step: a with: b\n\t^a printString size + b');
    q.compileMethod(session, SUB, false, 'running', 'step: a with: b\n\t^0');
  }

  it('reads a card whose source holds non-ASCII text intact', (ctx) => {
    skipForKnownGemStoneBug(
      knownGemStoneBugs.nonAsciiSourceCompile,
      ctx,
      testActiveSession(gci, handle),
    );
    defineFixture('caf\u00e9 \u2192 out');

    const { cards } = cardsFromNamed(execute, [{ method: `${CLS}>>run` }], []);

    expect(cards.cards[0].source).toContain('caf\u00e9 \u2192 out');
  });

  it('reads each card with its whole source and the selectors its code sends', () => {
    defineFixture();

    const { cards, unknown } = cardsFromNamed(
      execute,
      [
        { method: `${CLS}>>run`, note: 'starts it', focus: 'self step: 3 with: 4' },
        { method: `${CLS}>>step:with:` },
        { method: `${CLS}>>nothingHere` },
      ],
      [{ from: `${CLS}>>run`, to: `${CLS}>>step:with:` }],
    );

    expect(unknown).toEqual([`${CLS}>>nothingHere`]);
    expect(cards.cards.map((c) => c.method.selector)).toEqual(['run', 'step:with:']);
    expect(cards.cards[0].source).toContain('"runs it"');
    expect(cards.cards[0].sends).toEqual(['step:with:']);
    expect(cards.cards[1].sends).toEqual(expect.arrayContaining(['printString', 'size']));
    const { source, focus } = cards.cards[0];
    expect(source.slice(focus!.start, focus!.end)).toBe('self step: 3 with: 4');
    expect(cards.links).toEqual([{ from: 0, to: 1, found: true }]);
  });

  it('marks a line whose first card does not send the second one', () => {
    defineFixture();

    const { cards } = cardsFromNamed(
      execute,
      [{ method: `${CLS}>>step:with:` }, { method: `${CLS}>>run` }],
      [{ from: `${CLS}>>step:with:`, to: `${CLS}>>run` }],
    );

    expect(cards.links).toEqual([{ from: 0, to: 1, found: false }]);
  });

  it('reads a card for a method the user follows to, and none for a method that is gone', async () => {
    defineFixture();
    const [step] = cardsFromNamed(execute, [{ method: `${CLS}>>step:with:` }]).cards.cards;

    const card = await readCard(nb, step.method);
    const gone = await readCard(nb, { ...step.method, selector: 'goneNow' });

    expect(card?.source).toContain('^a printString size + b');
    expect(gone).toBeUndefined();
  });

  it("offers the implementors of a send in the sender's own class first", async () => {
    defineFixture();
    const [run] = cardsFromNamed(execute, [{ method: `${SUB}>>run` }]).cards.cards;

    const found = await implementorsNear(nb, 'step:with:', { ...run.method, className: SUB });

    expect(found.map((m) => m.className)).toEqual([SUB, CLS]);
  });
});
