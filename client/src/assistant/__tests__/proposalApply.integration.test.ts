// Applying proposed changes on a real stone, through the same `gemstone:` saves a user's edit
// makes: a definition that reshapes a class, with fixes for the methods it breaks. The save keeps
// the class's methods and re-versions its subclasses; Apply's own part is the changes around it,
// what it tells the user, and one Undo for all of it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../undo/undoPlanPanel', () => ({ showUndoPlanPanel: async () => true }));

import * as vscode from 'vscode';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession, SessionManager } from '../../sessionManager';
import { GemStoneFileSystemProvider } from '../../gemstoneFileSystemProvider';
import { proposalApplyDeps } from '../proposalApply';
import { applyChanges, outcomeText } from '../proposedChanges';
import { readProposal, type ChangeSpec } from '../queries/proposalSources';
import { recordAsOne, clearUndoStack } from '../../undo/undoStack';
import { withUndoNoticesHeld } from '../../undo/undoableToast';
import { undoLastCommand } from '../../undo/undoLastCommand';

const CLS = 'JfpApplyOrder';
const SUB = 'JfpApplyRush';
const DICT = 'UserGlobals';

const definition = (ivars: string) =>
  `Object subclass: '${CLS}' instVarNames: #(${ivars}) classVars: #() ` +
  `classInstVars: #() poolDictionaries: #() inDictionary: ${DICT}`;

describe('applying proposed changes that reshape a class (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let session: ActiveSession;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
    session = testActiveSession(gci, handle);
  });

  const exec = (code: string): string => q.executeFetchString(session, code);
  const ask = (expr: string): string => exec(`(${expr}) printString`);
  const compile = (name: string, source: string, meta = false) =>
    q.compileMethod(session, name, meta, 'accessing', source, 0, DICT);

  beforeEach(() => {
    const provider = new GemStoneFileSystemProvider({
      getSession: () => session,
      getSessions: () => [session],
      getSelectedSession: () => session,
    } as unknown as SessionManager);
    (vscode.workspace as unknown as { fs: unknown }).fs = {
      writeFile: (uri: vscode.Uri, bytes: Uint8Array) =>
        provider.writeFile(uri, bytes, { create: true, overwrite: true }),
    };
    (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = [];
    // Revert asks before it drops what the newer version holds; the user says yes.
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      async (_m: string, ...items: unknown[]) =>
        items.find((i): i is string => typeof i === 'string') as never,
    );
  });

  /** Order with `lines` and `rate`, methods that use each, and a subclass with its own. */
  const defineOrder = (): void => {
    q.compileClassDefinition(session, definition('lines rate'));
    compile(CLS, 'total\n\t^lines size');
    compile(CLS, 'rate\n\t^rate');
    compile(CLS, 'withTax\n\t^self total * rate');
    compile(CLS, 'open\n\t^self new', true);
    q.compileClassDefinition(
      session,
      `${CLS} subclass: '${SUB}' instVarNames: #() classVars: #() ` +
        `classInstVars: #() poolDictionaries: #() inDictionary: ${DICT}`,
    );
    compile(SUB, 'urgent\n\t^true');
  };

  const propose = (specs: ChangeSpec[]) => {
    const { proposal, problems } = readProposal(exec, 'Drop the rate', undefined, specs);
    expect(problems).toEqual([]);
    return proposal;
  };

  const apply = async (specs: ChangeSpec[]) => {
    const proposal = propose(specs);
    const all = proposal.changes.map((_, i) => i);
    const { result, entry } = await recordAsOne(session.id, 'Apply', () =>
      withUndoNoticesHeld(() => applyChanges(proposal, all, proposalApplyDeps(session, proposal))),
    );
    return { text: outcomeText(result), entry };
  };

  it('keeps the methods and subclass through the reshape, and applies the fixes on the new version', async () => {
    defineOrder();

    const { text } = await apply([
      { kind: 'classDefinition', definition: definition('lines') },
      { kind: 'deleteMethod', className: CLS, selector: 'rate' },
      { kind: 'method', className: CLS, category: 'accessing', source: 'withTax\n\t^self total' },
    ]);

    expect(text).toBe('Applied all 3 changes.');
    expect(ask(`${CLS} instVarNames`)).toBe("anArray( #'lines')");
    expect(ask(`${CLS} selectors asSortedCollection asArray`)).toBe(
      "anArray( #'total', #'withTax')",
    );
    expect(ask(`${CLS} class includesSelector: #open`)).toBe('true');
    expect(ask(`${CLS} new withTax`)).toBe('0');
    expect(ask(`${SUB} superclass == ${CLS}`)).toBe('true');
    expect(ask(`${SUB} new urgent`)).toBe('true');
  });

  it('tells the user which methods the reshape left on the old version, when nothing fixes them', async () => {
    defineOrder();

    const { text } = await apply([{ kind: 'classDefinition', definition: definition('lines') }]);

    expect(text).toContain(
      `These methods do not compile against the new shape of ${CLS} and stay on its old ` +
        `version: ${CLS}>>rate, ${CLS}>>withTax.`,
    );
    expect(text).not.toContain(SUB);
  });

  it('undoes the whole Apply at once: the class, its methods and its subclass as they were', async () => {
    clearUndoStack(session.id);
    defineOrder();
    const before = ask(`${CLS} asOop`);
    await apply([
      { kind: 'classDefinition', definition: definition('lines') },
      { kind: 'deleteMethod', className: CLS, selector: 'rate' },
      { kind: 'method', className: CLS, category: 'accessing', source: 'withTax\n\t^self total' },
    ]);

    await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

    expect(ask(`${CLS} asOop`)).toBe(before);
    expect(ask(`${CLS} instVarNames`)).toBe("anArray( #'lines', #'rate')");
    expect(ask(`${CLS} sourceCodeAt: #withTax`)).toBe("'withTax\n\t^self total * rate'");
    expect(ask(`${CLS} includesSelector: #rate`)).toBe('true');
    expect(ask(`${SUB} superclass == ${CLS}`)).toBe('true');
    expect(ask(`${CLS} classHistory size`)).toBe('1');
  });
});
