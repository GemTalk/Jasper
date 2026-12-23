import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import {
  APPLY_PROPOSED_CHANGE_COMMAND,
  ProposalPanelDeps,
  ProposalPanels,
  proposalHtml,
  proposalSessionGone,
} from '../proposalPanel';
import type { UndoEntry } from '../../undo/undoTypes';
import type { ListOrder } from '../../refactoring/renameInstVarPanelHtml';
import {
  changeNewSource,
  joinPart,
  type ApplyDeps,
  type Proposal,
  type ProposedChange,
} from '../proposedChanges';
import { notifyUndoable } from '../../undo/undoableToast';
import { UNDO_COMMAND } from '../../undo/undoUi';
import { collectInto } from '../../undo/undoStack';

const change = (selector: string, oldSource: string, newSource: string): ProposedChange => ({
  kind: 'method',
  className: 'Order',
  isMeta: false,
  dictName: 'UserGlobals',
  selector,
  category: 'accessing',
  oldSource,
  newSource,
});
const proposal: Proposal = {
  title: 'Fix rounding',
  reason: 'Totals were cut, not rounded.',
  changes: [change('total', 'total\n\t^x', 'total\n\t^x rounded'), change('tax', '', 'tax\n\t^0')],
};

/** The diff editor title bar's Apply, as registered. */
const applyFromDiff = (uri: vscode.Uri): Promise<void> =>
  (
    vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === APPLY_PROPOSED_CHANGE_COMMAND)![1] as (
      uri: vscode.Uri,
    ) => Promise<void>
  )(uri);

function lastPanel() {
  const panel = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value;
  const send = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
    m: Record<string, unknown>,
  ) => Promise<void>;
  return { panel, send };
}

describe('the proposed changes tab', () => {
  let deps: ApplyDeps;
  let panels: ProposalPanels;
  let reread: ReturnType<typeof vi.fn<(sessionId: number, p: Proposal) => Promise<Proposal>>>;
  let openRow: ReturnType<typeof vi.fn<(row: unknown) => Promise<void>>>;
  let applyAsOne: ReturnType<typeof vi.fn>;
  let sessionName: ReturnType<typeof vi.fn<(sessionId: number) => string | undefined>>;
  let afterApply: ReturnType<typeof vi.fn<ProposalPanelDeps['afterApply']>>;
  let openExample: ReturnType<typeof vi.fn<ProposalPanelDeps['openExample']>>;
  let order: ListOrder;
  const setListOrder = vi.fn();
  const showDiagram = vi.fn(async () => {});
  const applied: UndoEntry = { kind: 'group', id: 9, sessionId: 1, label: 'Apply', entries: [] };

  beforeEach(() => {
    vi.clearAllMocks();
    order = 'classes';
    (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = [];
    deps = { currentSource: vi.fn(async (c) => c.oldSource), apply: vi.fn(async () => {}) };
    reread = vi.fn(async (_sessionId: number, p: Proposal) => ({
      ...p,
      changes: p.changes.map((c) => ({
        ...c,
        oldSource: changeNewSource(c),
      })),
    }));
    openRow = vi.fn(async () => {});
    applyAsOne = vi.fn(
      async (
        _sessionId: number,
        _p: Proposal,
        _label: string,
        apply: (d: ApplyDeps) => Promise<unknown>,
      ) => ({ result: await apply(deps), undo: applied }),
    );
    sessionName = vi.fn((sessionId: number) => `Session ${sessionId} · DataCurator`);
    afterApply = vi.fn(async () => {});
    openExample = vi.fn(async () => {});
    panels = new ProposalPanels({
      applyAsOne: applyAsOne as ProposalPanelDeps['applyAsOne'],
      reread,
      sessionName,
      openRow,
      afterApply,
      openExample,
      listOrder: (inParts) => (inParts ? 'byClass' : order),
      setListOrder,
      showDiagram,
    });
    panels.register({ subscriptions: [] } as unknown as vscode.ExtensionContext);
  });

  it("draws the refactorings' preview: the title, the reason, a card per change with Open diff", () => {
    const html = proposalHtml(proposal);

    expect(html).toContain('Fix rounding');
    expect(html).toContain('Totals were cut, not rounded.');
    expect(html.match(/<li class="change"/g)).toHaveLength(2);
    expect(html.match(/class="open-diff/g)).toHaveLength(2);
    expect(html).toContain('new method');
  });

  it('offers Tick all and Untick all when there are several changes to choose among, and not for one', () => {
    const one: Proposal = { ...proposal, changes: proposal.changes.slice(0, 1) };

    const several = proposalHtml(proposal);
    const single = proposalHtml(one);

    expect(several).toContain('id="tickAll"');
    expect(several).toContain('id="untickAll"');
    expect(single).not.toContain('id="untickAll"');
    expect(single).not.toContain('id="tickAll"');
  });

  it('draws the classes of this proposal with those of the others open from its session', async () => {
    const other = { ...proposal, title: 'Part 2' };
    panels.show(other, 1);
    panels.show({ ...proposal, title: 'Another session' }, 2);
    panels.show({ ...proposal, title: 'Closed' }, 1);
    lastPanel().panel.dispose();
    panels.show(proposal, 1);

    await lastPanel().send({ command: 'diagram' });

    expect(showDiagram).toHaveBeenCalledWith(1, proposal, [other]);
  });

  it('offers the class diagram for changes to a single class, which other tabs may relate to more', () => {
    expect(proposalHtml(proposal)).toContain('id="diagram"');
  });

  it('says why it cannot draw the classes once the session has logged out', async () => {
    panels.show(proposal, 1);
    sessionName.mockReturnValue(undefined);

    await lastPanel().send({ command: 'diagram' });

    expect(showDiagram).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(proposalSessionGone(1));
  });

  it('lists changes the way last chosen, in every tab opened after', async () => {
    const two = {
      ...proposal,
      changes: [...proposal.changes, { ...proposal.changes[0], className: 'Line' }],
    };
    panels.show(two, 1);
    const first = lastPanel().panel.webview.html;
    await lastPanel().send({ command: 'order', order: 'byClass' });
    order = 'byClass';
    panels.show({ ...two, title: 'Next' }, 1);

    expect(setListOrder).toHaveBeenCalledWith(false, 'byClass');
    expect(first).toContain('data-order="byClass" aria-pressed="false"');
    expect(lastPanel().panel.webview.html).toContain('data-order="byClass" aria-pressed="true"');
  });

  it("goes to a class's changes in the open tab, or in a new one when it was closed", async () => {
    panels.show(proposal, 1);
    const { panel } = lastPanel();

    const open = await panels.showClass('Fix rounding', 'Order');
    panel.dispose();
    const closed = await panels.showClass('Fix rounding', 'Order');

    expect([open, closed]).toEqual([true, true]);
    expect(panel.webview.postMessage).toHaveBeenCalledWith({ command: 'goTo', className: 'Order' });
    expect(lastPanel().panel === panel).toBe(false);
    expect(lastPanel().panel.webview.html).toContain('data-go-to="Order"');
    expect(await panels.showClass('Never made', 'Order')).toBe(false);
  });

  it('offers neither Tick all nor Untick all once all but one change is applied', () => {
    const appliedOne = new Map([[0, { before: 'total\n\t^x', after: 'total\n\t^x rounded' }]]);

    const html = proposalHtml(proposal, appliedOne);

    expect(html).not.toContain('id="untickAll"');
    expect(html).not.toContain('id="tickAll"');
  });

  it('tells the user a change opens its diff where it is, besides the button for a new tab', () => {
    const html = proposalHtml(proposal);

    expect(html).toContain('Click a change to see its diff here, or its name to open it.');
    expect(html).toContain('Open diff in new tab');
  });

  it("opens a change's method as the stone has it, and nothing for one not there yet", async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();

    await send({ command: 'open', id: '0' });
    await send({ command: 'open', id: '1' });

    expect(openRow).toHaveBeenCalledTimes(1);
    expect(openRow).toHaveBeenCalledWith({
      cells: [],
      opens: {
        kind: 'method',
        method: {
          dictName: 'UserGlobals',
          className: 'Order',
          isMeta: false,
          selector: 'total',
          category: 'accessing',
          environmentId: 0,
        },
      },
    });
  });

  it('applies the ticked changes and closes the tab once nothing is left to apply', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(
      vi.mocked(deps.apply).mock.calls.map(([c]) => (c as { selector: string }).selector),
    ).toEqual(['total', 'tax']);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Applied all 2 changes.',
      'Undo',
    );
    expect(panel.dispose).toHaveBeenCalled();
    expect(panel.webview.html.match(/[a-z ]+: applied/g)).toEqual([
      'changed: applied',
      'new method: applied',
    ]);
    expect(panel.webview.html).not.toContain('class="sel"');
    expect(panel.webview.html).toContain('Everything here is in the stone.');
  });

  describe('a proposal with an example', () => {
    const withExample: Proposal = {
      ...proposal,
      example: { className: 'Order', code: 'Order new total' },
    };

    it('stays open once everything is applied, offering its example rather than opening it', async () => {
      panels.show(withExample, 1);
      const { panel, send } = lastPanel();

      await send({ command: 'apply', ids: ['0', '1'] });

      expect(panel.dispose).not.toHaveBeenCalled();
      expect(panel.webview.html).toContain('id="example"');
      expect(openExample).not.toHaveBeenCalled();
    });

    it('comes back to the front once Apply has shown what it created, to offer the example', async () => {
      panels.show(withExample, 1);
      const { panel, send } = lastPanel();
      const seen: string[] = [];
      afterApply.mockImplementationOnce(async () => void seen.push('shown what Apply created'));
      vi.mocked(panel.reveal).mockImplementation(() => void seen.push('tab to the front'));

      await send({ command: 'apply', ids: ['0', '1'] });

      expect(seen).toEqual(['shown what Apply created', 'tab to the front']);
    });

    it('opens the example in its session when asked', async () => {
      panels.show(withExample, 1);
      const { send } = lastPanel();
      await send({ command: 'apply', ids: ['0', '1'] });

      await send({ command: 'example' });

      expect(openExample).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ title: 'Fix rounding' }),
      );
    });

    it('does not offer the example while some changes are not applied', async () => {
      panels.show(withExample, 1);
      const { panel, send } = lastPanel();
      reread.mockImplementationOnce(firstApplied);

      await send({ command: 'apply', ids: ['0'] });

      expect(panel.webview.html).not.toContain('id="example"');
    });
  });

  /** The stone after applying only the first change. */
  const firstApplied = async (_sessionId: number, p: Proposal) => ({
    ...p,
    changes: p.changes.map((c, i) => (i === 0 ? { ...c, oldSource: changeNewSource(c) } : c)),
  });

  it('leaves a tab it closed in the back once Apply has shown what it created', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    vi.mocked(panel.reveal).mockClear();

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(panel.reveal).not.toHaveBeenCalled();
  });

  it('keeps the tab after applying some of the changes, for the rest', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(firstApplied);

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.dispose).not.toHaveBeenCalled();
    expect(panel.webview.html).toContain('changed: applied');
  });

  it('says everything is in the stone once all is applied, even where the stone words it differently', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(async (_sessionId: number, p: Proposal) => ({
      ...p,
      changes: p.changes.map((c) => ({
        ...c,
        oldSource: `${c.kind === 'method' ? c.newSource : ''} `,
      })),
    }));

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(panel.webview.html).toContain('Everything here is in the stone.');
  });

  it('hands what Apply applied, and in which session, to what Jasper shows afterwards', async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();

    await send({ command: 'apply', ids: ['1'] });

    expect(afterApply).toHaveBeenCalledWith(1, proposal, [proposal.changes[1]]);
  });

  it('records Apply as one undo entry named after the proposal', async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(applyAsOne).toHaveBeenCalledTimes(1);
    expect(applyAsOne.mock.calls[0][2]).toBe('Apply "Fix rounding"');
  });

  it('applies to the session the proposal was read from, whichever session is selected', async () => {
    panels.show(proposal, 2);
    const { send } = lastPanel();

    await send({ command: 'apply', ids: ['0'] });

    expect(applyAsOne.mock.calls[0][0]).toBe(2);
    expect(reread.mock.calls.map(([sessionId]) => sessionId)).toEqual([2]);
  });

  it('names the session its changes were read from, and says when it has logged out', async () => {
    panels.show(proposal, 2);
    const { panel } = lastPanel();
    const shown = panel.webview.html;
    sessionName.mockReturnValue(undefined);

    panels.show(proposal, 2);

    expect(shown).toContain('From Session 2 · DataCurator');
    expect(panel.webview.html).toContain('Its session has logged out');
  });

  it('reads again only the tabs of the session an abort moved, and none whose session is gone', async () => {
    panels.show(proposal, 1);
    panels.show({ ...proposal, title: 'Add fees' }, 2);
    panels.show({ ...proposal, title: 'Old one' }, 3);
    sessionName.mockImplementation((id) => (id === 3 ? undefined : `Session ${id}`));

    await panels.refresh(2);
    await panels.refresh();

    expect(reread.mock.calls.map(([sessionId, p]) => [sessionId, p.title])).toEqual([
      [2, 'Add fees'],
      [1, 'Fix rounding'],
      [2, 'Add fees'],
    ]);
  });

  it('refuses Apply once the session the changes were read from has logged out, and says why', async () => {
    panels.show(proposal, 2);
    const { panel, send } = lastPanel();
    sessionName.mockReturnValue(undefined);
    panel.webview.html = '';

    await send({ command: 'apply', ids: ['0'] });

    expect(applyAsOne).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(proposalSessionGone(2));
    expect(panel.webview.html).toContain('Its session has logged out');
  });

  it('does not start Apply from a diff editor while the tab is still applying', async () => {
    let finish!: () => void;
    deps.apply = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    panels.show(proposal, 1);
    const { send } = lastPanel();
    await send({ command: 'openDiff', id: '1' });
    const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;
    const applyFromDiff = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === APPLY_PROPOSED_CHANGE_COMMAND)![1] as (
      uri: vscode.Uri,
    ) => Promise<void>;
    const first = send({ command: 'apply', ids: ['0'] });
    await vi.waitFor(() => expect(deps.apply).toHaveBeenCalled());

    await applyFromDiff(right);
    finish();
    await first;

    expect(applyAsOne).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.apply).mock.calls.map(([c]) => c)).toEqual([proposal.changes[0]]);
  });

  it('treats the same proposal read from another session as new: nothing applied, and Apply goes there', async () => {
    panels.show(proposal, 1);
    await lastPanel().send({ command: 'apply', ids: ['0'] });

    panels.show(proposal, 2);
    const { panel, send } = lastPanel();
    const shown = panel.webview.html;
    await send({ command: 'apply', ids: ['1'] });

    expect(shown).not.toContain(': applied');
    expect(shown).toContain('From Session 2');
    expect(applyAsOne.mock.calls.map(([sessionId]) => sessionId)).toEqual([1, 2]);
  });

  it('does not start a second Apply of a proposal while the first runs, and says so', async () => {
    let finish!: () => void;
    deps.apply = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    panels.show(proposal, 1);
    const { send } = lastPanel();
    const first = send({ command: 'apply', ids: ['0'] });
    await vi.waitFor(() => expect(deps.apply).toHaveBeenCalled());

    await send({ command: 'apply', ids: ['1'] });
    finish();
    await first;

    expect(applyAsOne).toHaveBeenCalledTimes(1);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      '"Fix rounding" is still being applied. Try again once it has finished.',
    );
  });

  it('marks nothing applied in a proposal revised under the same title while Apply ran', async () => {
    const revised: Proposal = {
      ...proposal,
      changes: [change('fee', '', 'fee\n\t^1'), change('rate', '', 'rate\n\t^2')],
    };
    deps.apply = vi.fn(async () => panels.show(revised, 1));
    reread.mockImplementation(async (_sessionId: number, p: Proposal) => p);
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).not.toContain(': applied');
  });

  it("holds back the saves' own notices while applying, and its one notice offers the Undo", async () => {
    deps.apply = vi.fn(async () => {
      collectInto({ sessionId: 1, entries: [] }, () =>
        notifyUndoable('Compiled method Order>>#tax', undefined),
      );
    });
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Undo' as never);
    panels.show(proposal, 1);
    const { send } = lastPanel();

    await send({ command: 'apply', ids: ['1'] });

    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(UNDO_COMMAND),
    );
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls).toEqual([
      ['Applied the change.', 'Undo'],
    ]);
  });

  it('marks what was applied, and says how it went, before the stone is read again', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(() => new Promise<Proposal>(() => {}));

    void send({ command: 'apply', ids: ['0'] });

    await vi.waitFor(() => expect(panel.webview.html).toContain('changed: applied'));
    expect(panel.webview.html).toContain('Applied the change.');
  });

  it('tells the tab which change Apply is on while it runs', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(vi.mocked(panel.webview.postMessage).mock.calls.map(([m]: unknown[]) => m)).toEqual([
      { command: 'applying', step: 1, total: 2, name: 'Order>>total' },
      { command: 'applying', step: 2, total: 2, name: 'Order>>tax' },
    ]);
  });

  it('keeps saying how the last Apply went on a tab left open', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(firstApplied);

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).toContain('Applied the change.');
  });

  it('stops saying how Apply went once an undo or abort reads the tab again', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(firstApplied);
    await send({ command: 'apply', ids: ['0'] });
    reread.mockImplementationOnce(async (_sessionId: number, p: Proposal) => p);

    await panels.refresh();

    expect(panel.webview.html).not.toContain('Applied the change.');
  });

  it('stops saying how Apply went when the proposal is shown again', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(firstApplied);
    await send({ command: 'apply', ids: ['0'] });

    panels.show(proposal, 1);

    expect(panel.webview.html).not.toContain('Applied the change.');
  });

  it('redraws the tab after Apply even when the stone cannot be read again, and says so', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockRejectedValueOnce(new Error('busy'));

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).toContain('changed: applied');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Could not read the changes again from the stone: busy',
    );
  });

  const tickedIn = (html: string): string[] =>
    [...html.matchAll(/<li class="change[^"]*" data-id="(\d+)"[\s\S]*?class="sel"( checked)?/g)]
      .filter((m) => m[2])
      .map((m) => m[1]);

  it('keeps a change the user unticked unticked when the tab is drawn again, as after an abort', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    await send({ command: 'ticks', ids: ['1'] });
    reread.mockImplementationOnce(async (_sessionId: number, p: Proposal) => p);

    await panels.refresh();

    expect(tickedIn(panel.webview.html)).toEqual(['0']);
  });

  it('ticks every change of a different proposal shown under the same title', async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();
    await send({ command: 'ticks', ids: ['0', '1'] });

    panels.show({ ...proposal, changes: [...proposal.changes, change('fee', '', 'fee\n\t^1')] }, 1);

    expect(tickedIn(lastPanel().panel.webview.html)).toEqual(['0', '1', '2']);
  });

  it('offers changes to apply again once an abort took them back, in a tab left open', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(firstApplied);
    await send({ command: 'apply', ids: ['0'] });
    reread.mockImplementationOnce(async (_sessionId: number, p: Proposal) => ({
      ...p,
      changes: proposal.changes,
    }));

    await panels.refresh();

    expect(panel.webview.html).not.toContain(': applied');
    expect(panel.webview.html.match(/class="sel"/g)).toHaveLength(2);
  });

  it('offers changes to apply again when the answer is shown again after an abort', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });
    panel.dispose();

    panels.show(proposal, 1);

    expect(lastPanel().panel.webview.html).not.toContain(': applied');
  });

  it('shows what was applied again when the answer is shown again after its tab was closed', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });
    panel.dispose();

    panels.show(await reread(1, proposal), 1);

    const html = lastPanel().panel.webview.html;
    expect(html).toContain('changed: applied');
    expect(html).toContain('^x rounded');
  });

  it('forgets what was applied when a different proposal comes under the same title', async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });

    panels.show(
      { ...proposal, changes: [change('total', 'total\n\t^x rounded', 'total\n\t^y')] },
      1,
    );

    expect(lastPanel().panel.webview.html).not.toContain(': applied');
    expect(lastPanel().panel.webview.html).not.toContain('class="done-mark"');
  });

  describe('for a proposal that comes in parts', () => {
    const part = (number: number, changes: ProposedChange[], earlier?: Proposal) =>
      joinPart(earlier, { title: 'Model', changes }, { number, of: 3, name: `share ${number}` });
    const first = part(1, proposal.changes);
    const second = part(2, [change('fee', '', 'fee\n\t^1')], first);
    const third = part(3, [change('rate', '', 'rate\n\t^2')], second);

    it('is one tab, with one Apply for every part', async () => {
      panels.show(first, 1);
      panels.show(second, 1);
      panels.show(third, 1);
      const { panel, send } = lastPanel();

      await send({ command: 'apply', ids: ['0', '1', '2', '3'] });

      expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1);
      expect(panel.webview.html).toContain('3 parts, 4 changes');
      expect(applyAsOne).toHaveBeenCalledTimes(1);
      expect(deps.apply).toHaveBeenCalledTimes(4);
    });

    it('says which parts did not come, until they do', () => {
      const partial = proposalHtml(second);
      const whole = proposalHtml(third);

      expect(partial).toContain('2 of 3 parts, 3 changes');
      expect(partial).toContain('part 3 of 3 did not come');
      expect(whole).not.toContain('did not come');
    });

    it('stays open after an Apply of all it has while parts are missing', async () => {
      panels.show(first, 1);
      const { panel, send } = lastPanel();

      await send({ command: 'apply', ids: ['0', '1'] });

      expect(panel.dispose).not.toHaveBeenCalled();
    });

    it('keeps what the user unticked, applied and edited when another part comes', async () => {
      panels.show(first, 1);
      const { panel, send } = lastPanel();
      await send({ command: 'openDiff', id: '1' });
      const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;
      panels.writeFile(right, new TextEncoder().encode('tax\n\t^7'));
      await send({ command: 'ticks', ids: ['1'] });
      reread.mockImplementationOnce(firstApplied);
      await send({ command: 'apply', ids: ['0'] });

      const now = await firstApplied(1, first);
      panels.show(part(2, [change('fee', '', 'fee\n\t^1')], now), 1);

      expect(panel.webview.html).toContain('changed: applied');
      expect(tickedIn(panel.webview.html)).toEqual(['2']);
      expect(new TextDecoder().decode(panels.readFile(right))).toBe('tax\n\t^7');
    });

    it('opens listed by class, and remembers another choice for proposals in parts alone', async () => {
      panels.show(first, 1);
      const { panel, send } = lastPanel();

      await send({ command: 'order', order: 'byPart' });

      expect(panel.webview.html).toContain('data-order="byClass" aria-pressed="true"');
      expect(setListOrder).toHaveBeenCalledWith(true, 'byPart');
    });
  });

  it('gives an open diff the new text when a proposal is revised under the same title', async () => {
    panels.show(proposal, 1);
    await lastPanel().send({ command: 'openDiff', id: '0' });
    const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;

    panels.show(
      {
        ...proposal,
        changes: [
          change('total', 'total\n\t^x', 'total\n\t^x roundTo: 1/100'),
          proposal.changes[1],
        ],
      },
      1,
    );

    expect(new TextDecoder().decode(panels.readFile(right))).toBe('total\n\t^x roundTo: 1/100');
  });

  it('draws the tab again when Apply cannot start, so Apply can be pressed once that is put right', async () => {
    applyAsOne.mockRejectedValueOnce(new Error('Session 1 has logged out.'));
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    panel.webview.html = '';

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).toContain('Apply');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('Session 1 has logged out.');
  });

  it('shows what Apply applied even when the tab was read again while it ran', async () => {
    panels.show(proposal, 1);
    const { panel, send } = lastPanel();
    deps.apply = vi.fn(async () => {
      await panels.refresh();
    });

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).toContain('changed: applied');
  });

  it('opens a change in the diff editor, the stone on the left and the proposal on the right', async () => {
    panels.show(proposal, 1);

    await lastPanel().send({ command: 'openDiff', id: '0' });

    const [command, left, right, title] = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.at(-1)!;
    expect(command).toBe('vscode.diff');
    expect(new TextDecoder().decode(panels.readFile(left as vscode.Uri))).toBe('total\n\t^x');
    expect(new TextDecoder().decode(panels.readFile(right as vscode.Uri))).toBe(
      'total\n\t^x rounded',
    );
    expect(title).toBe('Order>>total: in the stone ⇄ proposed');
  });

  it("applies one change from its diff editor's title bar, with the text as edited there", async () => {
    panels.show(proposal, 1);
    await lastPanel().send({ command: 'openDiff', id: '0' });
    const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;
    (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = [
      { uri: right, getText: () => 'total\n\t^x roundTo: 0.01' },
    ];
    const apply = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === APPLY_PROPOSED_CHANGE_COMMAND)![1] as (
      uri: vscode.Uri,
    ) => Promise<void>;

    await apply(right);

    expect(vi.mocked(deps.apply).mock.calls).toEqual([
      [proposal.changes[0], 'total\n\t^x roundTo: 0.01'],
    ]);
  });

  it('does not apply again from a diff a change the stone already has as shown, and says so', async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });
    await send({ command: 'openDiff', id: '0' });
    const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;

    await applyFromDiff(right);

    expect(applyAsOne).toHaveBeenCalledTimes(1);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Order>>total is already in the stone as shown.',
    );
  });

  it('applies the text the user saved in a diff editor since closed', async () => {
    panels.show(proposal, 1);
    const { send } = lastPanel();
    await send({ command: 'openDiff', id: '0' });
    const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;
    panels.writeFile(right, new TextEncoder().encode('total\n\t^x roundTo: 0.01'));

    await send({ command: 'apply', ids: ['0'] });

    expect(vi.mocked(deps.apply).mock.calls).toEqual([
      [proposal.changes[0], 'total\n\t^x roundTo: 0.01'],
    ]);
  });

  it("keeps the stone's side of a diff read-only", () => {
    const uri = vscode.Uri.parse('jasper-proposal:/Fix%20rounding/0/current/Order.st');

    expect(() => panels.writeFile(uri, new Uint8Array())).toThrow();
  });
});
