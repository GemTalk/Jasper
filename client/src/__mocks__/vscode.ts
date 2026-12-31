import { vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { URI as Uri, Utils as UriUtils } from 'vscode-uri';

// Real `vscode.Uri` carries a static `joinPath`; `vscode-uri` puts the same
// function on `Utils` instead. Bridged here so a panel that builds its webview's
// localResourceRoots can be constructed under test at all.
(Uri as unknown as { joinPath: typeof UriUtils.joinPath }).joinPath = UriUtils.joinPath;

export { Uri };

// ── Configuration mock ─────────────────────────────────────

const configStore: Record<string, Record<string, unknown>> = {};
/** Which inspect() field a seeded value answers under, per key. */
const scopeStore: Record<string, Record<string, string>> = {};
type Layers = { globalValue?: unknown; workspaceValue?: unknown };
/** Keys seeded in both files at once; the workspace's value wins, as in VS Code. */
const layerStore: Record<string, Record<string, Layers>> = {};
/** Every configuration update the code under test made, newest last. */
export const __configUpdates: {
  section: string;
  key: string;
  value: unknown;
  target?: number;
}[] = [];

function getConfiguration(section: string) {
  if (!configStore[section]) {
    configStore[section] = {};
  }
  return {
    get<T>(key: string, defaultValue?: T): T {
      const layers = layerStore[section]?.[key];
      if (layers) {
        return (layers.workspaceValue ?? layers.globalValue ?? defaultValue) as T;
      }
      const val = configStore[section][key];
      return (val !== undefined ? val : defaultValue) as T;
    },
    inspect<T>(key: string): {
      key: string;
      globalValue?: T;
      workspaceValue?: T;
      workspaceFolderValue?: T;
    } {
      const layers = layerStore[section]?.[key];
      if (layers) return { key: `${section}.${key}`, ...(layers as object) };
      const val = configStore[section][key];
      // A seeded value stands in for an explicitly-set value, at the scope the
      // seeding named — global unless a test said otherwise; otherwise all
      // scope fields are absent, matching the real API's shape for a key the
      // user never set.
      if (val === undefined) return { key: `${section}.${key}` };
      const field = scopeStore[section]?.[key] ?? 'globalValue';
      return { key: `${section}.${key}`, [field]: val as T };
    },
    update: vi.fn(async (key: string, value: unknown, target?: number) => {
      const layers = layerStore[section]?.[key];
      if (layers) {
        layers[target === ConfigurationTarget.Workspace ? 'workspaceValue' : 'globalValue'] = value;
      } else {
        configStore[section][key] = value;
      }
      // getConfiguration() hands back a fresh object each call, so a test
      // cannot spy on this one: what was written, and at which layer, is
      // recorded here instead.
      __configUpdates.push({ section, key, value, target });
    }),
  };
}

/** Reset all stored config values between tests. */
export function __resetConfig(): void {
  for (const key of Object.keys(configStore)) {
    delete configStore[key];
  }
  for (const key of Object.keys(scopeStore)) {
    delete scopeStore[key];
  }
  for (const key of Object.keys(layerStore)) {
    delete layerStore[key];
  }
  __configUpdates.length = 0;
}

/** Close every editor, notebook and tab in the mock window. `vitest.windowReset.ts` calls it
 *  before every test, since the window object is shared by all the tests in a file. */
export function __resetWindow(): void {
  window.activeTextEditor = undefined;
  window.activeNotebookEditor = undefined;
  window.visibleTextEditors = [];
  window.tabGroups.all = [];
}

/** Pre-seed a config section for testing. */
export function __setConfig(
  section: string,
  key: string,
  value: unknown,
  /** Which layer the value is to look as though it came from. */
  scope: 'global' | 'workspace' = 'global',
): void {
  if (!configStore[section]) {
    configStore[section] = {};
  }
  configStore[section][key] = value;
  if (!scopeStore[section]) {
    scopeStore[section] = {};
  }
  scopeStore[section][key] = `${scope}Value`;
}

/** Pre-seed a key in the user and the workspace settings at once. */
export function __setConfigLayers(
  section: string,
  key: string,
  layers: { global?: unknown; workspace?: unknown },
): void {
  layerStore[section] ??= {};
  layerStore[section][key] = { globalValue: layers.global, workspaceValue: layers.workspace };
}

// ── TreeItem mock ──────────────────────────────────────────

export class TreeItem {
  label?: string;
  id?: string;
  description?: string;
  tooltip?: string;
  iconPath?: unknown;
  contextValue?: string;
  command?: unknown;
  collapsibleState?: number;
  checkboxState?: number;

  constructor(label: string, collapsibleState?: number) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

export const TreeItemCollapsibleState = {
  None: 0,
  Collapsed: 1,
  Expanded: 2,
};

export const TreeItemCheckboxState = {
  Unchecked: 0,
  Checked: 1,
};

// ── ThemeIcon mock ─────────────────────────────────────────

export class ThemeIcon {
  constructor(
    public readonly id: string,
    // Real ThemeIcon takes an optional ThemeColor; kept here so a test can assert
    // which colour a row was painted (pass vs. failed vs. stale).
    public readonly color?: { id: string },
  ) {}
}

// ── CancellationTokenSource mock ───────────────────────────

export class CancellationTokenSource {
  private listeners: Array<() => void> = [];

  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: (listener: () => void) => {
      this.listeners.push(listener);
      return { dispose: () => {} };
    },
  };

  cancel(): void {
    this.token.isCancellationRequested = true;
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    this.listeners = [];
  }
}

// ── EventEmitter mock ──────────────────────────────────────

export class EventEmitter<T> {
  private listeners: Array<(e: T) => void> = [];

  event = (listener: (e: T) => void) => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };

  fire(data: T): void {
    for (const listener of this.listeners) {
      listener(data);
    }
  }

  dispose(): void {
    this.listeners = [];
  }
}

// ── ConfigurationTarget mock ───────────────────────────────

export const ConfigurationTarget = {
  Global: 1,
  Workspace: 2,
  WorkspaceFolder: 3,
};

// ── ViewColumn mock ────────────────────────────────────────

export const ViewColumn = {
  Active: -1,
  One: 1,
  Two: 2,
  Three: 3,
  Beside: -2,
};

// ── TextEditorRevealType mock ──────────────────────────────

export const TextEditorRevealType = {
  Default: 0,
  InCenter: 1,
  InCenterIfOutsideViewport: 2,
  AtTop: 3,
};

export const TextEditorSelectionChangeKind = {
  Keyboard: 1,
  Mouse: 2,
  Command: 3,
};

// ── OverviewRulerLane mock ────────────────────────────────

export const OverviewRulerLane = {
  Left: 1,
  Center: 2,
  Right: 4,
  Full: 7,
};

// ── ThemeColor mock ───────────────────────────────────────

export class ThemeColor {
  constructor(public readonly id: string) {}
}

// ── Window mock ────────────────────────────────────────────

function createMockWebview() {
  return {
    html: '',
    postMessage: vi.fn(),
    onDidReceiveMessage: vi.fn((_handler: unknown) => ({ dispose: () => {} })),
    // A panel that ships its own assets (a font, an image) rewrites their paths
    // through this before writing its HTML. The real one returns a
    // `vscode-webview://` URL; the identity here is enough for a test asserting
    // on behaviour rather than on the exact scheme.
    asWebviewUri: vi.fn((uri: Uri) => uri),
    cspSource: 'vscode-webview:',
  };
}

function createMockPanel() {
  const webview = createMockWebview();
  const disposeHandlers: (() => void)[] = [];
  const viewStateHandlers: (() => void)[] = [];
  let isDisposed = false;
  let column: number | undefined;
  return {
    webview,
    title: '',
    // The tab icon the debugger sets so its tab is distinguishable from a
    // source-editor tab; undefined until a panel assigns one.
    iconPath: undefined as Uri | undefined,
    /**
     * Faithful to the real thing, because the difference hides bugs: VS Code's
     * `WebviewPanel.viewColumn` getter THROWS once the panel is disposed
     * (`assertNotDisposed`), and `dispose()` sets that flag BEFORE firing
     * `onDidDispose`. So a dispose handler that reads `viewColumn` gets an
     * exception, and everything after that line in the handler is skipped.
     * A plain field here made that whole class of bug invisible to the suite.
     */
    get viewColumn(): number | undefined {
      if (isDisposed) throw new Error('Webview is disposed');
      return column;
    },
    set viewColumn(value: number | undefined) {
      column = value;
    },
    active: true,
    reveal: vi.fn(),
    dispose: vi.fn(() => {
      if (isDisposed) return;
      isDisposed = true;
      for (const handler of [...disposeHandlers]) handler();
    }),
    onDidDispose: vi.fn((handler: () => void) => {
      disposeHandlers.push(handler);
      return { dispose: () => {} };
    }),
    onDidChangeViewState: vi.fn((handler: () => void) => {
      viewStateHandlers.push(handler);
      return { dispose: () => {} };
    }),
    /** Test hook: move the panel to another column, as VS Code would. */
    __moveTo(target: number) {
      column = target;
      for (const handler of [...viewStateHandlers]) handler();
    },
  };
}

function createMockTextEditor() {
  return {
    document: {
      uri: Uri.file(''),
      languageId: '',
      getText: vi.fn(() => ''),
      lineCount: 0,
      lineAt: vi.fn((line: number) => ({
        lineNumber: line,
        text: '',
        firstNonWhitespaceCharacterIndex: 0,
        range: new Range(line, 0, line, 0),
      })),
      positionAt: vi.fn((offset: number) => new Position(0, offset)),
      getWordRangeAtPosition: vi.fn(() => undefined),
    },
    selection: new Selection(new Position(0, 0), new Position(0, 0)),
    selections: [],
    viewColumn: undefined as number | undefined,
    setDecorations: vi.fn(),
    revealRange: vi.fn(),
    edit: vi.fn(
      async (
        cb: (b: { replace: typeof vi.fn; insert: typeof vi.fn; delete: typeof vi.fn }) => void,
      ) => {
        cb({ replace: vi.fn(), insert: vi.fn(), delete: vi.fn() } as never);
        return true;
      },
    ),
  };
}

export const StatusBarAlignment = {
  Left: 1,
  Right: 2,
};

// ── QuickPickItemKind mock ─────────────────────────────────

export const QuickPickItemKind = {
  Separator: -1,
  Default: 0,
};

export const window = {
  activeTextEditor: undefined as unknown,
  activeNotebookEditor: undefined as unknown,
  onDidChangeActiveNotebookEditor: vi.fn((_listener: unknown) => ({ dispose: () => {} })),
  createWebviewPanel: vi.fn((_viewType: string, title: string, showOptions?: unknown) => {
    const panel = createMockPanel();
    panel.title = title;
    // Real panels report the column they were opened into, and callers rely on
    // reading it back (columns renumber, so a stored number goes stale).
    panel.viewColumn =
      typeof showOptions === 'number'
        ? showOptions
        : ((showOptions as { viewColumn?: number } | undefined)?.viewColumn ?? 1);
    return panel;
  }),
  showTextDocument: vi.fn(async (_a: unknown, b?: unknown) => {
    const editor = createMockTextEditor();
    let col: number | undefined;
    if (typeof b === 'number') col = b;
    else if (b && typeof b === 'object' && 'viewColumn' in b)
      col = (b as { viewColumn?: number }).viewColumn;
    // Resolve Active (-1) / Beside (-2) / unspecified to a concrete column, as real
    // VS Code does, so callers can record the column an editor actually landed in.
    editor.viewColumn = col === undefined || col < 0 ? 1 : col;
    return editor;
  }),
  showNotebookDocument: vi.fn(async (doc: unknown) => ({ notebook: doc })),
  showErrorMessage: vi.fn(),
  showInformationMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  createTreeView: vi.fn(() => ({
    onDidChangeVisibility: new EventEmitter<{ visible: boolean }>().event,
    onDidChangeCheckboxState: new EventEmitter<{ items: [unknown, number][] }>().event,
    onDidCollapseElement: new EventEmitter<{ element: unknown }>().event,
    onDidExpandElement: new EventEmitter<{ element: unknown }>().event,
    reveal: vi.fn(),
    dispose: () => {},
  })),
  // Restoring a webview across a window reload goes through a serializer, so a
  // deliberate refusal to restore is only observable if the registration is
  // recorded. Tests read the registered serializer back off this mock and call it.
  registerWebviewPanelSerializer: vi.fn((_viewType: string, _serializer: unknown) => ({
    dispose: () => {},
  })),
  registerFileDecorationProvider: vi.fn(() => ({ dispose: () => {} })),
  createOutputChannel: vi.fn(() => ({
    append: vi.fn(),
    appendLine: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  })),
  createTextEditorDecorationType: vi.fn(() => ({ dispose: vi.fn() })),
  visibleTextEditors: [] as unknown[],
  onDidChangeActiveTextEditor: vi.fn(() => ({ dispose: () => {} })),
  onDidChangeTextEditorSelection: vi.fn(() => ({ dispose: () => {} })),
  onDidChangeVisibleTextEditors: vi.fn(() => ({ dispose: () => {} })),
  createTerminal: vi.fn((_nameOrOptions: string | { name?: string }) => ({
    show: vi.fn(),
    sendText: vi.fn(),
    dispose: vi.fn(),
    // Undefined while the shell is alive, as the real API has it. Tests that
    // care about a finished terminal assign a TerminalExitStatus over this.
    exitStatus: undefined as { code: number | undefined } | undefined,
  })),
  onDidCloseTerminal: vi.fn((_handler: (terminal: unknown) => void) => ({ dispose: vi.fn() })),
  setStatusBarMessage: vi.fn(),
  createStatusBarItem: vi.fn(() => ({
    text: '',
    show: vi.fn(),
    hide: vi.fn(),
    dispose: vi.fn(),
  })),
  registerWebviewViewProvider: vi.fn(() => ({ dispose: () => {} })),
  showInputBox: vi.fn(),
  showQuickPick: vi.fn(),
  // Controllable low-level QuickPick. Each call returns a fresh instance whose
  // registered handlers can be fired from a test via `__accept()` / `__hide()`
  // (or `hide()`), after inspecting/setting `items`, `activeItems`, and
  // `selectedItems`. Grab the created instance with
  // `vi.mocked(vscode.window.createQuickPick).mock.results.at(-1).value`.
  createQuickPick: vi.fn(() => {
    let onAccept: (() => void | Promise<void>) | undefined;
    let onHide: (() => void) | undefined;
    let visible = false;
    // Mirror real VS Code: hide()/dispose() only fire onDidHide while the input
    // is still visible, and at most once — dispose() cascades to a hide if the
    // input hasn't been hidden yet, so `dispose()` after a still-visible show()
    // fires onDidHide (which a disposed-then-nothing input does not re-fire).
    const fireHide = () => {
      if (!visible) return;
      visible = false;
      onHide?.();
    };
    const qp: Record<string, unknown> = {
      title: '',
      placeholder: '',
      value: '',
      items: [] as unknown[],
      selectedItems: [] as unknown[],
      activeItems: [] as unknown[],
      enabled: true,
      busy: false,
      matchOnDescription: false,
      matchOnDetail: false,
      onDidAccept: vi.fn((h: () => void | Promise<void>) => {
        onAccept = h;
        return { dispose: vi.fn() };
      }),
      onDidHide: vi.fn((h: () => void) => {
        onHide = h;
        return { dispose: vi.fn() };
      }),
      show: vi.fn(() => {
        visible = true;
      }),
      hide: vi.fn(() => fireHide()),
      dispose: vi.fn(() => fireHide()),
      __accept: async () => {
        await onAccept?.();
      },
      __hide: () => fireHide(),
    };
    return qp;
  }),
  // Controllable low-level InputBox, same shape and lifecycle rules as
  // createQuickPick above. Fire the registered handlers from a test with
  // `__type(text)` (a keystroke — sets `value` and fires onDidChangeValue),
  // `__accept()` (Enter), `__hide()` (Escape) and `__clickAway()` (focus moves
  // to something else in the window). Grab the created instance with
  // `vi.mocked(vscode.window.createInputBox).mock.results.at(-1).value`.
  //
  // The Enter/Escape distinction is the point: real VS Code fires onDidHide for
  // BOTH, and onDidAccept only for Enter — so a caller that wants to tell an
  // accepted edit from an abandoned one has to track that itself. Losing focus
  // hides the box too — a third way to reach the same onDidHide — unless the box
  // sets `ignoreFocusOut`, which is what `__clickAway()` honours.
  createInputBox: vi.fn(() => {
    let onChange: ((value: string) => void) | undefined;
    let onAccept: (() => void | Promise<void>) | undefined;
    let onHide: (() => void) | undefined;
    let visible = false;
    const fireHide = () => {
      if (!visible) return;
      visible = false;
      onHide?.();
    };
    const box: Record<string, unknown> = {
      title: '',
      placeholder: '',
      prompt: '',
      value: '',
      enabled: true,
      busy: false,
      onDidChangeValue: vi.fn((h: (value: string) => void) => {
        onChange = h;
        return { dispose: vi.fn() };
      }),
      onDidAccept: vi.fn((h: () => void | Promise<void>) => {
        onAccept = h;
        return { dispose: vi.fn() };
      }),
      onDidHide: vi.fn((h: () => void) => {
        onHide = h;
        return { dispose: vi.fn() };
      }),
      show: vi.fn(() => {
        visible = true;
      }),
      hide: vi.fn(() => fireHide()),
      dispose: vi.fn(() => fireHide()),
      __type: (text: string) => {
        box.value = text;
        onChange?.(text);
      },
      __accept: async () => {
        await onAccept?.();
      },
      __hide: () => fireHide(),
      __clickAway: () => {
        if (!box.ignoreFocusOut) fireHide();
      },
    };
    return box;
  }),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  tabGroups: {
    all: [] as {
      viewColumn?: number;
      activeTab?: { input: unknown; isDirty?: boolean; isPinned?: boolean };
      tabs: { input: unknown; isDirty?: boolean; isPinned?: boolean }[];
    }[],
    close: vi.fn(),
    onDidChangeTabs: vi.fn(() => ({ dispose: vi.fn() })),
    onDidChangeTabGroups: vi.fn(() => ({ dispose: vi.fn() })),
  },
  withProgress: vi.fn(
    async (_opts: unknown, task: (progress: unknown, token: unknown) => Promise<unknown>) => {
      const progress = { report: vi.fn() };
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: () => ({ dispose: () => {} }),
      };
      return await task(progress, token);
    },
  ),
};

/** Every event the fake telemetry logger has seen, in order. */
export interface FakeTelemetryEvent {
  name: string;
  properties: Record<string, unknown>;
  measurements: Record<string, number> | undefined;
}
export const __telemetry: FakeTelemetryEvent[] = [];

/**
 * Stands in for VS Code's `common.*` properties, which are merged into
 * `data.properties` only when one was passed (see `send` in telemetry.ts).
 * Its presence on a recorded event proves the call passed a properties object.
 */
const FAKE_COMMON_PROPERTIES: Record<string, string> = { 'common.fake': 'yes' };

export const env = {
  machineId: 'fake-machine-id',
  appName: 'Visual Studio Code',
  uriScheme: 'vscode',
  openExternal: vi.fn(async (_uri: Uri) => true),
  clipboard: {
    writeText: vi.fn(async (_text: string) => {}),
    readText: vi.fn(async () => ''),
  },
  createTelemetryLogger(
    _sender: unknown,
    _options?: unknown,
  ): {
    isUsageEnabled: boolean;
    isErrorsEnabled: boolean;
    onDidChangeEnableStates: (listener: () => void) => Disposable;
    logUsage: (
      name: string,
      data?: { properties?: Record<string, unknown>; measurements?: Record<string, number> },
    ) => void;
    logError: (name: string) => void;
    dispose: () => void;
  } {
    return {
      isUsageEnabled: false,
      isErrorsEnabled: false,
      onDidChangeEnableStates: () => new Disposable(() => {}),
      logUsage: (name, data) => {
        const properties = data?.properties;
        __telemetry.push({
          name,
          properties: properties ? { ...FAKE_COMMON_PROPERTIES, ...properties } : {},
          measurements: data?.measurements,
        });
      },
      logError: () => {},
      dispose: () => {},
    };
  },
};

export const ExtensionMode = { Production: 1, Development: 2, Test: 3 } as const;

// ── Workspace mock ─────────────────────────────────────────

export const TextDocumentSaveReason = {
  Manual: 1,
  AfterDelay: 2,
  FocusOut: 3,
};

export class TextEdit {
  constructor(
    public range: Range,
    public newText: string,
  ) {}
  static replace(range: Range, newText: string): TextEdit {
    return new TextEdit(range, newText);
  }
  static insert(position: Position, newText: string): TextEdit {
    return new TextEdit(new Range(position, position), newText);
  }
  static delete(range: Range): TextEdit {
    return new TextEdit(range, '');
  }
}

export class WorkspaceEdit {
  private edits: Array<{ uri: Uri; edit: TextEdit }> = [];
  replace(uri: Uri, range: Range, newText: string): void {
    this.edits.push({ uri, edit: new TextEdit(range, newText) });
  }
  insert(uri: Uri, position: Position, newText: string): void {
    this.edits.push({ uri, edit: TextEdit.insert(position, newText) });
  }
  delete(uri: Uri, range: Range): void {
    this.edits.push({ uri, edit: TextEdit.delete(range) });
  }
  readonly notebookEdits: Array<{ uri: Uri; edits: unknown[] }> = [];
  set(uri: Uri, edits: unknown[]): void {
    this.notebookEdits.push({ uri, edits });
  }
}

export class NotebookEdit {
  static insertCells(index: number, newCells: unknown[]) {
    return { kind: 'insertCells', index, newCells };
  }
  static updateNotebookMetadata(newMetadata: Record<string, unknown>) {
    return { kind: 'updateNotebookMetadata', newMetadata };
  }
}

export const workspace = {
  getConfiguration,
  onDidChangeConfiguration: vi.fn((_listener: unknown) => ({ dispose: () => {} })),
  onDidChangeTextDocument: vi.fn(() => ({ dispose: () => {} })),
  onDidSaveTextDocument: vi.fn(() => ({ dispose: () => {} })),
  onWillSaveTextDocument: vi.fn(() => ({ dispose: () => {} })),
  onDidCreateFiles: vi.fn(() => ({ dispose: () => {} })),
  onDidDeleteFiles: vi.fn(() => ({ dispose: () => {} })),
  onDidChangeWorkspaceFolders: vi.fn(() => ({ dispose: () => {} })),
  onDidOpenTextDocument: vi.fn(() => ({ dispose: () => {} })),
  registerTextDocumentContentProvider: vi.fn(() => ({ dispose: () => {} })),
  registerFileSystemProvider: vi.fn(() => ({ dispose: () => {} })),
  openTextDocument: vi.fn(async (_uri: unknown) => ({
    uri: _uri,
    getText: vi.fn(() => ''),
    isDirty: false,
  })),
  // (notebookType, data) opens an anonymous untitled notebook; (uri) opens a
  // named one, which starts empty.
  openNotebookDocument: vi.fn(async (typeOrUri: unknown, data?: unknown) =>
    typeof typeOrUri === 'string'
      ? { notebookType: typeOrUri, data }
      : { uri: typeOrUri, notebookType: 'jupyter-notebook', cellCount: 0, metadata: {} },
  ),
  applyEdit: vi.fn(async () => true),
  onDidOpenNotebookDocument: vi.fn((_listener: unknown) => ({ dispose: () => {} })),
  onDidCloseNotebookDocument: vi.fn((_listener: unknown) => ({ dispose: () => {} })),
  notebookDocuments: [] as unknown[],
  textDocuments: [] as unknown[],
  workspaceFolders: undefined as { uri: { fsPath: string; path: string } }[] | undefined,
};

/** Set (or clear) the open workspace folders for a test. */
export function __setWorkspaceFolders(paths: string[] | undefined): void {
  workspace.workspaceFolders = paths?.map((p) => ({ uri: { fsPath: p, path: p } }));
}

// ── Extensions mock ────────────────────────────────────────

/** Jasper's real manifest, found only under its real `<publisher>.<name>` id, so a mistyped id in
 *  the code under test finds nothing, as it would in VS Code. Read on demand, not at load, because
 *  many test files mock `fs`. */
function jasperManifest(): { publisher: string; name: string } {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')) as {
    publisher: string;
    name: string;
  };
}

export const extensions = {
  getExtension: vi.fn((id: string) => {
    const manifest = jasperManifest();
    return id === `${manifest.publisher}.${manifest.name}`
      ? { id, packageJSON: manifest }
      : undefined;
  }),
};

// ── Commands mock ──────────────────────────────────────────

export const commands = {
  registerCommand: vi.fn((_command: string, _callback: unknown) => ({ dispose: () => {} })),
  executeCommand: vi.fn(),
};

// ── Tab input mock ────────────────────────────────────────

export class TabInputText {
  constructor(public readonly uri: Uri) {}
}

export class TabInputTextDiff {
  constructor(
    public readonly original: Uri,
    public readonly modified: Uri,
  ) {}
}

// ── FileSystemError mock ──────────────────────────────────

export class FileSystemError extends Error {
  code: string;
  constructor(message: string, code = 'Unknown') {
    super(message);
    this.code = code;
  }
  static FileNotFound(uri?: unknown): FileSystemError {
    return new FileSystemError(`File not found: ${uri}`, 'FileNotFound');
  }
  static NoPermissions(uri?: unknown): FileSystemError {
    return new FileSystemError(`No permissions: ${uri}`, 'NoPermissions');
  }
  static Unavailable(message?: string): FileSystemError {
    return new FileSystemError(message || 'Unavailable', 'Unavailable');
  }
}

// ── FileType mock ─────────────────────────────────────────

export const FileType = {
  File: 1,
  Directory: 2,
  SymbolicLink: 64,
};

// ── FileChangeType mock ───────────────────────────────────

export const FileChangeType = {
  Changed: 1,
  Created: 2,
  Deleted: 3,
};

// ── FilePermission mock ──────────────────────────────────

export const FilePermission = {
  Readonly: 1,
};

// ── Position & Location mock ──────────────────────────────

export class Position {
  constructor(
    public readonly line: number,
    public readonly character: number,
  ) {}
  translate(lineDelta = 0, charDelta = 0): Position {
    return new Position(this.line + lineDelta, this.character + charDelta);
  }
}

export class Range {
  public readonly start: Position;
  public readonly end: Position;
  constructor(
    startOrLine: Position | number,
    endOrChar: Position | number,
    endLine?: number,
    endChar?: number,
  ) {
    if (typeof startOrLine === 'number') {
      this.start = new Position(startOrLine, endOrChar as number);
      this.end = new Position(endLine ?? startOrLine, endChar ?? (endOrChar as number));
    } else {
      this.start = startOrLine;
      this.end = endOrChar as Position;
    }
  }
  get isEmpty(): boolean {
    return this.start.line === this.end.line && this.start.character === this.end.character;
  }
  get isSingleLine(): boolean {
    return this.start.line === this.end.line;
  }
}

export class CodeLens {
  command?: { title: string; command: string; arguments?: unknown[] };
  constructor(
    public readonly range: Range,
    command?: { title: string; command: string; arguments?: unknown[] },
  ) {
    this.command = command;
  }
  get isResolved(): boolean {
    return this.command !== undefined;
  }
}

export class Selection extends Range {
  anchor: Position;
  active: Position;
  constructor(anchor: Position, active: Position) {
    super(anchor, active);
    this.anchor = anchor;
    this.active = active;
  }
  get isEmpty(): boolean {
    return this.anchor.line === this.active.line && this.anchor.character === this.active.character;
  }
}

export class Location {
  public readonly range: Range;
  // The real API normalizes a Position into an empty Range, and callers rely on
  // `location.range.start` always being there — so the mock must too.
  constructor(
    public readonly uri: Uri,
    rangeOrPosition: Position | Range,
  ) {
    this.range =
      rangeOrPosition instanceof Range
        ? rangeOrPosition
        : new Range(rangeOrPosition, rangeOrPosition);
  }
}

export class CodeActionKind {
  constructor(public readonly value: string) {}
  static readonly Empty = new CodeActionKind('');
  static readonly QuickFix = new CodeActionKind('quickfix');
  static readonly Refactor = new CodeActionKind('refactor');
  static readonly Source = new CodeActionKind('source');
  append(parts: string): CodeActionKind {
    return new CodeActionKind(this.value ? `${this.value}.${parts}` : parts);
  }
  contains(other: CodeActionKind): boolean {
    return this.value === other.value || other.value.startsWith(`${this.value}.`);
  }
}

export class CodeAction {
  command?: { command: string; title: string };
  constructor(
    public title: string,
    public kind?: CodeActionKind,
  ) {}
}

// ── SymbolInformation mock ───────────────────────────────

export const SymbolKind = {
  File: 0,
  Module: 1,
  Namespace: 2,
  Package: 3,
  Class: 4,
  Method: 5,
  Property: 6,
  Field: 7,
  Constructor: 8,
  Enum: 9,
  Interface: 10,
  Function: 11,
  Variable: 12,
};

export class SymbolInformation {
  constructor(
    public readonly name: string,
    public readonly kind: number,
    public readonly containerName: string,
    public readonly location: Location,
  ) {}
}

// ── Languages mock ───────────────────────────────────────

function createMockDiagnosticCollection() {
  const store = new Map<string, unknown[]>();
  return {
    set: vi.fn((uri: { toString(): string }, diags: unknown[]) => {
      store.set(uri.toString(), diags);
    }),
    delete: vi.fn((uri: { toString(): string }) => {
      store.delete(uri.toString());
    }),
    get: vi.fn((uri: { toString(): string }) => store.get(uri.toString())),
    forEach: vi.fn((callback: (uri: Uri, diagnostics: unknown[], collection: unknown) => void) => {
      store.forEach((_diags, uriStr) => {
        callback(Uri.parse(uriStr), _diags, undefined);
      });
    }),
    clear: vi.fn(() => store.clear()),
    dispose: vi.fn(),
    __store: store,
  };
}

export const languages = {
  registerWorkspaceSymbolProvider: vi.fn(() => ({ dispose: () => {} })),
  registerDefinitionProvider: vi.fn(() => ({ dispose: () => {} })),
  registerReferenceProvider: vi.fn(() => ({ dispose: () => {} })),
  registerHoverProvider: vi.fn(() => ({ dispose: () => {} })),
  registerCompletionItemProvider: vi.fn(() => ({ dispose: () => {} })),
  registerCodeLensProvider: vi.fn(() => ({ dispose: () => {} })),
  registerInlayHintsProvider: vi.fn(() => ({ dispose: () => {} })),
  registerCodeActionsProvider: vi.fn(() => ({ dispose: () => {} })),
  setTextDocumentLanguage: vi.fn(),
  createDiagnosticCollection: vi.fn((_name?: string) => createMockDiagnosticCollection()),
  getDiagnostics: vi.fn((_uri?: unknown) => [] as Diagnostic[]),
};

// ── Comments mock ───────────────────────────────────────────

export const CommentMode = { Editing: 0, Preview: 1 };
export const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };

export const comments = {
  createCommentController: vi.fn((id: string, label: string) => ({
    id,
    label,
    threads: [] as Record<string, unknown>[],
    createCommentThread(uri: unknown, range: unknown, comments: unknown[]) {
      const thread = { uri, range, comments, dispose: vi.fn() };
      this.threads.push(thread);
      return thread;
    },
    dispose: vi.fn(),
  })),
};

// ── Diagnostic mock ─────────────────────────────────────────

export const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
};

export class Diagnostic {
  source?: string;
  constructor(
    public readonly range: Range,
    public readonly message: string,
    public readonly severity: number = DiagnosticSeverity.Error,
  ) {}
}

export const ProgressLocation = {
  SourceControl: 1,
  Window: 10,
  Notification: 15,
};

export const InputBoxValidationSeverity = {
  Ignore: 0,
  Info: 1,
  Warning: 2,
  Error: 3,
};

// ── MarkdownString mock ──────────────────────────────────

export class MarkdownString {
  // Mirror the real MarkdownString flags the extension sets: `isTrusted` enables
  // command: links, `supportThemeIcons` enables $(codicon) rendering, `supportHtml`
  // keeps inline HTML such as a coloured <span>.
  isTrusted?: boolean;
  supportThemeIcons?: boolean;
  supportHtml?: boolean;
  constructor(public value: string = '') {}
  appendMarkdown(value: string): MarkdownString {
    this.value += value;
    return this;
  }
  appendText(value: string): MarkdownString {
    this.value += value.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
    return this;
  }
  appendCodeblock(code: string, language?: string): MarkdownString {
    this.value += '\n```' + (language || '') + '\n' + code + '\n```\n';
    return this;
  }
}

// ── Hover mock ───────────────────────────────────────────

export class Hover {
  constructor(
    public contents: MarkdownString | MarkdownString[],
    public range?: Range,
  ) {}
}

// ── CompletionItem mock ──────────────────────────────────

export class CompletionItem {
  detail?: string;
  documentation?: string;
  sortText?: string;
  constructor(
    public label: string,
    public kind?: number,
  ) {}
}

export class CompletionList {
  constructor(
    public items: CompletionItem[] = [],
    public isIncomplete = false,
  ) {}
}

export const CompletionItemKind = {
  Method: 1,
  Module: 8,
  Field: 4,
  Variable: 5,
  Class: 6,
  Keyword: 13,
  Constant: 20,
};

// ── Debug mock ───────────────────────────────────────────

export const debug = {
  breakpoints: [] as unknown[],
  activeDebugSession: undefined as unknown,
  // Declares its listener parameter so a test can recover the registered handler
  // from mock.calls and drive the manager the way VS Code does.
  onDidChangeBreakpoints: vi.fn(
    (
      _listener: (e: {
        added: readonly unknown[];
        removed: readonly unknown[];
        changed: readonly unknown[];
      }) => void,
    ) => ({ dispose: () => {} }),
  ),
  onDidStartDebugSession: vi.fn(() => ({ dispose: () => {} })),
  onDidTerminateDebugSession: vi.fn(() => ({ dispose: () => {} })),
  // Mirror the real API's side effect on `debug.breakpoints`, so a test can
  // drive the manager the way VS Code does and then read the list back.
  addBreakpoints: vi.fn((bps: unknown[]) => {
    debug.breakpoints = [...debug.breakpoints, ...bps];
  }),
  removeBreakpoints: vi.fn((bps: unknown[]) => {
    debug.breakpoints = debug.breakpoints.filter((bp) => !bps.includes(bp));
  }),
  startDebugging: vi.fn(),
  registerDebugAdapterDescriptorFactory: vi.fn(() => ({ dispose: () => {} })),
  registerDebugConfigurationProvider: vi.fn(() => ({ dispose: () => {} })),
};

export class Breakpoint {
  // Unique, as VS Code's are: the breakpoint manager keys what it applied by id.
  private static nextId = 0;
  id = `bp-${++Breakpoint.nextId}`;
  enabled = true;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

export class SourceBreakpoint extends Breakpoint {
  constructor(
    public location: Location,
    enabled = true,
    condition?: string,
    hitCondition?: string,
    logMessage?: string,
  ) {
    super();
    this.enabled = enabled;
    this.condition = condition;
    this.hitCondition = hitCondition;
    this.logMessage = logMessage;
  }
}

// A breakpoint named rather than located — what the Breakpoints panel's `+`
// button creates. Jasper only implements SourceBreakpoint, so it warns on these.
export class FunctionBreakpoint extends Breakpoint {
  constructor(
    public functionName: string,
    enabled = true,
  ) {
    super();
    this.enabled = enabled;
  }
}

// ── Inlay hint mock ──────────────────────────────────────

export const InlayHintKind = {
  Type: 1,
  Parameter: 2,
};

export class InlayHintLabelPart {
  tooltip?: unknown;
  command?: unknown;
  constructor(public value: string) {}
}

export class InlayHint {
  paddingLeft?: boolean;
  paddingRight?: boolean;
  constructor(
    public position: Position,
    public label: string | InlayHintLabelPart[],
    public kind?: number,
  ) {}
}

// ── Test API mock ────────────────────────────────────────

export class TestMessage {
  location?: Location;
  constructor(public message: string) {}
}

export const TestRunProfileKind = {
  Run: 1,
  Debug: 2,
  Coverage: 3,
};

function createMockTestItem(id: string, label: string, uri?: Uri) {
  const children = new Map<string, unknown>();
  return {
    id,
    label,
    uri,
    canResolveChildren: false,
    children: {
      get size() {
        return children.size;
      },
      replace(items: Array<{ id: string }>) {
        children.clear();
        for (const item of items) children.set(item.id, item);
      },
      forEach(cb: (item: unknown) => void) {
        children.forEach(cb);
      },
      get(key: string) {
        return children.get(key);
      },
    },
    description: undefined as string | undefined,
    error: undefined as unknown,
    range: undefined,
    tags: [] as unknown[],
  };
}

function createMockTestRun() {
  return {
    started: vi.fn(),
    passed: vi.fn(),
    failed: vi.fn(),
    errored: vi.fn(),
    skipped: vi.fn(),
    end: vi.fn(),
  };
}

function createMockTestController() {
  const items = new Map<string, unknown>();
  const controller = {
    id: 'gemstone-sunit',
    label: 'GemStone SUnit Tests',
    resolveHandler: undefined as ((item?: unknown) => Promise<void>) | undefined,
    refreshHandler: undefined as (() => Promise<void>) | undefined,
    createTestItem: vi.fn((id: string, label: string, uri?: Uri) =>
      createMockTestItem(id, label, uri),
    ),
    createRunProfile: vi.fn(),
    createTestRun: vi.fn(() => createMockTestRun()),
    items: {
      get size() {
        return items.size;
      },
      replace(newItems: Array<{ id: string }>) {
        items.clear();
        for (const item of newItems) items.set(item.id, item);
      },
      forEach(cb: (item: unknown) => void) {
        items.forEach(cb);
      },
      get(key: string) {
        return items.get(key);
      },
    },
    dispose: vi.fn(),
  };
  return controller;
}

export const tests = {
  createTestController: vi.fn((_id: string, _label: string) => createMockTestController()),
};

// ── Notebook API mock ─────────────────────────────────────

export class NotebookCellOutputItem {
  constructor(
    public readonly data: Uint8Array,
    public readonly mime: string,
  ) {}

  static text(value: string, mime = 'text/plain'): NotebookCellOutputItem {
    return new NotebookCellOutputItem(new TextEncoder().encode(value), mime);
  }

  static error(err: Error): NotebookCellOutputItem {
    // As VS Code does: the stack goes into the output too.
    const payload = JSON.stringify({ name: err.name, message: err.message, stack: err.stack });
    return new NotebookCellOutputItem(
      new TextEncoder().encode(payload),
      'application/vnd.code.notebook.error',
    );
  }
}

export class NotebookCellOutput {
  constructor(public readonly items: NotebookCellOutputItem[]) {}
}

export const NotebookControllerAffinity = {
  Default: 1,
  Preferred: 2,
} as const;

export const NotebookCellKind = {
  Markup: 1,
  Code: 2,
} as const;

export class NotebookCellData {
  metadata: Record<string, unknown> | undefined;
  outputs: NotebookCellOutput[] | undefined;
  constructor(
    public kind: number,
    public value: string,
    public languageId: string,
  ) {}
}

export class NotebookData {
  metadata: Record<string, unknown> | undefined;
  constructor(public cells: NotebookCellData[]) {}
}

function createMockCellExecution(cell: unknown) {
  // The cell's stop button; a test presses it with `stop.cancel()`.
  const stop = new CancellationTokenSource();
  return {
    cell,
    stop,
    token: stop.token,
    executionOrder: undefined as number | undefined,
    start: vi.fn(),
    end: vi.fn(),
    replaceOutput: vi.fn(async () => {}),
    appendOutput: vi.fn(async () => {}),
    clearOutput: vi.fn(async () => {}),
  };
}

function createMockNotebookController(id: string, notebookType: string, label: string) {
  return {
    id,
    notebookType,
    label,
    description: undefined as string | undefined,
    detail: undefined as string | undefined,
    supportedLanguages: undefined as string[] | undefined,
    supportsExecutionOrder: false,
    executeHandler: undefined as unknown,
    interruptHandler: undefined as unknown,
    createNotebookCellExecution: vi.fn((cell: unknown) => createMockCellExecution(cell)),
    onDidChangeSelectedNotebooks: vi.fn((_listener: unknown) => ({ dispose: () => {} })),
    updateNotebookAffinity: vi.fn(),
    dispose: vi.fn(),
  };
}

export const notebooks = {
  createNotebookController: vi.fn((id: string, notebookType: string, label: string) =>
    createMockNotebookController(id, notebookType, label),
  ),
  registerNotebookCellStatusBarItemProvider: vi.fn((_notebookType: string, _provider: unknown) => ({
    dispose: () => {},
  })),
};

export const NotebookCellStatusBarAlignment = {
  Left: 1,
  Right: 2,
} as const;

export class NotebookCellStatusBarItem {
  tooltip?: string;
  command?: string;
  constructor(
    public text: string,
    public alignment: number,
  ) {}
}

// ── DataTransfer mock ─────────────────────────────────────

export class DataTransferItem {
  constructor(public readonly value: unknown) {}
  asString(): Thenable<string> {
    return Promise.resolve(String(this.value));
  }
  asFile(): undefined {
    return undefined;
  }
}

export class DataTransfer {
  private items = new Map<string, DataTransferItem>();

  get(mimeType: string): DataTransferItem | undefined {
    return this.items.get(mimeType);
  }

  set(mimeType: string, value: DataTransferItem): void {
    this.items.set(mimeType, value);
  }

  forEach(
    callbackfn: (item: DataTransferItem, mimeType: string, dataTransfer: DataTransfer) => void,
    thisArg?: unknown,
  ): void {
    this.items.forEach((item, mime) => callbackfn.call(thisArg, item, mime, this));
  }

  [Symbol.iterator](): IterableIterator<[mimeType: string, item: DataTransferItem]> {
    return this.items.entries();
  }
}

// ── Disposable mock ───────────────────────────────────────

export class Disposable {
  constructor(private callOnDispose: () => void) {}
  dispose(): void {
    this.callOnDispose();
  }
  /** Mirrors the real API: bundle several disposables into one, disposing each in turn. */
  static from(...disposables: Array<{ dispose(): unknown }>): Disposable {
    return new Disposable(() => {
      for (const d of disposables) d.dispose();
    });
  }
}
