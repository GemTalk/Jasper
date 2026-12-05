import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { readPreviewPanelScript } from '../webviewAssets';
import { renderPreviewCard, renderPreviewPage } from '../refactoring/renameInstVarPanelHtml';
import {
  ApplyDeps,
  ApplyOutcome,
  Proposal,
  applyChanges,
  changeName,
  changeNewSource,
  outcomeText,
  proposalCards,
} from './proposedChanges';

const panelJs = readPreviewPanelScript('renameInstVarPanelView.js', 'refactoring');

/** The scheme of a proposed change's two sides in the diff editor. */
export const PROPOSAL_SCHEME = 'jasper-proposal';

/** Applies a change from its diff editor's title bar. */
export const APPLY_PROPOSED_CHANGE_COMMAND = 'jasper.applyProposedChange';

export interface ProposalPanelDeps {
  /** How to read and apply changes on the selected session; throws when none is logged in. */
  applyDeps(): ApplyDeps;
  /** The proposal again, each change against the stone's source now. */
  reread(p: Proposal): Promise<Proposal>;
}

interface OpenProposal {
  proposal: Proposal;
  panel?: vscode.WebviewPanel;
}

/**
 * The Jasper Assistant's proposed changes, each proposal in a tab drawn like a refactoring's
 * preview: a card per change with its diff, a tick box, and Apply for the ticked ones. A change
 * opens in VS Code's diff editor too, where its proposed side can be edited and applied alone.
 */
export class ProposalPanels implements vscode.FileSystemProvider {
  private readonly open = new Map<string, OpenProposal>();
  private readonly docs = new Map<string, Uint8Array>();
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;

  constructor(private readonly deps: ProposalPanelDeps) {}

  register(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
      vscode.workspace.registerFileSystemProvider(PROPOSAL_SCHEME, this),
      vscode.commands.registerCommand(APPLY_PROPOSED_CHANGE_COMMAND, (uri?: vscode.Uri) =>
        this.applyFromDiff(uri ?? vscode.window.activeTextEditor?.document.uri),
      ),
    );
  }

  /** Show `proposal` in its tab, a tab already open under its title showing it instead. */
  show(proposal: Proposal): void {
    const entry = this.open.get(proposal.title) ?? { proposal };
    entry.proposal = proposal;
    this.open.set(proposal.title, entry);
    if (!entry.panel) {
      const panel = vscode.window.createWebviewPanel(
        'jasperProposal',
        proposal.title,
        { viewColumn: vscode.ViewColumn.One, preserveFocus: true },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
      );
      entry.panel = panel;
      panel.webview.onDidReceiveMessage((m: { command: string; ids?: string[]; id?: string }) =>
        this.onMessage(entry, m),
      );
      panel.onDidDispose(() => {
        entry.panel = undefined;
      });
    }
    entry.panel.webview.html = proposalHtml(proposal);
    entry.panel.reveal(undefined, true);
  }

  /** Bring the proposal titled `title` to the front; false when its tab is closed. */
  reveal(title: string): boolean {
    const panel = this.open.get(title)?.panel;
    panel?.reveal(undefined, true);
    return !!panel;
  }

  private async onMessage(
    entry: OpenProposal,
    m: { command: string; ids?: string[]; id?: string },
  ): Promise<void> {
    try {
      if (m.command === 'cancel') entry.panel?.dispose();
      else if (m.command === 'openDiff') await this.openDiff(entry.proposal, Number(m.id));
      else if (m.command === 'apply') await this.apply(entry, (m.ids ?? []).map(Number));
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
  }

  private async apply(entry: OpenProposal, ids: number[]): Promise<void> {
    const outcome = await applyChanges(
      entry.proposal,
      ids,
      this.deps.applyDeps(),
      this.edited(entry),
    );
    await this.after(entry, outcome);
  }

  /** The proposed side of each change the user edited in its diff editor, unsaved edits too. */
  private edited(entry: OpenProposal): Map<number, string> {
    const texts = new Map<number, string>();
    entry.proposal.changes.forEach((c, i) => {
      const uri = this.uriOf(entry.proposal, i, 'proposed');
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      if (open && open.getText() !== changeNewSource(c)) texts.set(i, open.getText());
    });
    return texts;
  }

  /** Say how it went; show what is left against the stone as it is now, or close when nothing is. */
  private async after(entry: OpenProposal, outcome: ApplyOutcome): Promise<void> {
    const text = outcomeText(outcome);
    if (outcome.failed) void vscode.window.showErrorMessage(text);
    else void vscode.window.showInformationMessage(text);
    entry.proposal = await this.deps.reread(entry.proposal);
    if (proposalCards(entry.proposal).length === 0) entry.panel?.dispose();
    else if (entry.panel) entry.panel.webview.html = proposalHtml(entry.proposal);
  }

  private async openDiff(p: Proposal, at: number): Promise<void> {
    const c = p.changes[at];
    if (!c) return;
    const before = this.uriOf(p, at, 'current');
    const after = this.uriOf(p, at, 'proposed');
    this.docs.set(before.toString(), new TextEncoder().encode(c.oldSource));
    if (!this.docs.has(after.toString())) {
      this.docs.set(after.toString(), new TextEncoder().encode(changeNewSource(c)));
    }
    await vscode.commands.executeCommand(
      'vscode.diff',
      before,
      after,
      `${changeName(c)}: in the stone ⇄ proposed`,
      { preview: false },
    );
  }

  private async applyFromDiff(uri: vscode.Uri | undefined): Promise<void> {
    const found = uri && this.changeAt(uri);
    if (!found) {
      void vscode.window.showErrorMessage('This is not a change the Jasper Assistant proposed.');
      return;
    }
    const { entry, at } = found;
    const outcome = await applyChanges(
      entry.proposal,
      [at],
      this.deps.applyDeps(),
      this.edited(entry),
    );
    await this.after(entry, outcome);
  }

  private uriOf(p: Proposal, at: number, side: 'current' | 'proposed'): vscode.Uri {
    const name = changeName(p.changes[at]).replace(/[\\/:*?"<>|]+/g, '-');
    return vscode.Uri.from({
      scheme: PROPOSAL_SCHEME,
      path: `/${encodeURIComponent(p.title)}/${at}/${side}/${name}.st`,
    });
  }

  private changeAt(uri: vscode.Uri): { entry: OpenProposal; at: number } | undefined {
    const [, title, at] = uri.path.split('/');
    const entry = this.open.get(decodeURIComponent(title ?? ''));
    const index = Number(at);
    return entry && entry.proposal.changes[index] ? { entry, at: index } : undefined;
  }

  // The diff editor's two sides live here, in memory: the stone's side as it was read, and the
  // proposed side, which the user may edit before applying it.
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }
  stat(uri: vscode.Uri): vscode.FileStat {
    const data = this.docs.get(uri.toString());
    if (!data) throw vscode.FileSystemError.FileNotFound(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: Date.now(), size: data.length };
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(): void {}
  readFile(uri: vscode.Uri): Uint8Array {
    const data = this.docs.get(uri.toString());
    if (!data) throw vscode.FileSystemError.FileNotFound(uri);
    return data;
  }
  writeFile(uri: vscode.Uri, content: Uint8Array): void {
    if (uri.path.includes('/current/')) throw vscode.FileSystemError.NoPermissions(uri);
    this.docs.set(uri.toString(), content);
    this.changed.fire([{ type: vscode.FileChangeType.Changed, uri }]);
  }
  delete(uri: vscode.Uri): void {
    this.docs.delete(uri.toString());
  }
  rename(): void {
    throw vscode.FileSystemError.NoPermissions('Proposed changes cannot be renamed.');
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The proposal's tab: the refactorings' preview page with its title, reason and cards. */
export function proposalHtml(p: Proposal): string {
  const cards = proposalCards(p);
  return renderPreviewPage({
    pageTitle: p.title,
    headingHtml:
      escapeHtml(p.title) + (p.reason ? `<div class="reason">${escapeHtml(p.reason)}</div>` : ''),
    cardsHtml: cards.map(renderPreviewCard).join('\n'),
    count: cards.length,
    nonce: crypto.randomBytes(16).toString('hex'),
    script: panelJs,
  });
}
