import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { window as mockWindow } from '../../__mocks__/vscode';
import {
  CodeHighlights,
  HIGHLIGHTS_CONTEXT,
  HighlightedMethod,
  TAB_REPLACE_GRACE_MS,
} from '../codeHighlights';
import { SYMBOLS } from '../../symbolGuide/symbolGuide';

const SOURCE =
  'addAll: items\n\titems do: [:each |\n\t\tself add: each].\n\tself add: nil.\n\t^items';
const METHOD: HighlightedMethod = {
  sessionId: 1,
  dictName: 'UserGlobals',
  environmentId: 0,
  className: 'Bag',
  isMeta: false,
  selector: 'addAll:',
};
const URI = 'gemstone://1/UserGlobals/Bag/instance/adding/addAll:';

/** A document over `text` whose offsets and positions map as VS Code maps them. */
function doc(text: string, uri = URI, isDirty = false) {
  const positionAt = (offset: number) => {
    const before = text.slice(0, offset);
    const line = before.split('\n').length - 1;
    return new vscode.Position(line, offset - (before.lastIndexOf('\n') + 1));
  };
  const lines = text.split('\n');
  return {
    uri: vscode.Uri.parse(uri),
    isDirty,
    getText: () => text,
    positionAt,
    offsetAt: (p: vscode.Position) =>
      lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character,
    lineAt: (line: number) => ({
      range: { end: new vscode.Position(line, lines[line].length) },
    }),
  } as unknown as vscode.TextDocument;
}

function editorOn(d: vscode.TextDocument) {
  const editor = {
    document: d,
    setDecorations: vi.fn(),
    selection: new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0)),
    revealRange: vi.fn(),
  };
  return editor as typeof editor & vscode.TextEditor;
}

type DecorationCall = [unknown, { range: vscode.Range; renderOptions?: unknown }[]];

const KINDS = { highlights: 0, lines: 1, notes: 2 };

/** The last ranges set on `editor` with one kind of decoration, by the order the highlights
 *  make their decoration types in. */
function lastSet(editor: ReturnType<typeof editorOn>, kind: keyof typeof KINDS) {
  const types = vi.mocked(vscode.window.createTextEditorDecorationType).mock.results;
  const type = types[KINDS[kind]].value as unknown;
  const calls = (editor.setDecorations.mock.calls as DecorationCall[]).filter(([t]) => t === type);
  return calls[calls.length - 1]?.[1] ?? [];
}

function text(d: vscode.TextDocument, r: vscode.Range): string {
  return d.getText().slice(d.offsetAt(r.start), d.offsetAt(r.end));
}

/** The listener the highlights registered with `register`, a vi.fn on the mock. */
function listener<T>(register: unknown): (e: T) => void {
  const calls = vi.mocked(register as (l: (e: T) => void) => unknown).mock.calls;
  return calls[calls.length - 1][0];
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('highlighting code in a method', () => {
  it('marks every place each quote is, in an editor of the method already open', () => {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [
      { code: 'self add:' },
      { code: '^items' },
    ]);

    expect(lastSet(editor, 'highlights').map((o) => text(d, o.range))).toEqual([
      'self add:',
      'self add:',
      '^items',
    ]);
  });

  it('marks an editor of the method that opens afterwards, and moves its cursor to the first', () => {
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    const d = doc(SOURCE);
    const editor = editorOn(d);

    listener<vscode.TextEditor[]>(vscode.window.onDidChangeVisibleTextEditors)([editor]);

    expect(lastSet(editor, 'highlights').map((o) => text(d, o.range))).toEqual(['^items']);
    expect(text(d, editor.selection)).toBe('^items');
  });

  it('tints every line a highlight is on, a quote across lines included', () => {
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [
      { code: 'items do: [:each | self add: each]' },
      { code: '^items' },
    ]);

    expect(lastSet(editor, 'lines').map((o) => (o as unknown as vscode.Range).start.line)).toEqual([
      1, 2, 4,
    ]);
  });

  it('names the answer and its count above the method, with Next, Previous and Clear', () => {
    const d = doc(SOURCE);
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: 'self add:' }]);

    const lenses = highlights.provideCodeLenses(d);

    expect(lenses.map((l) => l.command?.title)).toEqual([
      `${SYMBOLS.assistantHighlightedTab.glyph} Jasper Assistant: Where addAll: adds (2 highlights)`,
      'Next',
      'Previous',
      'Clear',
    ]);
    expect(lenses.every((l) => l.range.start.line === 0)).toBe(true);
    expect(highlights.provideCodeLenses(doc(SOURCE, URI.replace('addAll:', 'add:')))).toEqual([]);
  });

  it("marks the method's tab with a badge in the highlight colour, and no other tab", () => {
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);

    const mark = highlights.provideFileDecoration(vscode.Uri.parse(URI));
    const other = highlights.provideFileDecoration(
      vscode.Uri.parse(URI.replace('addAll:', 'add:')),
    );

    expect(mark?.badge).toBe(SYMBOLS.assistantHighlightedTab.glyph);
    expect(mark?.tooltip).toContain('Where addAll: adds');
    expect(other).toBeUndefined();
  });

  it('leaves editors of other methods, and of the same method in another session, alone', () => {
    const other = editorOn(doc(SOURCE, 'gemstone://1/UserGlobals/Bag/instance/adding/add:'));
    const otherSession = editorOn(doc(SOURCE, URI.replace('//1/', '//2/')));
    vscode.window.visibleTextEditors = [other, otherSession];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [{ code: 'self add:' }]);

    expect(other.setDecorations).not.toHaveBeenCalled();
    expect(otherSession.setDecorations).not.toHaveBeenCalled();
  });

  it('leaves a class of the same name in another dictionary alone', () => {
    const otherClass = editorOn(doc(SOURCE, URI.replace('/UserGlobals/', '/Published/')));
    vscode.window.visibleTextEditors = [otherClass];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [{ code: 'self add:' }]);

    expect(otherClass.setDecorations).not.toHaveBeenCalled();
  });

  it('puts each note at the end of the last line its code is on, and on hover', () => {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [
      { code: '^items', note: 'answers the argument' },
    ]);

    const [note] = lastSet(editor, 'notes') as {
      range: vscode.Range;
      renderOptions: { after: { contentText: string } };
    }[];
    expect(note.range.start.line).toBe(4);
    expect(note.range.start.character).toBe('\t^items'.length);
    expect(note.renderOptions.after.contentText).toBe('answers the argument');
    const [mark] = lastSet(editor, 'highlights') as { hoverMessage?: vscode.MarkdownString }[];
    expect(mark.hoverMessage?.value).toContain('answers the argument');
  });

  it('shortens a long note beside the code, keeping it whole on hover', () => {
    const long = 'a note far longer than fits at the end of a line in the editor, by a long way';
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [{ code: '^items', note: long }]);

    const [note] = lastSet(editor, 'notes') as {
      renderOptions: { after: { contentText: string } };
    }[];
    expect(note.renderOptions.after.contentText.length).toBeLessThan(long.length);
    expect(note.renderOptions.after.contentText.endsWith('...')).toBe(true);
  });

  it("takes a problem out of the Problems panel when the method's highlights are cleared", () => {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    const problems = vi.mocked(vscode.languages.createDiagnosticCollection).mock.results[0]
      .value as { get(uri: vscode.Uri): vscode.Diagnostic[] | undefined };
    highlights.show(METHOD, 'Where addAll: adds', [{ code: 'self add: nil', problem: true }]);

    highlights.clear(editor);

    expect(problems.get(d.uri)).toBeUndefined();
  });

  it('lists a problem in the Problems panel, and nothing for code only worth seeing', () => {
    const d = doc(SOURCE);
    vscode.window.visibleTextEditors = [editorOn(d)];
    const highlights = new CodeHighlights();
    const problems = vi.mocked(vscode.languages.createDiagnosticCollection).mock.results[0]
      .value as { get(uri: vscode.Uri): vscode.Diagnostic[] | undefined };

    highlights.show(METHOD, 'Where addAll: adds', [
      { code: 'self add: nil', note: 'adds nil to the bag', problem: true },
      { code: '^items' },
    ]);

    const listed = problems.get(d.uri) ?? [];
    expect(listed.map((p) => [text(d, p.range), p.message])).toEqual([
      ['self add: nil', 'adds nil to the bag'],
    ]);
    expect(listed[0].severity).toBe(vscode.DiagnosticSeverity.Warning);
  });

  it('shows the title-bar buttons only while the active editor has highlights', () => {
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];
    vscode.window.activeTextEditor = editor;
    const highlights = new CodeHighlights();

    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    highlights.clear(editor);

    const contexts = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter(([cmd, key]) => cmd === 'setContext' && key === HIGHLIGHTS_CONTEXT)
      .map(([, , on]) => on);
    expect(contexts).toEqual([true, false]);
  });

  it('shows the title-bar buttons as the user moves between a tab with highlights and one without', () => {
    const editor = editorOn(doc(SOURCE));
    const other = editorOn(doc(SOURCE, URI.replace('addAll:', 'add:')));
    vscode.window.visibleTextEditors = [editor];
    vscode.window.activeTextEditor = editor;
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    const switched = listener<vscode.TextEditor | undefined>(
      vscode.window.onDidChangeActiveTextEditor,
    );

    vscode.window.activeTextEditor = other;
    switched(other);
    vscode.window.activeTextEditor = editor;
    switched(editor);

    const contexts = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter(([cmd, key]) => cmd === 'setContext' && key === HIGHLIGHTS_CONTEXT)
      .map(([, , on]) => on);
    expect(contexts).toEqual([true, false, true]);
  });
});

describe('showing an answer', () => {
  it("puts the highlights on the method in the session's editors before opening it", async () => {
    const highlights = new CodeHighlights();
    const method = {
      dictName: 'UserGlobals',
      className: 'Bag',
      isMeta: false,
      selector: 'addAll:',
      category: 'adding',
      environmentId: 0,
    };
    const d = doc(SOURCE);
    const editor = editorOn(d);
    const open = vi.fn(async () => {
      listener<vscode.TextEditor[]>(vscode.window.onDidChangeVisibleTextEditors)([editor]);
    });

    await highlights.showAnswer(
      1,
      { title: 'Where addAll: adds', method, highlights: [{ code: '^items' }] },
      open,
    );

    expect(open).toHaveBeenCalledWith(method);
    expect(lastSet(editor, 'highlights').map((o) => text(d, o.range))).toEqual(['^items']);
    expect(highlights.provideFileDecoration(vscode.Uri.parse(URI.replace('//1/', '//2/')))).toBe(
      undefined,
    );
  });

  it('tells the line above the method and the tab to redraw when highlights come and go', () => {
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    const lenses = vi.fn();
    const tabs = vi.fn();
    highlights.onDidChangeCodeLenses(lenses);
    highlights.onDidChangeFileDecorations(tabs);

    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    highlights.clear(editor);

    expect(lenses).toHaveBeenCalledTimes(2);
    expect(tabs).toHaveBeenCalledTimes(2);
  });

  it('joins two notes on one line at its end', () => {
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];

    new CodeHighlights().show(METHOD, 'Where addAll: adds', [
      { code: 'self add: nil', note: 'adds nil' },
      { code: 'nil', note: 'a literal' },
    ]);

    const notes = lastSet(editor, 'notes') as {
      renderOptions: { after: { contentText: string } };
    }[];
    expect(notes.map((n) => n.renderOptions.after.contentText)).toEqual(['adds nil; a literal']);
  });

  it('moves only the first editor of the method to the first highlight, leaving later ones where they are', () => {
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    const first = editorOn(doc(SOURCE));
    const later = editorOn(doc(SOURCE));
    const shown = listener<vscode.TextEditor[]>(vscode.window.onDidChangeVisibleTextEditors);

    shown([first]);
    shown([first, later]);

    expect(first.selection.start.line).toBe(4);
    expect(later.selection.start.line).toBe(0);
  });
});

describe('stepping through the highlights', () => {
  function shown() {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }, { code: 'self add:' }]);
    return { d, editor, highlights };
  }

  it('goes to the next one in the source after the cursor, and from the last back to the first', () => {
    const { d, editor, highlights } = shown();
    const order: string[] = [];

    for (let i = 0; i < 3; i++) {
      highlights.step(editor, true);
      order.push(`${editor.selection.start.line}:${text(d, editor.selection)}`);
    }

    expect(order).toEqual(['3:self add:', '4:^items', '2:self add:']);
  });

  it('goes to the one before the cursor, and from the first round to the last', () => {
    const { d, editor, highlights } = shown();

    highlights.step(editor, false);

    expect(text(d, editor.selection)).toBe('^items');
  });

  it('does nothing in an editor with none', () => {
    const editor = editorOn(doc(SOURCE, 'gemstone://1/UserGlobals/Bag/instance/adding/add:'));

    expect(new CodeHighlights().step(editor, true)).toBe(false);
  });
});

describe('when the highlights go', () => {
  function changeTo(d: vscode.TextDocument): void {
    listener<vscode.TextDocumentChangeEvent>(vscode.workspace.onDidChangeTextDocument)({
      document: d,
      contentChanges: [{} as vscode.TextDocumentContentChangeEvent],
      reason: undefined,
    });
  }

  function closeATab(): void {
    listener<vscode.TabChangeEvent>(vscode.window.tabGroups.onDidChangeTabs)({
      opened: [],
      changed: [],
      closed: [{} as vscode.Tab],
    });
  }

  function tabOf(uri: string): void {
    mockWindow.tabGroups.all = [
      { tabs: [{ input: new vscode.TabInputText(vscode.Uri.parse(uri)) }] },
    ];
  }

  it('goes at the first edit the user makes to the method', () => {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);

    changeTo(doc(SOURCE, URI, true));

    expect(lastSet(editor, 'highlights')).toEqual([]);
    expect(lastSet(editor, 'lines')).toEqual([]);
    expect(lastSet(editor, 'notes')).toEqual([]);
    expect(highlights.step(editor, true)).toBe(false);
    expect(highlights.provideFileDecoration(d.uri)).toBeUndefined();
    expect(highlights.provideCodeLenses(d)).toEqual([]);
  });

  it('stays when Jasper reloads the method from the stone, which leaves it unedited', () => {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);

    changeTo(d);

    expect(highlights.step(editor, true)).toBe(true);
  });

  it('moves with the code when Jasper reloads the method and its lines have shifted', () => {
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];
    new CodeHighlights().show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    const [selectorLine, ...body] = SOURCE.split('\n');
    const reloaded = doc([selectorLine, '\t"checked"', '\t"twice"', ...body].join('\n'));
    editor.document = reloaded;

    changeTo(reloaded);

    const [shown] = lastSet(editor, 'highlights');
    expect([text(reloaded, shown.range), shown.range.start.line]).toEqual(['^items', 6]);
  });

  it("stays when the Explorer's tab of the method takes the place of the one that closed", () => {
    vi.useFakeTimers();
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);

    closeATab();
    vi.advanceTimersByTime(TAB_REPLACE_GRACE_MS / 2);
    tabOf(`${URI}?dict=3`);
    vi.advanceTimersByTime(TAB_REPLACE_GRACE_MS);

    expect(highlights.step(editor, true)).toBe(true);
  });

  it('goes when no tab of the method is back shortly after the last one closed', () => {
    vi.useFakeTimers();
    const editor = editorOn(doc(SOURCE));
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);

    closeATab();
    const keptMeanwhile = highlights.step(editor, true);
    vi.advanceTimersByTime(TAB_REPLACE_GRACE_MS);

    expect(keptMeanwhile).toBe(true);
    expect(highlights.step(editor, true)).toBe(false);
  });

  it('stays while it has not been shown yet, though a tab closed', () => {
    vi.useFakeTimers();
    const highlights = new CodeHighlights();
    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);

    closeATab();
    vi.advanceTimersByTime(TAB_REPLACE_GRACE_MS);
    const editor = editorOn(doc(SOURCE));
    listener<vscode.TextEditor[]>(vscode.window.onDidChangeVisibleTextEditors)([editor]);

    expect(highlights.step(editor, true)).toBe(true);
  });

  it('a newer answer about the same method replaces the earlier highlights', () => {
    const d = doc(SOURCE);
    const editor = editorOn(d);
    vscode.window.visibleTextEditors = [editor];
    const highlights = new CodeHighlights();

    highlights.show(METHOD, 'Where addAll: adds', [{ code: '^items' }]);
    highlights.show(METHOD, 'Where addAll: adds', [{ code: 'self add: nil' }]);

    expect(lastSet(editor, 'highlights').map((o) => text(d, o.range))).toEqual(['self add: nil']);
  });
});
