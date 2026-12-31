import * as vscode from 'vscode';
import * as queries from './browserQueries';
import { messageOf } from './messageOf';
import { SYMBOLS } from './symbolGuide/symbolGuide';
import { DoubleClickDetector } from './explorerDoubleClick';
import type { MethodPreviewViewProvider } from './explorerMethodPreview';
import type { ActiveSession } from './sessionManager';
// Types only: gemstoneExplorer imports this module, so a value import back would be a cycle.
import type { MethodItem } from './gemstoneExplorer';

// The Explorer's Methods Side by Side views: the instance and class lists, a method expanded
// in place to show its source, and the Source view beside them. The lists themselves are the
// Explorer's (MethodProvider); this holds what reads and shows a method's source there.

// The side-by-side panes, shown only while opened from the Methods pane (see
// ExplorerController.sideBySideOpen).
// They live in a Panel container of their own: a seventh Explorer pane pushes the sidebar past
// the height at which VS Code stops drawing sashes.
export const VIEW_INSTANCE_METHODS = 'gemstoneExplorerInstanceMethods';
export const VIEW_CLASS_METHODS = 'gemstoneExplorerClassMethods';

// An expanded method shows at most this many lines of its source.
const MAX_SOURCE_LINES = 200;

/** `Foo` or `Foo class`: the receiver a method of `node`'s side is defined on. */
export function sideOf(className: string, node: MethodItem): string {
  return node.isMeta ? `${className} class` : className;
}

// The address a source line carries so SourceLineDecorationProvider can colour its text: a
// tree row's text takes a colour only through a file decoration.
const SOURCE_LINE_SCHEME = 'gemstone-source-line';

// Colours the source lines under an expanded method as code, the colour VS Code gives inline
// code in hovers and Markdown, so they stand apart from the selectors around them.
export class SourceLineDecorationProvider implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== SOURCE_LINE_SCHEME) return undefined;
    return { color: new vscode.ThemeColor('textPreformat.foreground'), propagate: false };
  }
}

// A line of an expanded method's source, under the method in a side-by-side list, drawn as a
// quote: a bar down its left and its text coloured as code. Its context value avoids the
// substring "explorerMethod", so no method menu matches it.
export class MethodSourceLineItem extends vscode.TreeItem {
  constructor(
    public readonly method: MethodItem,
    index: number,
    text: string,
    asSource = true,
  ) {
    // Tabs as spaces: a tree row would otherwise show a tab as a single space.
    const line = text.replace(/\t/g, '    ');
    super(
      asSource ? `${SYMBOLS.sourceLine.glyph} ${line}` : line,
      vscode.TreeItemCollapsibleState.None,
    );
    this.id = `${method.id}:src:${index}`;
    if (asSource) {
      this.resourceUri = vscode.Uri.from({ scheme: SOURCE_LINE_SCHEME, path: `/${this.id}` });
      // Without an icon VS Code would draw a file icon for the address above.
      this.iconPath = new vscode.ThemeIcon('blank');
    }
    this.contextValue = 'explorerSourceLine';
    this.tooltip = 'Double-click to open the method for editing';
    this.command = {
      command: 'gemstone.explorer.sourceLineClicked',
      title: '',
      arguments: [this],
    };
  }

  // A row that says something about the source instead of showing a line of it.
  static message(method: MethodItem, text: string): MethodSourceLineItem {
    const row = new MethodSourceLineItem(method, -1, text, false);
    row.id = `${method.id}:src:message`;
    row.iconPath = new vscode.ThemeIcon('info');
    return row;
  }
}

/** What SideBySideSource needs from the Explorer. */
export interface SideBySideHost {
  session(): ActiveSession | undefined;
  /** The class the Explorer is on. */
  state(): { className?: string; dictIndex?: number; dictName?: string };
  /** Whether the side-by-side lists are open. */
  isOpen(): boolean;
  /** Open a method for editing, as a double-click on its row does. */
  open(node: MethodItem): unknown;
  /** The method's row as the class has it now (its category may have moved), or undefined once
   *  the method is gone. */
  current(node: MethodItem): MethodItem | undefined;
  /** Ask its list for an expanded method's source lines again. */
  reloadRow(node: MethodItem): void;
  /** How a read waits for a run holding the session, with a view's progress bar. */
  clickWait(
    viewId: string,
    withdraw: vscode.CancellationToken,
    session: ActiveSession | undefined,
  ): { wait: queries.ClickWait; done: () => void };
  environmentId: number;
}

/** Reads a method's source for its expanded rows and the Source view, once for both. */
export class SideBySideSource implements vscode.Disposable {
  // Sources read, by session, class and method. Dropped on Refresh, after a save and after a
  // refactoring, so an expanded method then shows what is on the stone.
  private reads = new Map<string, Promise<string>>();
  // Never cancelled: a source read is shared and kept, so no one click may take it back.
  private readonly readsKept = new vscode.CancellationTokenSource();

  // The Source view, once registered, and the method it shows.
  private preview?: MethodPreviewViewProvider;
  private previewed?: { node: MethodItem; key: string };
  // Counts what the view was asked to show, so a slower read can't replace a newer one.
  private previews = 0;

  // Expanded methods whose source could not be read. VS Code keeps a row's children until its
  // list asks again, so showing one of these again has to ask.
  private readonly failedRows = new Set<string>();

  // Double-clicking a source line opens its method; a single click does nothing.
  private readonly lineClicks = new DoubleClickDetector(500);

  constructor(private readonly host: SideBySideHost) {}

  forget(): void {
    this.reads.clear();
    // The Source view reads its method again too.
    if (this.previewed && this.stillShown(this.previewed)) this.show(this.previewed.node);
  }

  // The rows under an expanded method: its source, a line a row. A long method shows its first
  // lines and says how many more there are; a source that cannot be read says why.
  async methodSourceLines(node: MethodItem): Promise<MethodSourceLineItem[]> {
    const key = this.keyOf(node);
    if (key === undefined) return [];
    let source: string;
    try {
      source = await this.read(node, key);
    } catch (e) {
      if (node.id) this.failedRows.add(node.id);
      return [MethodSourceLineItem.message(node, `Could not read the source: ${messageOf(e)}`)];
    }
    if (!source)
      return [MethodSourceLineItem.message(node, 'This method is no longer in the class.')];
    return this.rows(node, source);
  }

  setPreview(preview: MethodPreviewViewProvider): void {
    this.preview = preview;
  }

  show(node: MethodItem): void {
    if (node.id && this.failedRows.delete(node.id)) this.host.reloadRow(node);
    const preview = this.preview;
    const key = this.keyOf(node);
    if (!preview || key === undefined) return;
    const turn = ++this.previews;
    const title = `${sideOf(this.host.state().className ?? '', node)}>>${node.info.selector}`;
    this.previewed = { node, key };
    preview.show({ kind: 'reading', title });
    this.read(node, key).then(
      (source) => {
        if (turn !== this.previews) return;
        preview.show(
          source
            ? { kind: 'source', title, source }
            : { kind: 'problem', title, message: 'This method is no longer in the class.' },
        );
      },
      (e: unknown) => {
        if (turn !== this.previews) return;
        preview.show({
          kind: 'problem',
          title,
          message: `Could not read the source: ${messageOf(e)}`,
        });
      },
    );
  }

  // Double-click in the Source view opens the method it shows, while the Explorer is still on
  // its class: a row builds its source address from the class shown. The row is built afresh,
  // because the address names the category and a save compiles into it: the row kept from the
  // click would put a method moved since back into its old category.
  openPreviewed(): void {
    const shown = this.previewed;
    const current = shown && this.stillShown(shown) ? this.host.current(shown.node) : undefined;
    if (current) void this.host.open(current);
  }

  // On every redraw of the lists: a method of a class the Explorer has moved off, a method
  // removed, or the lists closed, leaves the view blank rather than standing in for it.
  clearStale(): void {
    const shown = this.previewed;
    if (shown && !(this.stillShown(shown) && this.host.current(shown.node))) {
      this.previewed = undefined;
      this.previews++;
      this.preview?.show({ kind: 'empty' });
    }
  }

  handleSourceLineClick(line: MethodSourceLineItem): void {
    const { method } = line;
    if (this.lineClicks.click(`${method.isMeta}:${method.info.selector}`).completesPair)
      void this.host.open(method);
  }

  dispose(): void {
    this.readsKept.dispose();
  }

  private stillShown(shown: { node: MethodItem; key: string }): boolean {
    return this.host.isOpen() && this.keyOf(shown.node) === shown.key;
  }

  // The method's source in the Explorer's current session and class, or undefined without one.
  private keyOf(node: MethodItem): string | undefined {
    const session = this.host.session();
    const { className, dictIndex } = this.host.state();
    if (!session || className === undefined) return undefined;
    return `${session.id}:${dictIndex}:${className}:${node.isMeta}:${node.info.selector}`;
  }

  // The expanded rows and the Source view share one read per method. A failed read is not
  // kept, so asking again tries again.
  private read(node: MethodItem, key: string): Promise<string> {
    const session = this.host.session();
    const { className, dictIndex, dictName } = this.host.state();
    if (!session || className === undefined) return Promise.resolve('');
    let read = this.reads.get(key);
    if (!read) {
      const paneId = node.isMeta ? VIEW_CLASS_METHODS : VIEW_INSTANCE_METHODS;
      const waiting = this.host.clickWait(paneId, this.readsKept.token, session);
      read = queries
        .methodSource(
          session,
          className,
          node.isMeta,
          node.info.selector,
          this.host.environmentId,
          dictIndex ?? dictName,
          waiting.wait,
        )
        .finally(() => waiting.done());
      this.reads.set(key, read);
      read.catch(() => {
        if (this.reads.get(key) === read) this.reads.delete(key);
      });
    }
    return read;
  }

  private rows(node: MethodItem, source: string): MethodSourceLineItem[] {
    const lines = source.split(/\r\n|\r|\n/);
    const shown = lines
      .slice(0, MAX_SOURCE_LINES)
      .map((text, i) => new MethodSourceLineItem(node, i, text));
    if (lines.length > MAX_SOURCE_LINES) {
      shown.push(
        MethodSourceLineItem.message(
          node,
          `… ${lines.length - MAX_SOURCE_LINES} more lines; double-click to open the method`,
        ),
      );
    }
    return shown;
  }
}
