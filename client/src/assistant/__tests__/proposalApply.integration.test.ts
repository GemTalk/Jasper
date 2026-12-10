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
import { GemStoneFileSystemProvider, buildNewMethodUri } from '../../gemstoneFileSystemProvider';
import { proposalApplyDeps } from '../proposalApply';
import { applyChanges, outcomeText } from '../proposedChanges';
import { readProposal, type ChangeSpec } from '../queries/proposalSources';
import { recordAsOne, clearUndoStack, peekUndoEntry } from '../../undo/undoStack';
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

  let provider: GemStoneFileSystemProvider;

  beforeEach(() => {
    provider = new GemStoneFileSystemProvider({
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

  const apply = async (specs: ChangeSpec[], only?: number[]) => {
    const proposal = propose(specs);
    const all = only ?? proposal.changes.map((_, i) => i);
    const { result, entry } = await recordAsOne(session.id, 'Apply', (c) =>
      applyChanges(proposal, all, proposalApplyDeps(session, c, proposal)),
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

  describe('a proposal with many changes', () => {
    /** A reshape, then 20 methods changed and 20 added, on the class and its subclass. */
    const manyChanges = (): ChangeSpec[] => {
      for (let i = 0; i < 10; i++) {
        compile(CLS, `m${i}\n\t^${i}`);
        compile(SUB, `s${i}\n\t^${i}`);
      }
      const method = (cls: string, src: string): ChangeSpec => ({
        kind: 'method',
        className: cls,
        category: 'accessing',
        source: src,
      });
      return [
        { kind: 'classDefinition', definition: definition('lines rate note') },
        ...Array.from({ length: 10 }, (_, i) => method(CLS, `m${i}\n\t^${i} + 100`)),
        ...Array.from({ length: 10 }, (_, i) => method(SUB, `s${i}\n\t^${i} + 100`)),
        ...Array.from({ length: 10 }, (_, i) => method(CLS, `n${i}\n\t^note`)),
        ...Array.from({ length: 10 }, (_, i) => method(SUB, `t${i}\n\t^note`)),
      ];
    };
    const values = (cls: string, prefix: string) =>
      ask(`(0 to: 9) collect: [:i | ${cls} new perform: ('${prefix}', i printString) asSymbol]`);

    it('applies every one of them, each on the right class, and says so', async () => {
      defineOrder();

      const { text } = await apply(manyChanges());

      expect(text).toBe('Applied all 41 changes.');
      expect(values(CLS, 'm')).toBe('anArray( 100, 101, 102, 103, 104, 105, 106, 107, 108, 109)');
      expect(values(SUB, 's')).toBe('anArray( 100, 101, 102, 103, 104, 105, 106, 107, 108, 109)');
      expect(ask(`${SUB} includesSelector: #t9`)).toBe('true');
      expect(ask(`${CLS} new n0`)).toBe('nil');
      expect(ask(`${CLS} includesSelector: #withTax`)).toBe('true');
    });

    it('applies only the changes left ticked, and leaves the rest as the stone had them', async () => {
      defineOrder();
      const specs = manyChanges();

      await apply(specs, [0, 1, 25]);

      expect(ask(`${CLS} new m0`)).toBe('100');
      expect(ask(`${CLS} new m1`)).toBe('1');
      expect(ask(`${SUB} new s0`)).toBe('0');
      expect(ask(`${CLS} includesSelector: #n4`)).toBe('true');
      expect(ask(`${CLS} includesSelector: #n3`)).toBe('false');
    });

    it('undoes all of them at once', async () => {
      clearUndoStack(session.id);
      defineOrder();
      const specs = manyChanges();
      const before = ask(`${CLS} asOop`);
      await apply(specs);

      await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

      expect(ask(`${CLS} asOop`)).toBe(before);
      expect(ask(`${CLS} instVarNames`)).toBe("anArray( #'lines', #'rate')");
      expect(values(CLS, 'm')).toBe('anArray( 0, 1, 2, 3, 4, 5, 6, 7, 8, 9)');
      expect(values(SUB, 's')).toBe('anArray( 0, 1, 2, 3, 4, 5, 6, 7, 8, 9)');
      expect(ask(`${CLS} includesSelector: #n0`)).toBe('false');
      expect(ask(`${SUB} includesSelector: #t0`)).toBe('false');
    });

    it("keeps a save the user makes between its steps out of its Undo, with that save's own notice", async () => {
      clearUndoStack(session.id);
      defineOrder();
      q.compileClassDefinition(session, definition('').replace(`'${CLS}'`, "'JfpApplyOther'"));
      const userSave = buildNewMethodUri(session.id, DICT, 'JfpApplyOther', false, 'accessing', 0);
      let saves = 0;
      (vscode.workspace as unknown as { fs: unknown }).fs = {
        writeFile: (uri: vscode.Uri, bytes: Uint8Array) => {
          if (++saves === 5) {
            const text = new TextEncoder().encode('userMade\n\t^42');
            provider.writeFile(userSave, text, { create: true, overwrite: true });
          }
          provider.writeFile(uri, bytes, { create: true, overwrite: true });
        },
      };
      vi.mocked(vscode.window.showInformationMessage).mockClear();

      const { entry } = await apply(manyChanges());
      await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

      const notices = vi
        .mocked(vscode.window.showInformationMessage)
        .mock.calls.map(([m]) => String(m))
        .filter((m) => m.startsWith('Compiled method'));
      expect(notices).toEqual(['Compiled method JfpApplyOther>>#userMade']);
      expect(
        entry?.kind === 'group' && entry.entries.some((e) => e.label.includes('userMade')),
      ).toBe(false);
      expect(ask(`${CLS} new m0`)).toBe('0');
      expect(ask('JfpApplyOther new userMade')).toBe('42');
      expect(peekUndoEntry(session.id)?.label).toContain('userMade');
    });
  });
});
