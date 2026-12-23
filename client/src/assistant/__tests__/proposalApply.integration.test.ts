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
import { applyChanges, joinPart, outcomeText } from '../proposedChanges';
import {
  readClassMove,
  readProposal,
  rereadProposal,
  type ChangeSpec,
} from '../queries/proposalSources';
import { showProposalExample, showWhatApplyCreated, type AfterApplyHooks } from '../afterApply';
import type { QueryExecutor } from '../../queries/types';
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

  describe('creating classes', () => {
    const NEW = 'JfpApplyNewLine';
    const newDefinition =
      `Object subclass: '${NEW}' instVarNames: #(qty) classVars: #() ` +
      `classInstVars: #() poolDictionaries: #() inDictionary: ${DICT}`;

    it('creates a class with its comment and methods, and Undo takes all of it away', async () => {
      clearUndoStack(session.id);

      const { text } = await apply([
        { kind: 'classDefinition', definition: newDefinition },
        { kind: 'classComment', className: NEW, comment: 'One line of an order.' },
        { kind: 'method', className: NEW, category: 'accessing', source: 'qty\n\t^qty' },
      ]);

      expect(text).toBe('Applied all 3 changes.');
      expect(ask(`${NEW} comment`)).toBe("'One line of an order.'");
      expect(ask(`${NEW} new respondsTo: #qty`)).toBe('true');

      await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

      expect(ask(`${DICT} includesKey: #${NEW}`)).toBe('false');
    });

    it('says it was undone in one notice, however many class comments it takes back', async () => {
      clearUndoStack(session.id);
      const names = [NEW, `${NEW}2`];
      await apply(
        names.flatMap((name): ChangeSpec[] => [
          { kind: 'classDefinition', definition: newDefinition.replace(NEW, name) },
          { kind: 'classComment', className: name, comment: 'One line of an order.' },
        ]),
      );
      vi.mocked(vscode.window.showInformationMessage).mockClear();

      await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

      const notices = vi.mocked(vscode.window.showInformationMessage).mock.calls.map(([m]) => m);
      expect(notices).toEqual([expect.stringMatching(/^Undid /)]);
    });

    it('applies a model sent in parts at once, its superclass in the last part, and undoes it at once', async () => {
      clearUndoStack(session.id);
      const part = (n: number) => `JfpApplyPart${n}`;
      const define = (name: string, superclass: string): ChangeSpec => ({
        kind: 'classDefinition',
        definition: newDefinition.replace(NEW, name).replace('Object', superclass),
      });
      const method = (className: string, source: string): ChangeSpec => ({
        kind: 'method',
        className,
        category: 'accessing',
        source,
      });
      const many = Array.from({ length: 38 }, (_, i) => method(part(1), `m${i}\n\t^${i}`));
      const first = readProposal(exec, 'Model', undefined, [define(part(1), part(2)), ...many]);
      const one = joinPart(undefined, first.proposal, { number: 1, of: 2 });

      const second = readProposal(
        exec,
        'Model',
        undefined,
        [
          {
            kind: 'classDefinition',
            definition: newDefinition.replace(NEW, part(2)).replace('qty', ''),
          },
          method(part(1), `other\n\t^${part(2)}`),
        ],
        one.changes,
      );
      const model = joinPart(one, second.proposal, { number: 2, of: 2 });
      const { result } = await recordAsOne(session.id, 'Apply', (c) =>
        applyChanges(
          model,
          model.changes.map((_, i) => i),
          proposalApplyDeps(session, c, model),
        ),
      );

      expect([...first.problems, ...second.problems]).toEqual([]);
      expect(outcomeText(result)).toBe('Applied all 41 changes.');
      expect(ask(`${part(1)} superclass == ${part(2)}`)).toBe('true');
      expect(ask(`${part(1)} new other == ${part(2)}`)).toBe('true');
      expect(rereadProposal(exec, model).changes.every((c) => c.oldSource)).toBe(true);

      await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

      expect(ask(`{ #${part(1)}. #${part(2)} } anySatisfy: [:n | ${DICT} includesKey: n]`)).toBe(
        'false',
      );
    });

    /** UI hooks that record what they were asked to show. */
    const recordingUi = () => {
      const shown: string[] = [];
      const ui: AfterApplyHooks = {
        showClass: async (name) => (shown.push(`class ${name}`), ''),
        showClassList: async (title, classes, methods) => (
          shown.push(
            `${title}: ${classes.map((c) => c.className).join(', ')}; ${methods?.length} methods`,
          ),
          ''
        ),
        showMethodList: async (title, methods) => (
          shown.push(`${title}: ${methods.map((m) => m.selector).join(', ')}`),
          ''
        ),
        showExample: async (className, code) => (shown.push(`example ${className}: ${code}`), ''),
        refreshExplorer: () => shown.push('refresh'),
        revealMovedClass: async (className, dictName, category) => {
          shown.push(
            `moved ${className} to ${dictName}${category === undefined ? '' : ` under ${category}`}`,
          );
        },
        revealMethod: async (className, selector, isMeta) => {
          shown.push(`method ${className}${isMeta ? ' class' : ''}>>${selector}`);
        },
        maxMethods: () => 200,
        showsResults: () => showsResults,
        whenFree: async (read) => {
          free = true;
          try {
            return read();
          } finally {
            free = false;
          }
        },
      };
      let free = false;
      let showsResults = true;
      // Fails a read made outside `whenFree`, as a busy session would refuse it.
      const readWhenFree: QueryExecutor = (code) => {
        if (!free) throw new Error('the session is busy');
        return exec(code);
      };
      const hideResults = () => (showsResults = false);
      return { shown, ui, readWhenFree, hideResults };
    };
    const applyAll = async (specs: ChangeSpec[], example?: { className: string; code: string }) => {
      const proposal = { ...propose(specs), ...(example ? { example } : {}) };
      const { result } = await recordAsOne(session.id, 'Apply', (c) =>
        applyChanges(
          proposal,
          proposal.changes.map((_, i) => i),
          proposalApplyDeps(session, c, proposal),
        ),
      );
      return { proposal, applied: result.applied };
    };

    it('shows one created class in the Explorer and its methods, and its example when asked', async () => {
      const { shown, ui } = recordingUi();
      const { proposal, applied } = await applyAll(
        [
          { kind: 'classDefinition', definition: newDefinition },
          { kind: 'method', className: NEW, category: 'accessing', source: 'qty\n\t^qty' },
        ],
        { className: NEW, code: `"Display It: nil"\n${NEW} new qty` },
      );

      await showWhatApplyCreated(exec, ui, proposal, applied);
      const byApply = [...shown];
      await showProposalExample(exec, ui, proposal);

      expect(byApply).toEqual([`class ${NEW}`, `Methods created in ${NEW}: qty`]);
      expect(shown).toEqual([
        `class ${NEW}`,
        `Methods created in ${NEW}: qty`,
        `example ${NEW}: "Display It: nil"\n${NEW} new qty`,
      ]);
    });

    it('reads what Apply created only once the session is free, so a busy session waits', async () => {
      const { shown, ui, readWhenFree } = recordingUi();
      const { proposal, applied } = await applyAll(
        [
          { kind: 'classDefinition', definition: newDefinition },
          { kind: 'method', className: NEW, category: 'accessing', source: 'qty\n\t^qty' },
        ],
        { className: NEW, code: `${NEW} new qty` },
      );

      await showWhatApplyCreated(readWhenFree, ui, proposal, applied);
      await showProposalExample(readWhenFree, ui, proposal);

      expect(shown).toEqual([
        `class ${NEW}`,
        `Methods created in ${NEW}: qty`,
        `example ${NEW}: ${NEW} new qty`,
      ]);
    });

    it('lists several created classes, and says what is wrong with an example at its top when asked', async () => {
      const { shown, ui } = recordingUi();
      const { proposal, applied } = await applyAll(
        [
          { kind: 'classDefinition', definition: newDefinition },
          {
            kind: 'classDefinition',
            definition: newDefinition.replace(`'${NEW}'`, `'${NEW}Rush'`),
          },
        ],
        { className: NEW, code: `${NEW} new jfpNoSuchMessage` },
      );

      await showWhatApplyCreated(exec, ui, proposal, applied);
      await showProposalExample(exec, ui, proposal);

      expect(shown[0]).toBe(`Classes created for Drop the rate: ${NEW}, ${NEW}Rush; 0 methods`);
      expect(shown[1]).toMatch(
        new RegExp(`^example ${NEW}: "Jasper found problems in this example: .*jfpNoSuchMessage`),
      );
    });

    it('opens nothing after an Apply when the user has turned off results in Jasper', async () => {
      const { shown, ui, hideResults } = recordingUi();
      hideResults();
      const { proposal, applied } = await applyAll(
        [
          { kind: 'classDefinition', definition: newDefinition },
          { kind: 'method', className: NEW, category: 'accessing', source: 'qty\n\t^qty' },
        ],
        { className: NEW, code: `${NEW} new qty` },
      );

      await showWhatApplyCreated(exec, ui, proposal, applied);

      expect(shown).toEqual([]);
    });

    it('still refreshes the Explorer after a deletion when the user has turned off results in Jasper', async () => {
      defineOrder();
      const { shown, ui, hideResults } = recordingUi();
      hideResults();
      const { proposal, applied } = await applyAll([
        { kind: 'deleteMethod', className: CLS, selector: 'withTax' },
        { kind: 'method', className: CLS, category: 'accessing', source: 'rate\n\t^0' },
      ]);

      await showWhatApplyCreated(exec, ui, proposal, applied);

      expect(shown).toEqual(['refresh']);
    });

    it('selects the method an Apply changed when it created no class', async () => {
      defineOrder();
      const { shown, ui } = recordingUi();
      const { proposal, applied } = await applyAll([
        { kind: 'deleteMethod', className: CLS, selector: 'withTax' },
        { kind: 'method', className: CLS, category: 'accessing', source: 'rate\n\t^0' },
      ]);

      await showWhatApplyCreated(exec, ui, proposal, applied);

      expect(shown).toEqual(['refresh', `method ${CLS}>>rate`]);
    });

    it('shows a moved class in its new dictionary, under its new category when it has one', async () => {
      defineOrder();
      q.addDictionary(session, 'JfpMoveTo');
      const { shown, ui } = recordingUi();
      const read = readClassMove(exec, {
        className: CLS,
        toDictionary: 'JfpMoveTo',
        toCategory: 'Sales',
      });
      if (!('proposal' in read)) throw new Error(read.problem);
      const { result } = await recordAsOne(session.id, 'Apply', (c) =>
        applyChanges(read.proposal, [0], proposalApplyDeps(session, c, read.proposal)),
      );

      await showWhatApplyCreated(exec, ui, read.proposal, result.applied);

      expect(shown).toEqual(['refresh', `moved ${CLS} to JfpMoveTo under Sales`]);
    });

    it('only refreshes the Explorer after an Apply that only deleted', async () => {
      defineOrder();
      const { shown, ui } = recordingUi();
      const { proposal, applied } = await applyAll([
        { kind: 'deleteMethod', className: CLS, selector: 'withTax' },
      ]);

      await showWhatApplyCreated(exec, ui, proposal, applied);

      expect(shown).toEqual(['refresh']);
    });

    it("changes an existing class's comment, and Undo puts the old one back", async () => {
      clearUndoStack(session.id);
      defineOrder();
      q.setClassComment(session, CLS, 'Old words.', DICT);

      const { text } = await apply([
        { kind: 'classComment', className: CLS, comment: 'New words.' },
      ]);
      const changed = ask(`${CLS} comment`);
      await undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);

      expect(text).toBe('Applied the change.');
      expect(changed).toBe("'New words.'");
      expect(ask(`${CLS} comment`)).toBe("'Old words.'");
    });

    it('will not comment a class that is not there and that the proposal does not define', () => {
      const { problems } = readProposal(exec, 'Comment', undefined, [
        { kind: 'classComment', className: 'JfpNoSuchClass', comment: 'x' },
      ]);

      expect(problems).toEqual([
        'the comment of JfpNoSuchClass, since there is no class JfpNoSuchClass',
      ]);
    });
  });

  describe('the editors of deleted code', () => {
    const openTabs = (...uris: string[]) => {
      const tabs = uris.map((u) => ({
        input: new vscode.TabInputText(vscode.Uri.parse(u)),
        isDirty: false,
      }));
      Object.defineProperty(vscode.window.tabGroups, 'all', {
        value: [{ viewColumn: 1, tabs }],
        writable: true,
      });
      vi.mocked(vscode.window.tabGroups.close).mockResolvedValue(true);
      return tabs;
    };
    const closed = () =>
      vi
        .mocked(vscode.window.tabGroups.close)
        .mock.calls.map(([t]) =>
          String((t as unknown as { input: vscode.TabInputText }).input.uri),
        );
    const tabOf = (cls: string, selector: string) =>
      `gemstone://${session.id}/${DICT}/${cls}/instance/accessing/${selector}`;

    it("closes a deleted method's editor, and leaves the others open", async () => {
      defineOrder();
      openTabs(tabOf(CLS, 'rate'), tabOf(CLS, 'total'));

      await apply([{ kind: 'deleteMethod', className: CLS, selector: 'rate' }]);

      expect(closed()).toEqual([tabOf(CLS, 'rate')]);
    });

    it("closes the editors of a deleted class's methods", async () => {
      defineOrder();
      openTabs(tabOf(SUB, 'urgent'), tabOf(CLS, 'total'));

      await apply([{ kind: 'deleteClass', className: SUB }]);

      expect(closed()).toEqual([tabOf(SUB, 'urgent')]);
    });
  });

  describe('deleting and moving a class', () => {
    const undo = () =>
      undoLastCommand({ getSelectedSession: () => session } as unknown as SessionManager);
    const applyMove = async (spec: Parameters<typeof readClassMove>[1]) => {
      const read = readClassMove(exec, spec);
      if (!('proposal' in read)) throw new Error(read.problem);
      const { result } = await recordAsOne(session.id, 'Apply', (c) =>
        applyChanges(read.proposal, [0], proposalApplyDeps(session, c, read.proposal)),
      );
      return outcomeText(result);
    };

    it('deletes a class with its subclasses, and Undo puts back the very same classes', async () => {
      clearUndoStack(session.id);
      defineOrder();
      const before = ask(`${CLS} asOop`);

      const { text } = await apply([
        { kind: 'deleteClass', className: SUB },
        { kind: 'deleteClass', className: CLS },
      ]);

      expect(text).toBe('Applied all 2 changes.');
      expect(ask(`${DICT} includesKey: #${CLS}`)).toBe('false');
      expect(ask(`${DICT} includesKey: #${SUB}`)).toBe('false');

      await undo();

      expect(ask(`${CLS} asOop`)).toBe(before);
      expect(ask(`${SUB} superclass == ${CLS}`)).toBe('true');
      expect(ask(`${SUB} new urgent`)).toBe('true');
    });

    it('will not delete a class and leave its subclass behind', () => {
      defineOrder();

      const { proposal, problems } = readProposal(exec, 'Drop it', undefined, [
        { kind: 'deleteClass', className: CLS },
      ]);

      expect(proposal.changes).toEqual([]);
      expect(problems).toEqual([
        `the deletion of class ${CLS}, whose subclass ${SUB} would be left behind: delete it too, or keep it`,
      ]);
    });

    it('moves a class to another dictionary and category, and Undo puts it back', async () => {
      clearUndoStack(session.id);
      defineOrder();
      q.recategorizeClass(session, CLS, 'Orders', DICT);
      q.addDictionary(session, 'JfpMoveTo');
      const before = ask(`${CLS} asOop`);

      const text = await applyMove({
        className: CLS,
        toDictionary: 'JfpMoveTo',
        toCategory: 'Sales',
      });

      expect(text).toBe('Applied the change.');
      expect(ask(`${DICT} includesKey: #${CLS}`)).toBe('false');
      expect(ask(`(JfpMoveTo at: #${CLS}) asOop`)).toBe(before);
      expect(ask(`(JfpMoveTo at: #${CLS}) category`)).toBe("'Sales'");

      await undo();

      expect(ask(`(${DICT} at: #${CLS}) asOop`)).toBe(before);
      expect(ask(`JfpMoveTo includesKey: #${CLS}`)).toBe('false');
      expect(ask(`${CLS} category`)).toBe("'Orders'");
    });

    it('shows a move as the definition naming its new dictionary and category', () => {
      defineOrder();
      q.addDictionary(session, 'JfpMoveTo');

      const read = readClassMove(exec, {
        className: CLS,
        toDictionary: 'JfpMoveTo',
        toCategory: 'Sales',
      });

      const change = 'proposal' in read ? read.proposal.changes[0] : undefined;
      expect(change?.kind === 'moveClass' && change.newSource).toContain('inDictionary: JfpMoveTo');
      expect(change?.kind === 'moveClass' && change.newSource).toContain("category: 'Sales'");
      expect('proposal' in read && read.proposal.title).toBe(
        `Move class ${CLS} to JfpMoveTo, under 'Sales'`,
      );
    });

    it('says why a move cannot be made', () => {
      defineOrder();

      const problems = [
        readClassMove(exec, { className: CLS, toDictionary: 'NoSuchDictJfp' }),
        readClassMove(exec, { className: 'NoSuchClassJfp', toDictionary: DICT }),
        readClassMove(exec, { className: CLS, toDictionary: DICT }),
        readClassMove(exec, { className: CLS }),
        readClassMove(exec, { className: CLS, toDictionary: DICT, toCategory: ' ' }),
      ].map((r) => ('problem' in r ? r.problem : ''));

      expect(problems).toEqual([
        'There is no dictionary NoSuchDictJfp.',
        'There is no class NoSuchClassJfp.',
        `${CLS} is already in ${DICT}.`,
        'Say where to move it: a dictionary, a class category, or both.',
        'Name the class category to move it to, or leave it out.',
      ]);
    });
  });
});
