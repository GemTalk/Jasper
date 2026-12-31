/**
 * Every symbol and text style Jasper draws that isn't a plain VS Code convention, with
 * what it means. Views draw a symbol by its name here (`SYMBOLS.overridesSuperclass.glyph`,
 * `new ThemeIcon(SYMBOLS.selectedSession.icon)`), the Symbol Guide panel and
 * docs/reference/symbols.md are built from the same entries, and a test fails when
 * production code writes a symbol character itself instead of taking it from here.
 * Panel scripts, which can't import this file, get the glyphs as `JasperSymbols`
 * (see webviewSymbols.ts).
 */

export interface SymbolEntry {
  /** Where the symbol appears, in Markdown; the symbol itself is drawn from the fields below. */
  where: string;
  meaning: string;
  /** The characters views draw for this symbol. */
  glyph?: string;
  /** The VS Code icon views draw for it, as in `new ThemeIcon(icon)`, such as `loading~spin`. */
  icon?: string;
  /** The VS Code theme colour id it is drawn in, such as `testing.iconPassed`. */
  color?: string;
  /** A colour that is the same in every theme, where a view uses one. */
  fixedColor?: string;
  /**
   * What the guide draws when the glyph alone isn't what users see: example text, such
   * as `[v2/3]`, and a style it is drawn in, such as bold or dim.
   */
  sample?: { text?: string; className?: SampleClass };
  /** Its own hover already says what it means, so the guide leaves it out (GUIDE_INTRO). */
  hasHover?: true;
}

/** Styles the Symbol Guide panel defines (symbolGuideHtml.ts). */
export type SampleClass =
  | 'outline-enabled'
  | 'outline-disabled'
  | 'dimmed'
  | 'display-it'
  | 'find-match'
  | 'status-error'
  | 'debugger-border'
  | 'bold'
  | 'dim'
  | 'italic'
  | 'pill'
  | 'changed'
  | 'shaded'
  | 'outlined'
  | 'square'
  | 'step'
  | 'busy-field'
  | 'assistant-highlight';

export interface SymbolArea {
  /** Anchor on the page; also the argument of the `?` buttons. */
  id: SymbolAreaId;
  title: string;
  entries: SymbolEntry[];
}

export type SymbolAreaId =
  | 'status-bar'
  | 'explorer'
  | 'logins-sessions'
  | 'databases'
  | 'breakpoints'
  | 'testing'
  | 'editor'
  | 'debugger'
  | 'inspector'
  | 'enhanced-inspector'
  | 'history'
  | 'refactoring'
  | 'search'
  | 'configuration'
  | 'objects'
  | 'assistant'
  | 'common';

/**
 * Non-ASCII characters production code may write itself: ordinary punctuation, key
 * names and sample data, never a symbol with a meaning of its own. A character here
 * that some entry also draws (`→`, `›`) is not checked by the test.
 */
export const PUNCTUATION: Record<string, string> = {
  '—': 'em dash',
  '–': 'en dash',
  '…': 'ellipsis',
  '’': 'apostrophe',
  '‘': 'quote',
  '“': 'quote',
  '”': 'quote',
  '·': 'separator between parts of a label',
  '•': 'bullet in a notification',
  '─': 'rule in an output channel',
  '→': 'arrow in prose and log lines',
  '›': 'path separator, as in Section › Setting',
  '≈': 'approximately, in a log line',
  '≠': 'not equal, in prose',
  '≥': 'at least, in prose',
  '∪': 'union, in prose',
  '§': 'section sign, in prose',
  '⌘': 'Mac Command key',
  '⇧': 'Mac Shift key',
  '⌥': 'Mac Option key',
  '↑': 'Up arrow key',
  '↓': 'Down arrow key',
  '▷': "VS Code's own Run button, named in prose",
  ' ': 'non-breaking space',
  '﻿': 'byte-order mark, stripped from file content',
  '️': 'asks for the emoji form of the character before it',
  µ: 'micro sign in sample data',
  ß: 'non-ASCII letter in sample data',
  é: 'non-ASCII letter in sample data',
};

/** The Display It result's colours, which the editor and the Symbol Guide both draw. */
export const DISPLAY_IT_COLORS = {
  dark: { color: '#7cc6ff', background: 'rgba(51, 153, 255, 0.2)' },
  light: { color: '#005fa3', background: 'rgba(0, 102, 204, 0.1)' },
} as const;

/** How faint running code is drawn. */
export const CODE_RUNNING_OPACITY = '0.4';

/** The Debugger's purple, and how strongly it tints the panel and its source editor. */
export const DEBUGGER_ACCENT_RGB = '163, 113, 247';
export const DEBUGGER_WASH_STRENGTH = 0.12;
/** GemStone Search's field while a search is running. */
export const SEARCH_BUSY_BACKGROUND =
  'linear-gradient(90deg, var(--vscode-input-background) 0%, var(--vscode-list-hoverBackground) 50%, var(--vscode-input-background) 100%)';
/** The lines a trail step is about, in GemStone Search's preview. */
export const STEP_LINES_BACKGROUND =
  'var(--vscode-editor-findRangeHighlightBackground, rgba(255, 210, 0, 0.18))';

/** The header of the Symbol Guide and of docs/reference/symbols.md. */
export const GUIDE_INTRO = [
  "Jasper marks things with small symbols, colours and text styles. These are the ones that are Jasper's own, view by view.",
  'Not listed: symbols whose hover already says what they mean, such as the buttons in a title bar or on a row. Hover one to find out.',
];

export const SYMBOLS = {
  // ── Status bar ──
  inTransaction: {
    where: 'before the transaction mode',
    icon: 'circle-filled',
    meaning: 'The selected session is in a transaction: a commit would save its changes.',
  },
  notInTransaction: {
    where: 'before the transaction mode',
    icon: 'circle-outline',
    meaning: 'The selected session is not in a transaction: there is nothing a commit could save.',
  },
  transactionless: {
    where: '',
    icon: 'eye',
    meaning: 'Transactionless and not in a transaction: a mode for looking, not changing.',
    sample: { text: 'Transactionless' },
    hasHover: true,
  },
  transactionUnknown: {
    where: 'before the transaction mode',
    icon: 'question',
    meaning: 'Jasper could not read the transaction mode or state.',
  },
  uncommittedChanges: {
    where: 'after the transaction mode',
    glyph: '*',
    meaning: 'The session has changes that are not committed yet, as on an unsaved file.',
    sample: { text: 'Auto-Begin *' },
    hasHover: true,
  },
  statusWorking: {
    where: '',
    icon: 'loading~spin',
    color: 'charts.blue',
    meaning: 'Something is running: code, or a backup or restore.',
    sample: { text: 'Full logical backup…' },
  },
  statusDone: {
    where: '',
    icon: 'check',
    color: 'charts.green',

    meaning: 'The backup or restore finished. It disappears after a few seconds.',
    sample: { text: 'Full logical backup written' },
  },
  statusFailed: {
    where: '',
    color: 'charts.red',

    meaning: 'The restore failed.',
    sample: { text: 'Restore failed' },
  },
  loginFailed: {
    where: '',
    icon: 'error',
    color: 'statusBarItem.errorBackground',

    meaning: 'The last login failed. Click it to see why.',
    sample: { text: 'GemStone: login failed', className: 'status-error' },
    hasHover: true,
  },
  startHere: {
    where: '',
    icon: 'mortar-board',
    color: 'charts.purple',

    meaning: 'Opens the Start Here page for new users.',
    sample: { text: 'GemStone - Start Here' },
    hasHover: true,
  },

  // ── GemStone Explorer ──
  overridesSuperclass: {
    where: 'after a method',
    glyph: '▲',
    meaning: 'The method overrides one in a superclass.',
    hasHover: true,
  },
  overriddenBelow: {
    where: 'after a method',
    glyph: '▼',
    meaning: 'A subclass overrides this method.',
    hasHover: true,
  },
  sessionExtension: {
    where: 'after a method',
    glyph: '+',
    meaning: 'A session method that adds new behaviour.',
    hasHover: true,
  },
  sessionOverride: {
    where: 'after a method',
    glyph: '±',
    meaning: 'A session method that replaces a method stored in the database.',
    hasHover: true,
  },
  sessionMethodIcon: {
    where: 'on a method',
    icon: 'symbol-method',
    color: 'gitDecoration.modifiedResourceForeground',
    meaning: 'A session method (`+` or `±`).',
    hasHover: true,
  },
  bookmarked: {
    where:
      'on a class or method in the Explorer, in Bookmarks, on an editor’s title bar and in an Inspector column’s header',
    icon: 'bookmark',
    meaning:
      'A bookmark button: an outline to add a bookmark, filled while it is bookmarked. Click the filled one to remove it.',
    hasHover: true,
  },
  readsVariable: {
    where: 'after a method',
    glyph: 'r',
    meaning:
      'Shown while the Methods pane is filtered by an instance variable: the method reads it.',
  },
  writesVariable: {
    where: 'after a method',
    glyph: 'w',
    meaning: 'The method writes the filtered instance variable.',
  },
  readsAndWritesVariable: {
    where: 'after a method',
    glyph: 'rw',
    meaning: 'The method reads and writes the filtered instance variable.',
  },
  classVersion: {
    where: 'after a class',
    meaning: 'The class has M versions, and this is version N.',
    sample: { text: 'Point[v2/3]' },
    hasHover: true,
  },
  sessionMethodsCategory: {
    where: 'a method category',
    meaning: 'The methods compiled as session methods in this session only.',
    sample: { text: '** SESSION METHODS **' },
  },
  superclassRow: {
    where: 'in the Hierarchy pane',
    icon: 'arrow-small-up',
    meaning: 'A superclass of the selected class.',
  },
  subclassRow: {
    where: 'in the Hierarchy pane',
    icon: 'arrow-small-down',
    meaning: 'A direct subclass of the selected class.',
  },
  menuPath: {
    where: 'between names',
    glyph: '▸',
    meaning: 'A path: class, side, then category, or a menu, then an item in it.',
    sample: { text: 'Point instance ▸ accessing' },
  },
  keepOpen: {
    where: 'on a method, and in GemStone Search',
    icon: 'pin',
    glyph: '📌',
    meaning: 'Keep open: the tab, or GemStone Search, stays open instead of being reused.',
    hasHover: true,
  },

  // ── Logins & Sessions ──
  connecting: {
    where: 'on a login',
    icon: 'loading~spin',
    meaning: 'Connecting. This can include starting the stone.',
  },
  selectedSession: {
    where: 'on a session',
    icon: 'debug-start',
    meaning: 'The selected session: the one the editors, Explorer and status bar work with.',
  },
  otherSession: {
    where: 'on a session',
    icon: 'plug',
    meaning: 'A session that is not the selected one.',
  },
  mcpSession: {
    where: 'after a session',
    meaning: "Claude's MCP tools run against this session.",
    sample: { text: '· MCP' },
    hasHover: true,
  },
  autoCommitState: {
    where: 'after a session',
    meaning: 'Whether the session commits by itself. Capitals ask for attention.',
    sample: { text: 'auto-commit ON' },
    hasHover: true,
  },
  autoCommitFailed: {
    where: 'on a session (a button)',
    icon: 'error',
    glyph: '⊗',
    meaning: 'Auto-commit failed. Click it to abort, see the conflicts, or turn auto-commit off.',
    hasHover: true,
  },
  // A button shows what a click does, as the Methods pane's toggles do.
  turnAutoCommitOn: {
    where: 'on a session (a button)',
    icon: 'sync',
    meaning: 'Turn auto-commit on.',
    hasHover: true,
  },
  turnAutoCommitOff: {
    where: 'on a session (a button)',
    icon: 'sync-ignored',
    meaning: 'Turn auto-commit off.',
    hasHover: true,
  },

  // ── Databases ──
  serverRunning: {
    where: 'on a stone or NetLDI',
    icon: 'circle-filled',
    color: 'testing.iconPassed',
    meaning: 'The stone or NetLDI is running and can be reached.',
    sample: { text: 'Running' },
  },
  serverStopped: {
    where: 'on a stone or NetLDI',
    icon: 'circle-outline',
    color: 'disabledForeground',
    meaning: 'The stone or NetLDI is stopped.',
    sample: { text: 'Stopped' },
  },
  stopServer: {
    where: 'on a stone or NetLDI (a button)',
    icon: 'debug-stop',
    meaning: 'Stop it.',
    hasHover: true,
  },
  needsAttention: {
    where: 'with words that say what',
    icon: 'warning',
    color: 'testing.iconErrored',
    glyph: '⚠',
    meaning:
      'Something needs attention: a server that is not responding, or a change to read before applying. The words say what.',
  },
  holdsBackCommits: {
    where: 'on a session',
    glyph: '⧗',
    meaning:
      'The session holds back commit records: the stone cannot free old data until it commits or aborts.',
  },
  currentDatabase: {
    where: 'a database row, listed first',
    meaning: 'The database the selected session is connected to.',
    sample: { text: 'gs64stone', className: 'shaded' },
  },
  notKnown: {
    where: 'as a value',
    meaning: 'Not known, or there is no value.',
    sample: { text: '—' },
  },

  // ── Breakpoints ──
  executedCodeBreakpoint: {
    where: 'on a breakpoint',
    icon: 'terminal',
    meaning: 'A breakpoint in executed code (a workspace or Display It), not in a method.',
  },
  plainBreakpoint: {
    where: 'no icon on a breakpoint',
    meaning: 'A plain breakpoint, or one that waits for a trigger.',
  },
  stepPoint: {
    where: 'after a breakpoint, or at the end of a line that has more than one',
    meaning: 'The step point: which send or assignment in the method, counted from 1.',
    sample: { text: '@3' },
  },
  enabledBreakpoint: {
    where: 'on code',
    color: 'debugIcon.breakpointForeground',

    meaning: 'An enabled breakpoint on that step point.',
    sample: { text: 'self foo', className: 'outline-enabled' },
    hasHover: true,
  },
  disabledBreakpoint: {
    where: 'on code',
    color: 'debugIcon.breakpointDisabledForeground',

    meaning: 'A disabled breakpoint on that step point.',
    sample: { text: 'self foo', className: 'outline-disabled' },
    hasHover: true,
  },

  // ── Testing ──
  ambiguousTestClass: {
    where: 'a test class',
    meaning: 'The dictionary the class is in, shown when two classes share the name.',
    sample: { text: 'AccountTest {UserGlobals}' },
  },
  testCount: {
    where: 'after a test class',
    meaning: 'The number of tests in the class.',
    sample: { text: '(12)' },
  },
  testCountUnknown: {
    where: 'after a test class',
    meaning: 'The stone did not say how many tests the class has.',
    sample: { text: '(?)' },
  },

  // ── Editor ──
  codeRunning: {
    where: 'the code being run',
    meaning: 'That code is running.',
    sample: { text: '3 + 4', className: 'dimmed' },
  },
  displayItResult: {
    where: 'after the code',
    glyph: '⇒',

    meaning:
      'The Display It result. It is shown over the editor and is not part of the file. Hover it to copy it; Enter inserts it.',
    sample: { text: '⇒ 7', className: 'display-it' },
  },
  flattenedLineBreak: {
    where: 'inside a Display It result',
    glyph: '⏎',
    meaning: 'A line break in the result, shown on one line.',
  },
  displayItInserted: {
    where: 'in the file',
    meaning: 'Text Display It just inserted. The styling goes at your next edit.',
    sample: { text: '7', className: 'display-it' },
  },
  matchHighlight: {
    where: 'in a method',
    color: 'editor.findMatchHighlightBackground',

    meaning:
      'The match that opened it from GemStone Search, or each use of the variable the Explorer is filtered by.',
    sample: { text: 'balance', className: 'find-match' },
  },
  assistantHighlight: {
    where: 'in a method',
    color: 'jasper.assistantHighlight.background',
    meaning:
      'Code the Jasper Assistant pointed out, outlined on a tinted line with a bar at its left. Hover it for why; Next and Previous, above the method and in the title bar, step through them. Editing the method takes them away.',
    sample: { text: 'items add: each', className: 'assistant-highlight' },
  },
  assistantHighlightedTab: {
    where: 'on an editor tab',
    glyph: '✦',
    color: 'jasper.assistantHighlight.border',
    meaning:
      'The method has code the Jasper Assistant highlighted. The line above the method says what the highlights show.',
  },
  assistantNote: {
    where: 'at the end of a line',
    color: 'editorCodeLens.foreground',
    meaning:
      "The Jasper Assistant's note on the code highlighted in that line; hover the code for all of it.",
    sample: { text: 'adds straight to the collection', className: 'italic' },
  },
  slashInTabTitle: {
    where: 'in a tab title',
    glyph: '⁄',
    meaning: 'Stands for `/` in a selector such as `//`, which a tab title cannot hold.',
  },
  dictionaryInHover: {
    where: 'in a class hover',
    meaning: 'The dictionary the class is in.',
    sample: { text: 'UserGlobals', className: 'italic' },
  },

  // ── Debugger ──
  debuggerSurface: {
    where: 'round the Debugger, and on its source',
    color: 'charts.purple',

    meaning:
      'A live, suspended process, not a document. The tinted editor belongs to the debugger.',
    sample: { text: 'Debugger', className: 'debugger-border' },
  },
  blockFrame: {
    where: 'a frame',
    meaning: 'A block, named by the method it is in.',
    sample: { text: '[] in Account>>#deposit:' },
  },
  inheritedFrame: {
    where: 'a frame',
    meaning: 'An inherited method: the class of the receiver, then the class that defines it.',
    sample: { text: 'Account (Object)>>#printOn:' },
  },
  unreadableFrame: {
    where: 'a frame',
    meaning: 'A frame whose method could not be read.',
    sample: { text: '<frame 4>' },
  },
  framePosition: {
    where: 'after a frame',
    meaning: 'The step point and line where the frame is stopped.',
    sample: { text: '@3 line 7', className: 'dim' },
  },
  frameLevel: {
    where: 'before a frame',
    meaning: 'The frame level; 1 is the top.',
    sample: { text: '2', className: 'dim' },
  },
  assistantMarkedFrame: {
    where: 'a frame, and above the stack',
    glyph: '✦',
    color: 'jasper.assistantHighlight.border',
    meaning:
      "A frame the Jasper Assistant pointed out, with its note. It is the Assistant's opinion, and can be wrong: Clear, above the stack, takes every mark away; right-click a frame to dismiss one.",
  },
  unnamedTemporary: {
    where: 'a variable',
    meaning: 'A temporary with no name.',
    sample: { text: '.t1' },
  },
  receiverVariable: {
    where: 'a variable',
    meaning: 'The receiver. It cannot be changed here.',
    sample: { text: 'self', className: 'italic' },
  },
  variableOop: {
    where: 'at the end of a variable',
    meaning: "The object's OOP.",
    sample: { text: '154369', className: 'dim' },
  },
  terminateButton: {
    where: 'in a message',
    glyph: '■',
    meaning: 'The Terminate button.',
    hasHover: true,
  },
  resumeButton: {
    where: 'in a message',
    glyph: '▶',
    meaning: 'The Resume button.',
    hasHover: true,
  },
  chordPending: {
    where: 'round the evaluate box',
    meaning: 'Ctrl+K (Cmd+K) was pressed; type D, E or I to finish.',
    sample: { text: 'Ctrl+K', className: 'outlined' },
  },
  copyPath: {
    where: '',
    glyph: '⧉',
    meaning: 'Copy the file path.',
    hasHover: true,
  },

  // ── Inspector ──
  changedValue: {
    where: 'a value',
    meaning: 'You changed this value, or added this row, in this session.',
    sample: { text: '42', className: 'changed' },
  },
  declaredOrder: {
    where: 'after Name',
    glyph: '≡',
    meaning: 'In the order the class declares its variables.',
  },
  back: {
    where: 'in a column header',
    glyph: '‹',
    meaning: 'Back to the object this column showed before.',
    hasHover: true,
  },
  forward: {
    where: 'in a column header',
    glyph: '›',
    meaning: 'Forward again.',
    hasHover: true,
  },
  moveToChat: {
    where: 'in the Ask pop-up',
    glyph: '↪',
    meaning: 'Move the question and its answer to the Jasper Assistant chat.',
    hasHover: true,
  },
  copy: {
    where: '',
    glyph: '📋',
    meaning: 'Copy.',
    hasHover: true,
  },

  // ── Enhanced Inspector type icons ──
  typeCollection: {
    where: 'in an icon column',
    fixedColor: '#4fc1ff',
    glyph: '[]',
    meaning: 'A collection.',
  },
  typeDictionary: {
    where: 'in an icon column',
    fixedColor: '#4fc1ff',
    glyph: '{}',
    meaning: 'A dictionary or a set.',
  },
  typeNumber: {
    where: 'in an icon column',
    fixedColor: '#b5cea8',
    glyph: '##',
    meaning: 'A number or other magnitude.',
  },
  typeString: {
    where: 'in an icon column',
    fixedColor: '#ce9178',
    glyph: '""',
    meaning: 'A string.',
  },
  typeSymbol: {
    where: 'in an icon column',
    fixedColor: '#9cdcfe',
    glyph: '#·',
    meaning: 'A symbol.',
  },
  typeCharacter: {
    where: 'in an icon column',
    fixedColor: '#9cdcfe',
    glyph: '$·',
    meaning: 'A character.',
  },
  typeBoolean: {
    where: 'in an icon column',
    fixedColor: '#569cd6',
    glyph: '⊙',
    meaning: 'A boolean.',
  },
  typeNil: { where: 'in an icon column', fixedColor: '#808080', glyph: '∅', meaning: 'nil.' },
  typeClass: { where: 'in an icon column', fixedColor: '#ee9d28', glyph: 'Ⓒ', meaning: 'A class.' },
  typeMethod: {
    where: 'in an icon column',
    fixedColor: '#c586c0',
    glyph: '→',
    meaning: 'A method.',
  },
  typeDate: { where: 'in an icon column', fixedColor: '#dcdcaa', glyph: '◷', meaning: 'A date.' },
  typeError: {
    where: 'in an icon column',
    fixedColor: '#f48771',
    glyph: '⚠',
    meaning: 'An error or exception.',
  },
  typeOther: {
    where: 'in an icon column',
    fixedColor: '#c6c6c6',
    glyph: '●',
    meaning: 'Any other object.',
  },
  typeUnknown: {
    where: 'in an icon column',
    fixedColor: '#808080',
    glyph: '·',
    meaning: 'A kind of object Jasper has no icon for.',
  },
  elementRange: {
    where: 'a row',
    meaning: 'A range of elements, opened on demand.',
    sample: { text: '▸ [1..100]' },
  },
  leafRow: {
    where: 'where a twisty would be',
    meaning: 'The row has nothing inside it.',
    sample: { text: '–' },
  },
  rowLoading: {
    where: 'where a twisty would be',
    meaning: 'Loading.',
    sample: { text: '…' },
  },
  methodSide: {
    where: 'before a method',
    meaning: 'Which side the method is on: instance or class.',
    sample: { className: 'square' },
  },

  // ── Method and class history ──
  methodAdded: {
    color: 'gitDecoration.addedResourceForeground',
    where: 'in a version, or a diff',
    glyph: '+',
    meaning: 'A method added in that version, or a line added.',
    sample: { className: 'bold' },
  },
  methodRemoved: {
    color: 'gitDecoration.deletedResourceForeground',
    where: 'in a version, or a diff',
    glyph: '−',
    meaning: 'A method removed in that version, a line removed, or only on disk.',
    sample: { className: 'bold' },
  },
  methodModified: {
    color: 'gitDecoration.modifiedResourceForeground',
    where: 'in a version',
    glyph: '~',
    meaning: 'A method modified in that version.',
    sample: { className: 'bold' },
  },
  versionIndex: {
    where: 'before a version',
    meaning: "The version's place in the history.",
    sample: { text: '[3]', className: 'dim' },
  },
  notInHistory: {
    where: 'before a version',
    meaning: 'This version is not in the history.',
    sample: { text: '[—]', className: 'dim' },
  },
  compareWithCurrent: {
    where: '',
    glyph: '⇄',
    meaning: 'Compare with the current version.',
    hasHover: true,
  },

  // ── Refactoring panels ──
  dictionarySuffix: {
    where: 'a class name',
    meaning: 'The dictionary the class is in, shown when two classes share the name.',
    sample: { text: 'Account (UserGlobals)' },
  },
  cardPill: {
    where: 'in a card header',
    meaning: "The method's category, or on some panels the kind of change.",
    sample: { text: 'accessing', className: 'pill' },
  },
  blocked: {
    where: '',
    glyph: '⛔',
    meaning: "The refactoring can't be applied. The text says why.",
  },
  alsoAdded: {
    where: '',
    glyph: '+',
    meaning: 'Also added by this change, such as accessor methods.',
  },
  information: {
    where: 'in a grey box',
    glyph: 'ℹ',
    meaning: 'Information about this change.',
  },
  mirrorUndo: {
    where: '',
    glyph: '↩',
    meaning:
      'The undo is done by the opposite refactoring (such as renaming back), not by restoring.',
  },
  applyFailed: {
    where: '',
    glyph: '✗',
    meaning: 'The refactoring could not be applied.',
    sample: { text: '✗ Apply failed' },
  },
  rolledBack: {
    where: '',
    glyph: '✓',
    meaning: 'The failed change was rolled back.',
    sample: { text: '✓ Transaction aborted' },
  },
  moveUp: {
    where: 'on a parameter',
    glyph: '▲',
    meaning: 'Move this keyword part up.',
    hasHover: true,
  },
  moveDown: {
    where: 'on a parameter',
    glyph: '▼',
    meaning: 'Move this keyword part down.',
    hasHover: true,
  },

  // ── GemStone Search ──
  rebuildLists: {
    where: '',
    glyph: '⟳',
    meaning: 'Rebuild the search lists from the stone.',
    hasHover: true,
  },
  matchCase: {
    where: '',
    glyph: 'Aa',
    meaning: 'Case-sensitive matching, on or off.',
    hasHover: true,
  },
  sourcePreview: {
    where: '',
    glyph: '◫',
    meaning: 'Show or hide the source preview.',
    hasHover: true,
  },
  findReferences: {
    where: 'on a row',
    glyph: '↗',
    meaning: 'Find references to this item.',
    hasHover: true,
  },
  slowScope: {
    where: 'on a tab',
    glyph: '⌛',
    meaning: 'A slow search that scans the whole image.',
  },
  moreResults: {
    where: 'in the footer',
    meaning: 'At least this many match; there may be more than are shown.',
    sample: { text: '200+ shown' },
  },
  searchBusy: {
    where: 'the search box',
    meaning: 'A search is running.',
    sample: { className: 'busy-field' },
  },
  stepCode: {
    where: "in the preview of a step on an Assistant's trail of methods",
    meaning: 'The lines this step is about.',
    sample: { text: 'total := total + each amount.', className: 'step' },
  },
  enterKey: {
    where: 'in a key hint',
    glyph: '↩',
    meaning: 'The Return (Enter) key, on a Mac.',
  },

  // ── Configuration ──
  settingInfo: {
    where: 'on a setting',
    icon: 'info',
    meaning: 'What this setting is and what you can do with it. Click to keep it open.',
    hasHover: true,
  },
  emptyString: { where: 'as a value', meaning: 'The empty string.', sample: { text: "''" } },

  // ── Assistant ──
  toolRunning: { where: 'on a tool card', glyph: '…', meaning: 'The tool is running.' },
  toolDone: { where: 'on a tool card', glyph: '✓', meaning: 'The tool finished.' },
  toolFailed: { where: 'on a tool card', glyph: '✗', meaning: 'The tool failed.' },
  assistantResult: {
    where: '',
    glyph: '🔎',
    meaning: 'A result the assistant found, such as a list of classes or methods.',
  },

  // ── In many panels ──
  // Deleting something stored is VS Code's trash icon; × only closes, clears or takes away.
  close: { where: '', glyph: '×', meaning: 'Close, clear or remove this.', hasHover: true },
  collapsed: {
    where: '',
    glyph: '▸',
    meaning: 'A collapsed section or row. Click to open it.',
  },
  expanded: { where: '', glyph: '▾', meaning: 'An expanded section or row. Click to close it.' },
  sortAscending: {
    where: 'after a column name',
    glyph: '▲',
    meaning: 'Sorted by this column, A to Z.',
  },
  sortDescending: {
    where: 'after a column name',
    glyph: '▼',
    meaning: 'Sorted by this column, Z to A.',
  },
  revert: {
    where: '',
    glyph: '↺',
    meaning: 'Put back the original value, or remove the row you added.',
    hasHover: true,
  },
  done: {
    where: '',
    glyph: '✓',
    meaning: 'Done, or included (as in a list of search scopes). On a button, the click was sent.',
  },
  environment: {
    where: 'after a method',
    meaning: 'The method is in environment N, not the default environment 0.',
    sample: { text: '· env 1' },
  },
  hierarchyStart: {
    where: 'in a class hierarchy list',
    glyph: '◀',
    meaning: 'The class you started from.',
  },

  // ── Objects ──
  // Autocomplete gets these from each suggestion's kind, which VS Code draws
  // (gemstoneCompletionProvider.ts); its dictionary kind is drawn as the same `{}`.
  objectClass: {
    where: 'in the Explorer, GemStone Search and autocomplete',
    icon: 'symbol-class',
    color: 'symbolIcon.classForeground',
    meaning: 'A class.',
  },
  objectDictionary: {
    where: 'in the Explorer, GemStone Search and autocomplete',
    icon: 'symbol-namespace',
    meaning: 'A symbol dictionary, such as `UserGlobals`.',
  },
  objectGlobal: {
    where: 'in GemStone Search and autocomplete',
    icon: 'symbol-variable',
    color: 'symbolIcon.variableForeground',
    meaning: 'A global that is not a class, such as `Transcript`.',
  },
  objectMethod: {
    where: 'in the Explorer, GemStone Search and autocomplete',
    icon: 'symbol-method',
    color: 'symbolIcon.methodForeground',
    meaning: 'A method.',
  },
  sourceLine: {
    where: 'in the Explorer, under a method expanded in Methods Side by Side',
    glyph: '│',
    meaning: "A line of the method's source.",
  },
  objectClassMethod: {
    where: 'in the Explorer',
    icon: 'symbol-method',
    color: 'symbolIcon.classForeground',
    meaning: 'A class-side method, such as `new`.',
  },
  objectInstVar: {
    where: 'in the Explorer and autocomplete',
    icon: 'symbol-field',
    color: 'symbolIcon.fieldForeground',
    meaning: 'An instance variable.',
  },
  objectClassVar: {
    where: 'in the Explorer',
    icon: 'symbol-constant',
    meaning: 'A class variable.',
  },
} as const satisfies Record<string, SymbolEntry>;

export type SymbolName = keyof typeof SYMBOLS;

export const SYMBOL_AREAS: readonly SymbolArea[] = [
  area('status-bar', 'Status bar', [
    'inTransaction',
    'notInTransaction',
    'transactionUnknown',
    'statusWorking',
    'statusDone',
    'statusFailed',
  ]),
  area('explorer', 'GemStone Explorer', [
    'readsVariable',
    'writesVariable',
    'readsAndWritesVariable',
    'sessionMethodsCategory',
    'superclassRow',
    'subclassRow',
    'menuPath',
  ]),
  area('logins-sessions', 'Logins & Sessions', ['connecting', 'selectedSession', 'otherSession']),
  area('databases', 'Databases', [
    'serverRunning',
    'serverStopped',
    'needsAttention',
    'holdsBackCommits',
    'currentDatabase',
    'notKnown',
  ]),
  area('breakpoints', 'Breakpoints', ['executedCodeBreakpoint', 'plainBreakpoint', 'stepPoint']),
  area('testing', 'Testing', ['ambiguousTestClass', 'testCount', 'testCountUnknown']),
  area('editor', 'Editor', [
    'codeRunning',
    'displayItResult',
    'flattenedLineBreak',
    'displayItInserted',
    'matchHighlight',
    'assistantHighlight',
    'assistantHighlightedTab',
    'assistantNote',
    'slashInTabTitle',
    'dictionaryInHover',
  ]),
  area('debugger', 'Debugger', [
    'debuggerSurface',
    'blockFrame',
    'inheritedFrame',
    'unreadableFrame',
    'framePosition',
    'frameLevel',
    'assistantMarkedFrame',
    'unnamedTemporary',
    'receiverVariable',
    'variableOop',
    'chordPending',
    'done',
  ]),
  area('inspector', 'Inspector', ['changedValue', 'declaredOrder', 'notKnown']),
  area('enhanced-inspector', 'Enhanced Inspector', [
    'typeCollection',
    'typeDictionary',
    'typeNumber',
    'typeString',
    'typeSymbol',
    'typeCharacter',
    'typeBoolean',
    'typeNil',
    'typeClass',
    'typeMethod',
    'typeDate',
    'typeError',
    'typeOther',
    'typeUnknown',
    'elementRange',
    'leafRow',
    'rowLoading',
    'methodSide',
  ]),
  area('history', 'Method and class history', [
    'methodAdded',
    'methodRemoved',
    'methodModified',
    'versionIndex',
    'notInHistory',
  ]),
  area('refactoring', 'Refactoring panels', [
    'dictionarySuffix',
    'cardPill',
    'needsAttention',
    'blocked',
    'alsoAdded',
    'information',
    'mirrorUndo',
    'applyFailed',
    'rolledBack',
  ]),
  area('search', 'GemStone Search', [
    'slowScope',
    'moreResults',
    'searchBusy',
    'stepCode',
    'enterKey',
  ]),
  area('configuration', 'Configuration', ['emptyString']),
  area('objects', 'Objects', [
    'objectClass',
    'objectDictionary',
    'objectGlobal',
    'objectMethod',
    'objectClassMethod',
    'sourceLine',
    'objectInstVar',
    'objectClassVar',
  ]),
  area('assistant', 'Assistant', ['toolRunning', 'toolDone', 'toolFailed', 'assistantResult']),
  area('common', 'In many panels', [
    'collapsed',
    'expanded',
    'sortAscending',
    'sortDescending',
    'done',
    'environment',
    'hierarchyStart',
  ]),
];

function area(id: SymbolAreaId, title: string, names: SymbolName[]): SymbolArea {
  return { id, title, entries: names.map((n) => SYMBOLS[n]) };
}

/** The areas in alphabetical order, as the page and the panel show them. */
export function sortedAreas(): SymbolArea[] {
  return [...SYMBOL_AREAS].sort((a, b) => a.title.localeCompare(b.title));
}

export function symbolArea(id: SymbolAreaId): SymbolArea {
  const found = SYMBOL_AREAS.find((a) => a.id === id);
  if (!found) throw new Error(`No symbol-guide area '${id}'`);
  return found;
}

/** `$(name)`, for a symbol's icon in status-bar text, quick picks and hovers. */
export function iconText(name: SymbolName): string {
  const icon = (SYMBOLS[name] as SymbolEntry).icon;
  if (!icon) throw new Error(`Symbol '${name}' has no icon`);
  return `$(${icon})`;
}
