import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { readPreviewPanelScript } from '../webviewAssets';
import { SYMBOLS } from '../symbolGuide/symbolGuide';
import type { TableRow } from './answerFormats';
import { notifyUndoable, notifyUndoableFailure } from '../undo/undoableToast';
import type { UndoEntry } from '../undo/undoTypes';
import { renderPreviewCard, renderPreviewPage } from '../refactoring/renameInstVarPanelHtml';
import {
  AppliedChange,
  ApplyDeps,
  ApplyOutcome,
  Proposal,
  ProposedChange,
  applyChanges,
  changeName,
  changeNewSource,
  changeOpens,
  outcomeText,
  proposalCards,
  stillApplied,
} from './proposedChanges';

const panelJs = readPreviewPanelScript('renameInstVarPanelView.js', 'refactoring');

/** The scheme of a proposed change's two sides in the diff editor. */
export const PROPOSAL_SCHEME = 'jasper-proposal';

/** Why a proposal cannot be applied once the session it was read from has logged out. */
export function proposalSessionGone(sessionId: number): string {
  return (
    `Session ${sessionId}, which these changes were read from, has logged out. ` +
    'Ask the assistant to propose them again.'
  );
}

/** Applies a change from its diff editor's title bar. */
export const APPLY_PROPOSED_CHANGE_COMMAND = 'jasper.applyProposedChange';

export interface ProposalPanelDeps {
  /** Runs `apply` in session `sessionId` with the deps to read and apply `p`'s changes there,
   *  and makes the undo entries its changes record one, labelled `label`. Throws when that
   *  session has logged out. */
  applyAsOne<T>(
    sessionId: number,
    p: Proposal,
    label: string,
    apply: (deps: ApplyDeps) => Promise<T>,
  ): Promise<{ result: T; undo?: UndoEntry }>;
  /** The proposal again, each change against session `sessionId`'s source now. */
  reread(sessionId: number, p: Proposal): Promise<Proposal>;
  /** Session `sessionId` as the user knows it; undefined once it has logged out. */
  sessionName(sessionId: number): string | undefined;
  /** Opens a method or class as the answer's tables do. */
  openRow(row: TableRow): Promise<void>;
  /** Shows what Apply created or changed in session `sessionId` (see afterApply.ts). Told every
   *  Apply that applied anything. */
  afterApply(sessionId: number, p: Proposal, applied: ProposedChange[]): Promise<void>;
}

interface OpenProposal {
  proposal: Proposal;
  /** The session the proposal was read from: Apply and every reread go to it, never to
   *  whichever session is selected by then. */
  sessionId: number;
  /** Set while Apply runs, from the tab or a diff editor, so a second one waits its turn. */
  applying?: boolean;
  panel?: vscode.WebviewPanel;
  /** What each applied change did, by index, so its tab can still show it. */
  applied: Map<number, AppliedChange>;
  /** The changes the user unticked, by index, kept through every redraw of the tab. */
  unticked: Set<number>;
}

/** The changes a proposal makes, without the stone's side, which a reread replaces. */
function proposalKey(p: Proposal): string {
  return JSON.stringify(p.changes.map((c) => ({ ...c, oldSource: undefined })));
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

  /** Show `proposal`, read from session `sessionId`, in its tab, a tab already open under its
   *  title showing it instead. Shown again after some of it was applied, the tab still shows
   *  what those changes did. */
  show(proposal: Proposal, sessionId: number): void {
    const entry: OpenProposal = this.open.get(proposal.title) ?? {
      proposal,
      sessionId,
      applied: new Map(),
      unticked: new Set(),
    };
    // The tab's message handler holds this entry, so a different proposal under the same title
    // replaces its contents rather than the entry.
    const revised =
      proposalKey(entry.proposal) !== proposalKey(proposal) || entry.sessionId !== sessionId;
    if (revised) {
      entry.applied = new Map();
      entry.unticked = new Set();
    }
    entry.proposal = proposal;
    entry.sessionId = sessionId;
    if (revised) this.redrawDiffs(proposal);
    entry.applied = stillApplied(proposal, entry.applied);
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
    this.draw(entry);
    entry.panel.reveal(undefined, true);
  }

  private draw(entry: OpenProposal): void {
    if (entry.panel)
      entry.panel.webview.html = proposalHtml(
        entry.proposal,
        entry.applied,
        entry.unticked,
        this.deps.sessionName(entry.sessionId),
      );
  }

  /** Read the open tabs' changes again from their sessions, as after an abort or an undo, and
   *  redraw them: only those read from `sessionId` when given. A tab whose session has logged
   *  out is left as it is; its Apply says why it cannot run. */
  async refresh(sessionId?: number): Promise<void> {
    for (const entry of this.open.values()) {
      if (!entry.panel) continue;
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue;
      if (this.deps.sessionName(entry.sessionId) === undefined) continue;
      if (await this.reread(entry)) this.draw(entry);
    }
  }

  /** Read `entry`'s changes again; false, having said why, when the stone could not answer. */
  private async reread(entry: OpenProposal): Promise<boolean> {
    try {
      entry.proposal = await this.deps.reread(entry.sessionId, entry.proposal);
      entry.applied = stillApplied(entry.proposal, entry.applied);
      return true;
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Could not read the changes again from the stone: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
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
      else if (m.command === 'open') await this.openEntity(entry.proposal, Number(m.id));
      else if (m.command === 'openDiff') await this.openDiff(entry.proposal, Number(m.id));
      else if (m.command === 'ticks') entry.unticked = new Set((m.ids ?? []).map(Number));
      else if (m.command === 'apply') await this.apply(entry, (m.ids ?? []).map(Number));
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
  }

  private async apply(entry: OpenProposal, ids: number[]): Promise<void> {
    await this.applyAll(entry, ids);
  }

  /** Give the diffs open on a proposal revised under the same title its new text: left as they
   *  were, Apply would take the earlier proposal's text for an edit of the user's. */
  private redrawDiffs(p: Proposal): void {
    const changed: vscode.Uri[] = [];
    for (const key of [...this.docs.keys()]) {
      const uri = vscode.Uri.parse(key);
      const [, title, at, side] = uri.path.split('/');
      if (decodeURIComponent(title ?? '') !== p.title) continue;
      const c = p.changes[Number(at)];
      if (
        c &&
        uri.toString() ===
          this.uriOf(p, Number(at), side === 'current' ? 'current' : 'proposed').toString()
      ) {
        this.docs.set(
          key,
          new TextEncoder().encode(side === 'current' ? c.oldSource : changeNewSource(c)),
        );
      } else {
        this.docs.delete(key);
      }
      changed.push(uri);
    }
    if (changed.length)
      this.changed.fire(changed.map((uri) => ({ type: vscode.FileChangeType.Changed, uri })));
  }

  /** Apply `ids` as one action: one undo entry for all of it, and one notice offering it, the
   *  saves' own notices held back. VS Code shows three notices at a time, so one per save
   *  would bury the summary under the bell. */
  private async applyAll(entry: OpenProposal, ids: number[]): Promise<void> {
    if (entry.applying) {
      void vscode.window.showInformationMessage(
        `"${entry.proposal.title}" is still being applied. Try again once it has finished.`,
      );
      return;
    }
    // The proposal as Apply found it: an abort or an undo while it runs rereads the tab's.
    const { proposal, sessionId } = entry;
    if (this.deps.sessionName(sessionId) === undefined) {
      this.draw(entry);
      throw new Error(proposalSessionGone(sessionId));
    }
    const texts = this.edited(entry);
    entry.applying = true;
    let run;
    try {
      run = await this.deps.applyAsOne(sessionId, proposal, `Apply "${proposal.title}"`, (deps) =>
        applyChanges(proposal, ids, deps, texts),
      );
    } catch (e: unknown) {
      // The page disabled Apply on the click; drawn again, it can be pressed once the cause
      // (its session logged out, say) is put right.
      this.draw(entry);
      throw e;
    } finally {
      entry.applying = false;
    }
    await this.after(entry, proposal, sessionId, run.result, texts, run.undo);
  }

  /** The proposed side of each change the user edited in its diff editor: unsaved edits in an
   *  open one, and saved edits in one since closed, which its diff still shows. */
  private edited(entry: OpenProposal): Map<number, string> {
    const texts = new Map<number, string>();
    entry.proposal.changes.forEach((c, i) => {
      const uri = this.uriOf(entry.proposal, i, 'proposed').toString();
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
      const saved = this.docs.get(uri);
      const text = open ? open.getText() : saved && new TextDecoder().decode(saved);
      if (text !== undefined && text !== changeNewSource(c)) texts.set(i, text);
    });
    return texts;
  }

  /** Say how it went, and show the proposal against the stone as it is now, with what was
   *  applied kept for the user to look back at. */
  private async after(
    entry: OpenProposal,
    proposal: Proposal,
    sessionId: number,
    outcome: ApplyOutcome,
    texts: ReadonlyMap<number, string>,
    undo: UndoEntry | undefined,
  ): Promise<void> {
    const text = outcomeText(outcome);
    if (outcome.failed) notifyUndoableFailure(text, undo);
    else notifyUndoable(text, undo);
    // `applied` is by index into the proposal Apply started with: one revised under the same
    // title while it ran has other changes at those indexes.
    const same =
      entry.sessionId === sessionId && proposalKey(entry.proposal) === proposalKey(proposal);
    for (const c of same ? outcome.applied : []) {
      const i = proposal.changes.indexOf(c);
      entry.applied.set(i, { before: c.oldSource, after: texts.get(i) ?? changeNewSource(c) });
    }
    // Redrawn even when the reread fails, from what it knew: a page left waiting on Apply has
    // nothing to press.
    await this.reread(entry);
    this.draw(entry);
    // Done with, as a refactoring's preview is once applied. Shown again from its answer's card,
    // it still marks what was applied, and offers it again after an undo or an abort.
    if (proposalCards(entry.proposal, entry.applied).every((c) => c.done)) entry.panel?.dispose();
    if (outcome.applied.length === 0) return;
    try {
      await this.deps.afterApply(sessionId, proposal, outcome.applied);
    } catch (e: unknown) {
      void vscode.window.showWarningMessage(
        `The changes were applied, but Jasper could not show what they created: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  private async openEntity(p: Proposal, at: number): Promise<void> {
    const c = p.changes[at];
    const opens = c && changeOpens(c);
    if (opens) await this.deps.openRow({ cells: [], opens });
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
      `${changeName(c)}: in the stone ${SYMBOLS.compareWithCurrent.glyph} proposed`,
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
    const c = entry.proposal.changes[at];
    // The tab offers no Apply for a change the stone has as it would be; this diff must not either.
    if ((this.edited(entry).get(at) ?? changeNewSource(c)) === c.oldSource) {
      void vscode.window.showInformationMessage(
        `${changeName(c)} is already in the stone as shown.`,
      );
      return;
    }
    await this.applyAll(entry, [at]);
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
export function proposalHtml(
  p: Proposal,
  applied: ReadonlyMap<number, AppliedChange> = new Map(),
  unticked: ReadonlySet<number> = new Set(),
  sessionName?: string,
): string {
  const cards = proposalCards(p, applied).map((c) =>
    unticked.has(Number(c.id)) ? { ...c, unticked: true } : c,
  );
  return renderPreviewPage({
    pageTitle: p.title,
    headingHtml:
      escapeHtml(p.title) +
      (p.reason ? `<div class="reason">${escapeHtml(p.reason)}</div>` : '') +
      `<div class="reason">${sessionName ? `From ${escapeHtml(sessionName)}` : 'Its session has logged out'}</div>`,
    cardsHtml: cards.map(renderPreviewCard).join('\n'),
    count: cards.filter((c) => !c.done).length,
    tickAll: cards.filter((c) => !c.done && !c.required).length > 1,
    reportTicks: true,
    nonce: crypto.randomBytes(16).toString('hex'),
    script: panelJs,
    // By the cards, not the sources: a definition the stone rewords stays unequal once applied.
    hint: cards.some((c) => !c.done)
      ? 'Click a change to see its diff here, or its name to open it. Untick one to leave it out of Apply.'
      : 'Everything here is in the stone. Click a change to see what it changed, or its name to open it.',
  });
}
