/**
 * Code the Jasper Assistant points out in a method: each piece it quoted is outlined on a tinted
 * line with a bar at its left, marked in the scroll bar, its note at the end of the line and on
 * hover, and, when the assistant called it a problem, a squiggle and a row in the Problems panel.
 * So the tab reads as the assistant's and not a plain method tab, its title takes the highlight
 * colour and a badge, and a line above the method names the answer, with Next and Clear.
 *
 * The highlights belong to the method, not to one editor: the GemStone Explorer may open the
 * method again under its own form of the URI just after the assistant opens it, so every editor
 * of the method gets them. They go when the user edits the method, when its last tab closes, or
 * on Clear. Neither of the other two changes that look alike counts: Jasper reloading the method
 * from the stone (after an abort, say) changes the document without making it dirty, and the
 * Explorer's open replaces the assistant's preview tab, closing it before its own tab is there.
 */
import * as vscode from 'vscode';
import { parseUri } from '../gemstoneFileSystemProvider';
import { SYMBOLS } from '../symbolGuide/symbolGuide';
import type { MethodSearchResult } from '../queries/methodSearch';
import { CodeHighlight, Place, findPlaces } from './highlightPlaces';

/** Which method: highlights from one session's stone stay off another session's editors, and
 *  those on one class stay off a class of the same name in another dictionary. */
export interface HighlightedMethod {
  sessionId: number;
  dictName: string;
  environmentId: number;
  className: string;
  isMeta: boolean;
  selector: string;
}

/** The longest note drawn at the end of a line; the hover has it all. */
export const NOTE_BESIDE_CODE_LIMIT = 60;

function shortNote(note: string): string {
  const flat = note.replace(/\s+/g, ' ').trim();
  return flat.length <= NOTE_BESIDE_CODE_LIMIT
    ? flat
    : `${flat.slice(0, NOTE_BESIDE_CODE_LIMIT - 3).trimEnd()}...`;
}

function sameMethod(uri: vscode.Uri, m: HighlightedMethod): boolean {
  if (uri.scheme !== 'gemstone') return false;
  try {
    const p = parseUri(uri);
    return (
      p.kind === 'method' &&
      p.sessionId === m.sessionId &&
      p.dictName === m.dictName &&
      p.environmentId === m.environmentId &&
      p.className === m.className &&
      p.isMeta === m.isMeta &&
      p.selector === m.selector
    );
  } catch {
    return false;
  }
}

function methodId(m: HighlightedMethod): string {
  return [m.sessionId, m.dictName, m.environmentId, m.className, m.isMeta, m.selector].join('|');
}

interface Shown {
  method: HighlightedMethod;
  /** The answer's title, named above the method. */
  title: string;
  highlights: readonly CodeHighlight[];
  /** The first editor to show them moves to the first one; later ones are left where they are. */
  revealPending: boolean;
  /** Whether an editor has shown them: until then, no tab of the method is not yet a closed one. */
  seen: boolean;
}

/** How long after a tab of the method closes another may take its place, as the Explorer's does. */
export const TAB_REPLACE_GRACE_MS = 1000;

/** The context key that shows Next, Previous and Clear in an editor with highlights. */
export const HIGHLIGHTS_CONTEXT = 'jasper.assistantHighlightsInEditor';

/** The colours package.json contributes, so a theme can change them. */
const BORDER = SYMBOLS.assistantHighlightedTab.color;
export const LINE_BACKGROUND = 'jasper.assistantHighlight.lineBackground';

export class CodeHighlights
  implements vscode.Disposable, vscode.CodeLensProvider, vscode.FileDecorationProvider
{
  private readonly shown = new Map<string, Shown>();
  private readonly highlight = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor(SYMBOLS.assistantHighlight.color),
    border: '1px solid',
    borderColor: new vscode.ThemeColor(BORDER),
    borderRadius: '2px',
    overviewRulerColor: new vscode.ThemeColor(BORDER),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  private readonly line = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor(LINE_BACKGROUND),
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
    borderColor: new vscode.ThemeColor(BORDER),
  });
  private readonly note = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor(SYMBOLS.assistantNote.color),
      fontStyle: 'italic',
      margin: '0 0 0 2em',
    },
  });
  private readonly problems = vscode.languages.createDiagnosticCollection('Jasper Assistant');
  private readonly listeners: vscode.Disposable[];
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private readonly tabsChanged = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this.tabsChanged.event;

  constructor() {
    this.listeners = [
      vscode.window.onDidChangeVisibleTextEditors((eds) => eds.forEach((ed) => this.apply(ed))),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length === 0) return;
        if (e.document.isDirty) {
          this.clearWhere((s) => sameMethod(e.document.uri, s.method));
          return;
        }
        // Jasper reloaded the method from the stone: its code may have moved, so find it again.
        const uri = e.document.uri.toString();
        vscode.window.visibleTextEditors
          .filter((ed) => ed.document.uri.toString() === uri)
          .forEach((ed) => this.apply(ed));
      }),
      vscode.window.tabGroups.onDidChangeTabs((e) => {
        if (e.closed.length === 0) return;
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          this.clearWhere((s) => s.seen && !this.hasTab(s.method));
        }, TAB_REPLACE_GRACE_MS);
        this.timers.add(timer);
      }),
    ];
  }

  /** Highlight `highlights` in every editor of `method`, now and as it opens, in place of any it
   *  had. The next editor of it to appear moves to the first one. */
  show(method: HighlightedMethod, title: string, highlights: readonly CodeHighlight[]): void {
    this.shown.set(methodId(method), {
      method,
      title,
      highlights,
      revealPending: true,
      seen: false,
    });
    for (const ed of vscode.window.visibleTextEditors) this.apply(ed);
    this.changed();
  }

  /** Show an answer's highlights in session `sessionId`'s editors of its method, then open the
   *  method with `open`; they are in place first, so the editor it opens gets them. */
  async showAnswer(
    sessionId: number,
    answer: { title: string; method: MethodSearchResult; highlights: readonly CodeHighlight[] },
    open: (method: MethodSearchResult) => Promise<void>,
  ): Promise<void> {
    const { method } = answer;
    this.show(
      {
        sessionId,
        dictName: method.dictName,
        environmentId: method.environmentId,
        className: method.className,
        isMeta: method.isMeta,
        selector: method.selector,
      },
      answer.title,
      answer.highlights,
    );
    await open(method);
  }

  /** Above the method's first line: what the highlights show, and Next, Previous and Clear. */
  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const entry = this.entryFor(doc);
    if (!entry) return [];
    const count = this.placesIn(doc).length;
    const top = new vscode.Range(0, 0, 0, 0);
    const lens = (title: string, command: string, tooltip?: string) =>
      new vscode.CodeLens(top, { title, command, tooltip });
    return [
      lens(
        `${SYMBOLS.assistantHighlightedTab.glyph} Jasper Assistant: ${entry.title} (${count} ${count === 1 ? 'highlight' : 'highlights'})`,
        'gemstone.assistantHighlights.next',
        'Go to the next highlight',
      ),
      lens('Next', 'gemstone.assistantHighlights.next'),
      lens('Previous', 'gemstone.assistantHighlights.previous'),
      lens('Clear', 'gemstone.assistantHighlights.clear'),
    ];
  }

  /** The tab of a method with highlights, in their colour with a badge. */
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    const entry = [...this.shown.values()].find((s) => sameMethod(uri, s.method));
    if (!entry) return undefined;
    return {
      badge: SYMBOLS.assistantHighlightedTab.glyph,
      color: new vscode.ThemeColor(BORDER),
      tooltip: `Highlighted by the Jasper Assistant: ${entry.title}`,
    };
  }

  /** Move the cursor in `editor` to the next highlight after it, or the one before; around the
   *  ends. False when the editor has none. */
  step(editor: vscode.TextEditor, forward: boolean): boolean {
    const places = this.placesIn(editor.document).map((p) => p.place);
    if (places.length === 0) return false;
    const at = editor.document.offsetAt(editor.selection.active);
    const next = forward
      ? (places.find((p) => p.start > at) ?? places[0])
      : ([...places].reverse().find((p) => p.end < at) ?? places[places.length - 1]);
    this.select(editor, next);
    return true;
  }

  /** Take the highlights off `editor`'s method. */
  clear(editor: vscode.TextEditor): void {
    this.clearWhere((s) => sameMethod(editor.document.uri, s.method));
  }

  dispose(): void {
    this.listeners.forEach((l) => l.dispose());
    this.timers.forEach((timer) => clearTimeout(timer));
    this.lensesChanged.dispose();
    this.tabsChanged.dispose();
    this.highlight.dispose();
    this.line.dispose();
    this.note.dispose();
    this.problems.dispose();
    this.shown.clear();
  }

  private entryFor(doc: vscode.TextDocument): Shown | undefined {
    for (const s of this.shown.values()) if (sameMethod(doc.uri, s.method)) return s;
    return undefined;
  }

  private placesIn(doc: vscode.TextDocument): { place: Place; h: CodeHighlight }[] {
    const entry = this.entryFor(doc);
    if (!entry) return [];
    const text = doc.getText();
    return entry.highlights
      .flatMap((h) => findPlaces(text, h.code).map((place) => ({ place, h })))
      .sort((a, b) => a.place.start - b.place.start);
  }

  private apply(editor: vscode.TextEditor): void {
    const entry = this.entryFor(editor.document);
    if (!entry) return;
    entry.seen = true;
    const doc = editor.document;
    const found = this.placesIn(doc);
    const range = (p: Place) => new vscode.Range(doc.positionAt(p.start), doc.positionAt(p.end));
    editor.setDecorations(
      this.highlight,
      found.map(({ place, h }) => ({
        range: range(place),
        ...(h.note ? { hoverMessage: new vscode.MarkdownString().appendText(h.note) } : {}),
      })),
    );
    const lines = new Set<number>();
    for (const { place } of found) {
      const last = doc.positionAt(place.end).line;
      for (let l = doc.positionAt(place.start).line; l <= last; l++) lines.add(l);
    }
    editor.setDecorations(
      this.line,
      [...lines].map((l) => new vscode.Range(l, 0, l, 0)),
    );
    // A note goes at the end of the last line its code is on, once per line.
    const noted = new Map<number, string[]>();
    for (const { place, h } of found) {
      if (!h.note) continue;
      const line = doc.positionAt(place.end).line;
      const notes = noted.get(line) ?? [];
      if (!notes.includes(h.note)) notes.push(h.note);
      noted.set(line, notes);
    }
    editor.setDecorations(
      this.note,
      [...noted].map(([line, notes]) => {
        const end = doc.lineAt(line).range.end;
        return {
          range: new vscode.Range(end, end),
          renderOptions: { after: { contentText: shortNote(notes.join('; ')) } },
        };
      }),
    );
    this.problems.set(
      doc.uri,
      found
        .filter(({ h }) => h.problem)
        .map(({ place, h }) => {
          const d = new vscode.Diagnostic(
            range(place),
            h.note ?? 'The Jasper Assistant marked this as a problem.',
            vscode.DiagnosticSeverity.Warning,
          );
          d.source = 'Jasper Assistant';
          return d;
        }),
    );
    if (entry.revealPending && found.length > 0) {
      entry.revealPending = false;
      this.select(editor, found[0].place);
    }
  }

  private select(editor: vscode.TextEditor, place: Place): void {
    const doc = editor.document;
    editor.selection = new vscode.Selection(doc.positionAt(place.start), doc.positionAt(place.end));
    editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  private hasTab(m: HighlightedMethod): boolean {
    return vscode.window.tabGroups.all.some((g) =>
      g.tabs.some((t) => t.input instanceof vscode.TabInputText && sameMethod(t.input.uri, m)),
    );
  }

  private clearWhere(test: (s: Shown) => boolean): void {
    const gone = [...this.shown].filter(([, s]) => test(s));
    if (gone.length === 0) return;
    for (const [id, s] of gone) {
      this.shown.delete(id);
      for (const ed of vscode.window.visibleTextEditors) {
        if (!sameMethod(ed.document.uri, s.method)) continue;
        ed.setDecorations(this.highlight, []);
        ed.setDecorations(this.line, []);
        ed.setDecorations(this.note, []);
      }
      this.problems.forEach((uri) => {
        if (sameMethod(uri, s.method)) this.problems.delete(uri);
      });
    }
    this.changed();
  }

  /** Redraw what depends on which methods have highlights: the buttons, the lines above the
   *  methods, and the tabs. */
  private changed(): void {
    this.updateContext();
    this.lensesChanged.fire();
    this.tabsChanged.fire(undefined);
  }

  private updateContext(): void {
    const doc = vscode.window.activeTextEditor?.document;
    const on = doc !== undefined && this.entryFor(doc) !== undefined;
    void vscode.commands.executeCommand('setContext', HIGHLIGHTS_CONTEXT, on);
  }
}
