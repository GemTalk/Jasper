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
import {
  changeNewSource,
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
  const applied: UndoEntry = { kind: 'group', id: 9, sessionId: 1, label: 'Apply', entries: [] };

  beforeEach(() => {
    vi.clearAllMocks();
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
    panels = new ProposalPanels({
      applyAsOne: applyAsOne as ProposalPanelDeps['applyAsOne'],
      reread,
      sessionName,
      openRow,
      afterApply,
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

  /** The stone after applying only the first change. */
  const firstApplied = async (_sessionId: number, p: Proposal) => ({
    ...p,
    changes: p.changes.map((c, i) => (i === 0 ? { ...c, oldSource: changeNewSource(c) } : c)),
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

    expect(lastPanel().panel.webview.html).not.toContain('applied');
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
