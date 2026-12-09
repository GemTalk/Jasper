import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import {
  APPLY_PROPOSED_CHANGE_COMMAND,
  ProposalPanelDeps,
  ProposalPanels,
  proposalHtml,
} from '../proposalPanel';
import type { UndoEntry } from '../../undo/undoTypes';
import type { ApplyDeps, Proposal, ProposedChange } from '../proposedChanges';
import { notifyUndoable } from '../../undo/undoableToast';
import { UNDO_COMMAND } from '../../undo/undoUi';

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
  let reread: ReturnType<typeof vi.fn<(p: Proposal) => Promise<Proposal>>>;
  let openRow: ReturnType<typeof vi.fn<(row: unknown) => Promise<void>>>;
  let recordAsOne: ReturnType<typeof vi.fn>;
  const applied: UndoEntry = { kind: 'group', id: 9, sessionId: 1, label: 'Apply', entries: [] };

  beforeEach(() => {
    vi.clearAllMocks();
    (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = [];
    deps = { currentSource: vi.fn(async (c) => c.oldSource), apply: vi.fn(async () => {}) };
    reread = vi.fn(async (p: Proposal) => ({
      ...p,
      changes: p.changes.map((c) => ({
        ...c,
        oldSource: c.kind === 'deleteMethod' ? '' : c.newSource,
      })),
    }));
    openRow = vi.fn(async () => {});
    recordAsOne = vi.fn(async (_label: string, apply: () => Promise<unknown>) => ({
      result: await apply(),
      undo: applied,
    }));
    panels = new ProposalPanels({
      applyDeps: () => deps,
      reread,
      openRow,
      recordAsOne: recordAsOne as ProposalPanelDeps['recordAsOne'],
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
    panels.show(proposal);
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

  it('applies the ticked changes and keeps the tab, showing them applied and nothing to tick', async () => {
    panels.show(proposal);
    const { panel, send } = lastPanel();

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(
      vi.mocked(deps.apply).mock.calls.map(([c]) => (c as { selector: string }).selector),
    ).toEqual(['total', 'tax']);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Applied all 2 changes.',
      'Undo',
    );
    expect(panel.dispose).not.toHaveBeenCalled();
    expect(panel.webview.html.match(/[a-z ]+: applied/g)).toEqual([
      'changed: applied',
      'new method: applied',
    ]);
    expect(panel.webview.html).not.toContain('class="sel"');
    expect(panel.webview.html).toContain('Everything here is in the stone.');
  });

  it('says everything is in the stone once all is applied, even where the stone words it differently', async () => {
    panels.show(proposal);
    const { panel, send } = lastPanel();
    reread.mockImplementationOnce(async (p: Proposal) => ({
      ...p,
      changes: p.changes.map((c) => ({
        ...c,
        oldSource: `${c.kind === 'method' ? c.newSource : ''} `,
      })),
    }));

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(panel.webview.html).toContain('Everything here is in the stone.');
  });

  it('records Apply as one undo entry named after the proposal', async () => {
    panels.show(proposal);
    const { send } = lastPanel();

    await send({ command: 'apply', ids: ['0', '1'] });

    expect(recordAsOne).toHaveBeenCalledTimes(1);
    expect(recordAsOne.mock.calls[0][0]).toBe('Apply "Fix rounding"');
  });

  it("holds back the saves' own notices while applying, and its one notice offers the Undo", async () => {
    deps.apply = vi.fn(async () => {
      notifyUndoable('Compiled method Order>>#tax', undefined);
    });
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Undo' as never);
    panels.show(proposal);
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
    panels.show(proposal);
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
    panels.show(proposal);
    const { panel, send } = lastPanel();
    await send({ command: 'ticks', ids: ['1'] });
    reread.mockImplementationOnce(async (p: Proposal) => p);

    await panels.refresh();

    expect(tickedIn(panel.webview.html)).toEqual(['0']);
  });

  it('ticks every change of a different proposal shown under the same title', async () => {
    panels.show(proposal);
    const { send } = lastPanel();
    await send({ command: 'ticks', ids: ['0', '1'] });

    panels.show({ ...proposal, changes: [...proposal.changes, change('fee', '', 'fee\n\t^1')] });

    expect(tickedIn(lastPanel().panel.webview.html)).toEqual(['0', '1', '2']);
  });

  it('offers changes to apply again once an abort took them back, in a tab left open', async () => {
    panels.show(proposal);
    const { panel, send } = lastPanel();
    await send({ command: 'apply', ids: ['0', '1'] });
    reread.mockImplementationOnce(async (p: Proposal) => ({
      ...p,
      changes: proposal.changes,
    }));

    await panels.refresh();

    expect(panel.webview.html).not.toContain(': applied');
    expect(panel.webview.html.match(/class="sel"/g)).toHaveLength(2);
  });

  it('offers changes to apply again when the answer is shown again after an abort', async () => {
    panels.show(proposal);
    const { panel, send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });
    panel.dispose();

    panels.show(proposal);

    expect(lastPanel().panel.webview.html).not.toContain(': applied');
  });

  it('shows what was applied again when the answer is shown again after its tab was closed', async () => {
    panels.show(proposal);
    const { panel, send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });
    panel.dispose();

    panels.show(await reread(proposal));

    const html = lastPanel().panel.webview.html;
    expect(html).toContain('changed: applied');
    expect(html).toContain('^x rounded');
  });

  it('forgets what was applied when a different proposal comes under the same title', async () => {
    panels.show(proposal);
    const { send } = lastPanel();
    await send({ command: 'apply', ids: ['0'] });

    panels.show({ ...proposal, changes: [change('total', 'total\n\t^x rounded', 'total\n\t^y')] });

    expect(lastPanel().panel.webview.html).not.toContain('applied');
  });

  it('gives an open diff the new text when a proposal is revised under the same title', async () => {
    panels.show(proposal);
    await lastPanel().send({ command: 'openDiff', id: '0' });
    const right = vi.mocked(vscode.commands.executeCommand).mock.calls.at(-1)![2] as vscode.Uri;

    panels.show({
      ...proposal,
      changes: [change('total', 'total\n\t^x', 'total\n\t^x roundTo: 1/100'), proposal.changes[1]],
    });

    expect(new TextDecoder().decode(panels.readFile(right))).toBe('total\n\t^x roundTo: 1/100');
  });

  it('draws the tab again when Apply cannot start, so Apply can be pressed once that is put right', async () => {
    recordAsOne.mockRejectedValueOnce(new Error('Log in to GemStone to apply the changes.'));
    panels.show(proposal);
    const { panel, send } = lastPanel();
    panel.webview.html = '';

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).toContain('Apply');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Log in to GemStone to apply the changes.',
    );
  });

  it('shows what Apply applied even when the tab was read again while it ran', async () => {
    panels.show(proposal);
    const { panel, send } = lastPanel();
    deps.apply = vi.fn(async () => {
      await panels.refresh();
    });

    await send({ command: 'apply', ids: ['0'] });

    expect(panel.webview.html).toContain('changed: applied');
  });

  it('opens a change in the diff editor, the stone on the left and the proposal on the right', async () => {
    panels.show(proposal);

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
    panels.show(proposal);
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

  it("keeps the stone's side of a diff read-only", () => {
    const uri = vscode.Uri.parse('jasper-proposal:/Fix%20rounding/0/current/Order.st');

    expect(() => panels.writeFile(uri, new Uint8Array())).toThrow();
  });
});
