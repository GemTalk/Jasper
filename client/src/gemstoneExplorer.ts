import * as vscode from 'vscode';
import { announceMethodsChanged } from './methodsChanged';
import { REFACTORING_APPLIED_COMMAND } from './refactoring/refactoringAppliedEvent';
import {
  beginMethodDeletion,
  beginMethodDeletions,
  beginMethodEdit,
  readMethodSlotState,
} from './undo/recordMethodEdit';
import { slotLabel } from './undo/undoTypes';
import { methodDropReport, readableStoneReason } from './methodDropReport';
import { notifyUndoable, notifyUndoableFailure } from './undo/undoableToast';
import {
  CLASS_CATEGORIES_CHANGED_COMMAND,
  OverlayRenameOutcome,
  REMOVE_OVERLAY_CATEGORY_COMMAND,
  RENAME_OVERLAY_CATEGORY_COMMAND,
  SYMBOL_LIST_CHANGED_COMMAND,
} from './undo/afterUndo';
import { beginClassDeletion, beginClassEdit } from './undo/recordClassEdit';
import { moveClassUndoably, type ClassMoveOutcome } from './undo/recordClassMove';
import { beginClassVarAdd } from './undo/recordClassVarEdit';
import { beginClassCategoryEdit } from './undo/recordClassCategoryEdit';
import { beginMethodCategoryAdd, beginMethodCategoryRename } from './undo/recordMethodCategoryEdit';
import { peekUndoEntry } from './undo/undoStack';
import { undoStateChangedCommand, undoVerb } from './undo/undoUi';
import {
  beginDictionaryRemoval,
  beginDictionaryRename,
  recordDictionaryAdd,
} from './undo/recordDictionaryEdit';
import * as crypto from 'crypto';
import { SessionManager, ActiveSession } from './sessionManager';
import { GlobalsBrowser } from './globalsBrowser/globalsBrowser';
import {
  InspectTarget,
  classInspectTarget,
  dictionaryInspectTarget,
  methodInspectTarget,
} from './explorerInspect/inspectTarget';
import * as queries from './browserQueries';
import { unboundHierarchyMarker, unboundHierarchyTooltip } from './hierarchyBinding';
import { allEnvironments, sweepEnvironmentsAsync } from './methodEnvironments';
import { InFlightGuard } from './inFlightGuard';
import { OneAtATime } from './oneAtATime';
import {
  NbCancelledError,
  queuedReadHolds,
  RUN_IN_PROGRESS_MESSAGE,
  runHolds,
  whenSessionFreeOrRefused,
} from './nbRunner';
import { SESSION_BUSY_MESSAGE } from './gciLibraryError';
import { RetryWhenFree } from './retryWhenFree';
import { messageOf } from './messageOf';
import { METHOD_PREVIEW_VIEW_ID, MethodPreviewViewProvider } from './explorerMethodPreview';
import {
  MethodSourceLineItem,
  SideBySideSource,
  SourceLineDecorationProvider,
  VIEW_CLASS_METHODS,
  VIEW_INSTANCE_METHODS,
  sideOf,
} from './explorerSideBySide';
import { ALL_METHODS_CATEGORY, SESSION_METHODS_CATEGORY } from './systemBrowser';
import {
  escapeSelectorSlashes,
  unescapeSelectorSlashes,
  buildClassDefinitionUri,
  buildClassCommentUri,
  buildNewClassUri,
  buildNewMethodUri,
  buildMethodUri,
  parseUri,
  parseMethodUri,
  listOpenGemstoneTabs,
} from './gemstoneFileSystemProvider';
import type { ParsedUri } from './gemstoneFileSystemProvider';
import { gemstoneDocumentLanguage } from './languageIds';
import { filterMatches } from './explorerFilter';
import { openLiveFilterBox, LiveFilterBox } from './liveFilterBox';
import {
  parseMethodFilter,
  methodMatchesFilter as matchesMethodFilter,
  ivarAccessMark as computeIvarAccessMark,
  ivarIdentifierRanges,
  MethodFilter,
} from './explorerMethodFilter';
import { DoubleClickDetector } from './explorerDoubleClick';
import {
  ExplorerLanding,
  ExplorerNavigationHistory,
  TrailLabelMode,
  isMethodLanding,
  landingContext,
  landingKey,
  landingLabel,
  landingPath,
} from './explorerNavigationHistory';
import { NAVIGATION_VIEW_ID, NavigationViewProvider } from './explorerNavigationView';
import { categoryChildNodes, categoryParentPath, categoryMatches } from './explorerCategories';
import { registerOpenEditorsStatusBar } from './openEditorsStatusBar';
import { SourceEditorPlacement } from './sourceEditorPlacement';
import { generateAndSaveGrailStub } from './grailStubGenerator';
import {
  TONEL_FILE_OUT_FILTERS,
  composeFileOut,
  fileOutFileName,
  sanitizeFileNameStem,
  saveFileOut,
} from './fileTransfer/fileOut';
import { fileInCommand } from './fileTransfer/fileIn';
import { isClassNotFound } from './queries/fileOutClass';
import { isTonelFileOutError } from './queries/tonel/rowanLookup';
import { requireTonelAvailable } from './tonelAvailability';
import {
  RenamePreview,
  RenameApplyResult,
  parseRenamePreview,
  parseRenameApplyResult,
  orderChangesClassDefFirst,
  deselectedIdsFrom,
  deselectedLabels,
  validateNewIvarName,
} from './refactoring/renameInstVarPreview';
import { showRenameInstVarPanel } from './refactoring/renameInstVarPanel';
import {
  decideSafeDelete,
  announceNotRemoved,
  announceSilentDelete,
  silentDeleteMessage,
  SafeDeleteTarget,
} from './refactoring/safeDelete';
import { METHOD_SEARCH_RESULT_LIMIT, dedupeMethodResults } from './queries/methodSearch';
import {
  formatRenameFailureLog,
  renameFailureNotification,
  UNDO_RENAME,
  SHOW_RENAME_DETAILS,
} from './refactoring/renameFailureLog';
import { getGciLog, logInfo, logWarning } from './gciLog';
import { focusGemStoneExplorer } from './explorerContainer';
import { supportsServerUtf8FileIn } from './refactoring/refactoringInstall';
import { renameInstVarAtCursorCommand } from './refactoring/renameInstVarAtCursorCommand';
import { renameAtCursorCommand } from './refactoring/renameAtCursorCommand';
import { renameClassAtCursorCommand } from './refactoring/renameClassAtCursorCommand';
import { accessorSpecsFor } from './refactoring/queries/addAccessors';
import { runInstVarRefactor } from './refactoring/instVarRefactorCommand';
import { renameClassVarAtCursorCommand } from './refactoring/renameClassVarAtCursorCommand';
import {
  renameMethodAtCursorCommand,
  SelectorAtPosition,
} from './refactoring/renameMethodAtCursorCommand';
import {
  parseStartPreview,
  parsePage,
  parseApplyResult,
  validateNewParts,
  buildSelector,
  permutationFromOriginalIndices,
  parseArgNames,
  selectorParts,
} from './refactoring/renameMethodPreview';
import { PREVIEW_PAGE_BYTES } from './refactoring/queries/previewRenameMethod';
import { showRenameMethodEditor } from './refactoring/renameMethodEditor';
import type { SuggestedRename } from './refactoring/renameMethodEditorHtml';
import { type AssistantRefactoring, SCOPE_WORDS } from './assistant/refactorings';
import { showRenameMethodPanel } from './refactoring/renameMethodPanel';
import { beginChangeSignature, changeSignatureCommand } from './refactoring/changeSignatureCommand';
import { moveInstVar as moveInstVarFlow } from './refactoring/instVarStructureCommand';
import type { MoveTarget } from './refactoring/queries/previewInstVarStructure';
import { pushMethod } from './refactoring/pushMethodCommand';
import {
  insertSuperclassCommand,
  extractSuperclassCommand,
} from './refactoring/extractSuperclassCommand';
import { splitClassCommand } from './refactoring/splitClassCommand';
import { PushDirection } from './refactoring/queries/previewPushMethod';
import {
  parseStartPreview as parseStartClassPreview,
  parsePage as parseClassPage,
  parseApplyResult as parseClassApplyResult,
  validateNewClassName,
} from './refactoring/renameClassPreview';
import { showRenameClassEditor } from './refactoring/renameClassEditor';
import type { SuggestedClassRename } from './refactoring/renameClassEditorHtml';
import { showRenameClassPanel } from './refactoring/renameClassPanel';
import {
  parseStartPreview as parseStartClassVarPreview,
  parsePage as parseClassVarPage,
  parseApplyResult as parseClassVarApplyResult,
  validateNewClassVarName,
} from './refactoring/renameClassVarPreview';
import { showRenameClassVarPanel } from './refactoring/renameClassVarPanel';
import {
  variableSides,
  defaultDictionaryIndex,
  matchesClassPrefix,
  categoryContains,
} from './explorerTreeHelpers';
import {
  parseClassHistory,
  parseRevertResult,
  parseRemoveResult,
} from './refactoring/classHistoryModel';
import { parseRemoveCategoryResult, type RemoveCategoryResult } from './queries/removeCategory';
import { showClassHistoryPanel } from './refactoring/classHistoryPanel';
import { dictionaryNameFor, qualifiedClassName } from './refactoring/dictionaryLabel';
import { resolveDictionaryIndex } from './dictionaryIndex';
import { parseMethodHistory, MethodVersion } from './methodHistory/methodHistoryModel';
import { readMethodHistory } from './methodHistory/readMethodHistory';
import {
  showMethodHistoryPanel,
  refreshMethodHistoryPanel,
} from './methodHistory/methodHistoryPanel';
import { openMethodVersionDiff } from './methodHistory/methodHistoryDiff';
import { moveMethod } from './refactoring/moveMethodCommand';
import {
  armRefactoringUndo,
  notifyRefactoringApplied,
} from './refactoring/refactoringAppliedToast';
import {
  autoCommitAfterWrite,
  runWithAutoCommitDeferred,
  runWithAutoCommitDeferredSync,
} from './autoCommit/autoCommitRunner';
import {
  beforeChangeCommitNote,
  commitStateNote,
  heldBackNote,
} from './autoCommit/autoCommitState';
import type { ReverseRenameKind } from './refactoring/queries/previewUndoRefactoring';
import { explorerRowUri } from './activeEditorDecoration';
import { compareNames } from './methodOrder';
import { classScopeSeed } from './methodReference';
import { SYMBOLS } from './symbolGuide/symbolGuide';
import { loadAllClassNames } from './commands/classPicker';

const VIEW_DICTS = 'gemstoneExplorerDicts';
const VIEW_CATEGORIES = 'gemstoneExplorerCategories';
const VIEW_CLASSES = 'gemstoneExplorerClasses';
const VIEW_METHODS = 'gemstoneExplorerMethods';
const VIEW_HIERARCHY = 'gemstoneExplorerClassHierarchy';
// Panes that support the live filter (the Hierarchy pane doesn't).
const EXPLORER_VIEWS = [VIEW_DICTS, VIEW_CATEGORIES, VIEW_CLASSES, VIEW_METHODS];

/** Shown in the Dictionaries pane while a run refuses to let it be read. */
export const RUN_HOLDS_DICTIONARIES_MESSAGE =
  'A run is using this session. The dictionaries are read once it ends. ' +
  'To stop the run, use its progress notification or the debugger.';

/** A read a run refused, read again once the session is free. */
type RefusedRead = 'dictionaries' | 'defaultDictionary' | 'hierarchy' | 'refresh';

// Button on a rename-failure notification; reveals the channel holding the full list.

// Highlights the filtered instance variable(s) in an opened method source while a
// reads:/writes:/accesses: filter is active — theme-aware, styled like a search
// match. One shared type for the extension's lifetime (disposed in activation).
const ivarHighlightDecoration = vscode.window.createTextEditorDecorationType({
  backgroundColor: new vscode.ThemeColor(SYMBOLS.matchHighlight.color),
  borderRadius: '2px',
});

// How the Explorer should open a gemstone:// source editor:
//   - 'preview': a single-click NAVIGATION open — VS Code's own preview tab (the
//     one italic, reused tab per group that the next preview replaces; pinned and
//     permanent tabs are left alone). Focus stays in the tree so type-to-filter /
//     arrow-nav keep working.
//   - 'keep': a double-click open — the same doc re-shown as a permanent (non-
//     preview) tab, promoting the preview in place so a later single click won't
//     replace it.
//   - 'pin': the 📌 action — a pinned tab added to the group AND raised, so the
//     thing you explicitly asked to keep is the one you are looking at. Explicit
//     beats implicit: a later single-click navigation opens in the preview tab and
//     leaves the pin alone, so the pin outlives the browsing it interrupts. Focus
//     follows the view into the editor (unlike 'preview'/'keep', which keep it in
//     the tree) because a pin is a request to read the thing, not to navigate past it.
export type OpenSourceMode = 'preview' | 'keep' | 'pin';

// Open a gemstone:// source document in the editor area. All of this Explorer's
// source editors live as tabs in ONE group (see sourceEditorPlacement.ts), so the
// preview tab and every pinned tab sit next to each other in one row. `placement`
// scopes this to editors this Explorer opened, so it never invades the System
// Browser's group (see sourceEditorPlacement.ts).
// Exported for unit testing the placement rules.
export async function openGemstoneDocument(
  doc: vscode.TextDocument,
  mode: OpenSourceMode,
  placement: SourceEditorPlacement,
): Promise<void> {
  const sourceColumn = placement.sourceColumn();
  const targetColumn = sourceColumn ?? vscode.ViewColumn.Active;

  if (mode !== 'pin') {
    // NAVIGATION. Let VS Code's native preview tab do the transient-tab
    // bookkeeping — one reusable preview tab per group, replaced by the next
    // preview, leaving pinned/permanent tabs alone. A single click ('preview')
    // opens that preview tab; a double click ('keep') re-shows the same doc as a
    // permanent tab, promoting the preview in place. Either way focus stays in the
    // tree. Preview being per-group means we never disturb the System Browser's
    // own group.
    await vscode.window.showTextDocument(doc, {
      viewColumn: targetColumn,
      preview: mode === 'preview',
      preserveFocus: true,
    });
    placement.remember(doc.uri);
    return;
  }

  // PIN. Bring the document into our group, make it the active tab, and pin it. The
  // active-tab step is not just presentation: `workbench.action.pinEditor` acts on
  // whatever is active, so the target has to be raised before it can be pinned at
  // all — hence `preserveFocus: false`. We then leave it raised. Pinning the
  // document that is already the preview simply promotes it to a pinned tab.
  //
  // We deliberately do NOT restore whichever tab was showing before. Doing so used
  // to park the pin as a background tab, which made 📌 read as a flicker that did
  // nothing — you had to hunt the tab row for what you had just asked to keep. The
  // concern that motivated the restore was that a pin must not silently promote the
  // preview tab you were browsing; that still holds, and it still does not happen —
  // the previous preview keeps its own preview state and is simply no longer active,
  // so the next single-click navigation reuses it exactly as before.
  await vscode.window.showTextDocument(doc, {
    viewColumn: targetColumn,
    preview: false,
    preserveFocus: false,
  });
  await vscode.commands.executeCommand('workbench.action.pinEditor');
  placement.remember(doc.uri);
}

// ── GemStone Explorer ───────────────────────────────────────────────────────
//
// A set of interconnected navigation panes that cascade left-to-right:
//   Dictionaries → Class Categories → Classes → Methods (side ▸ category ▸ sel)
// Selecting a method opens its source in an editor; the ↗ inline action (or
// right-click ▸ Open to the Side) opens it in a balanced editor group. A
// status-bar button tallies the open source editors and closes them all at once.
//
// The panes live in their own `gemstoneExplorer` sidebar container. All four share
// one controller that holds the cascade state, the current dictionary's
// class→category listing, and the selected class's per-method metadata
// (categories, override arrows, session-method flags).

// The method environment the Methods pane acts in. The pane collapses a class's
// selectors across every environment into ONE row per selector (see selectorsFor),
// so a row carries no environment of its own, and both opening and removing a row
// address environment 0. Named rather than written as a bare 0 so the places that
// depend on that assumption can be found together — notably the safe-delete
// self-send exclusion, which has to know WHICH method is going away.
const EXPLORER_METHOD_ENVIRONMENT = 0;

const EMPTY_CLASS_ROW: queries.ClassRowContents = {
  instVarNames: [],
  classVarNames: [],
  ivarsCanMoveDown: false,
};

interface ExplorerState {
  dictName?: string;
  dictIndex?: number; // 1-based symbolList position
  classCategory?: string; // undefined = show all classes in dict
  className?: string;
  // The method row the pane is showing as selected — written by a click in the pane
  // and by every cascade reveal, because reapplyPaneHighlight rebuilds the highlight
  // from it when a hidden pane reappears.
  selectedSelector?: string;
  // Context recorded from the Methods pane so New Method / New Method Category
  // land on the right side/category even without a method currently selected.
  selectedIsMeta?: boolean;
  selectedMethodCategory?: string;
}

// Per-selector metadata derived from the class's environment data.
interface SelectorInfo {
  selector: string;
  category: string; // real method category (for the source URI)
  overrideBits: number; // 1 = overrides super, 2 = overridden below
  sessionBit: number; // 0 = none, 1 = extension, 2 = override
}

// ── Tree item payload classes ───────────────────────────────────────────────

export class DictItem extends vscode.TreeItem {
  constructor(
    public readonly dictName: string,
    public readonly dictIndex: number,
  ) {
    super(dictName, vscode.TreeItemCollapsibleState.None);
    // Stable id so TreeView.reveal (used by Find Class) can locate this row.
    this.id = `d:${dictIndex}:${dictName}`;
    this.iconPath = new vscode.ThemeIcon(SYMBOLS.objectDictionary.icon);
    // Hosts the row's context menu (e.g. Remove Dictionary).
    this.contextValue = 'explorerDict';
    // Fires on every click, including one on the row already highlighted, which
    // onDidChangeSelection misses: a click refused with no dictionary selected leaves its
    // row highlighted, and clicking it again must still select it.
    this.command = { command: 'gemstone.explorer.dictClicked', title: '', arguments: [this] };
  }
}

// Class categories render as a tree keyed on '-' segments: "Announcements-Core"
// is a child of "Announcements". `fullPath` is the whole dash-joined category;
// `segment` is just this node's piece. Selecting a node shows the classes in
// that category AND all of its sub-categories (prefix match).
export class ClassCategoryItem extends vscode.TreeItem {
  constructor(
    public readonly segment: string,
    public readonly fullPath: string,
    hasChildren: boolean,
  ) {
    super(
      segment,
      hasChildren
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    this.id = `c:${fullPath}`;
    this.contextValue = 'explorerCategory';
    this.iconPath = new vscode.ThemeIcon('symbol-folder');
    if (fullPath !== segment) this.tooltip = fullPath;
  }
}

// A class row's version tag and its explanation, in one place because two panes
// render the same thing: the Classes pane (ClassItem) and the Class Hierarchy pane
// (HierarchyItem).
//
// The `v` is what makes the numbers mean something. A bare `[3/3]` reads as a count
// of anything the row might have — methods, subclasses, variables — and the tag is
// the only place the class history surfaces in the pane, so there is nothing else on
// screen to infer it from. The tooltip then says it in words for anyone still unsure.
const ACCESS_MARKS = {
  r: SYMBOLS.readsVariable.glyph,
  w: SYMBOLS.writesVariable.glyph,
  rw: SYMBOLS.readsAndWritesVariable.glyph,
} as const;

function versionTagOf(version: queries.ClassVersionInfo | undefined): string | undefined {
  return version ? `v${version.current}/${version.total}` : undefined;
}
function versionTooltipOf(
  className: string,
  version: queries.ClassVersionInfo | undefined,
): string {
  return version ? `${className} — version ${version.current} of ${version.total}` : className;
}

// Exported for the unit tests that pin the class row's expansion chevron, and for the
// Classes pane's drag controller, which carries only real class rows.
export class ClassItem extends vscode.TreeItem {
  // `hasVars` drives the expansion chevron: a class with locally-defined variables
  // of either kind opens to reveal its variable sub-tree; one with none stays flat,
  // because a chevron there would advertise variables the class does not have. Must
  // stay in step with `variableSides`, which decides the rows behind it. A class with
  // none reaches Add Variable from the "+" on this row instead (#499) — which is why
  // it also shows up in `contextValue`. Never affects the stable `id`, so
  // TreeView.reveal still matches regardless.
  constructor(
    public readonly className: string,
    hasVars = false,
    version?: queries.ClassVersionInfo,
    hasComment = false,
  ) {
    const versionTag = versionTagOf(version);
    super(
      versionTag === undefined ? className : `${className}[${versionTag}]`,
      hasVars ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    // Without this the hover just repeats the label, so `Foo[v3/3]` explained
    // `Foo[v3/3]`. Says the tag in words, and stays the plain name when untagged.
    // decorateTestRow appends its result note to a tooltip already here rather than
    // replacing it, so a test class keeps both lines.
    this.tooltip = versionTooltipOf(className, version);
    // The displayed label may carry a `[n]` version tag, but the node's identity
    // (id, click argument, ivar sub-tree) always uses the raw class name.
    this.id = `k:${className}`;
    // Two optional suffixes, each gating one button onto the rows that need it and
    // matched as optional groups by every other class action's `when` — see the
    // `explorerClass(\.novars)?(\.commented)?` clauses in package.json — so a suffix
    // only ever adds a button, never removes one. Anchored there rather than a bare
    // `^explorerClass` prefix, which would also swallow `explorerClassVar`.
    //
    // `.novars` gates the class row's "+": that button exists for the class that has
    // no variable-side rows to host one, so on a class that already has them it would
    // be a third "+" on screen doing what those rows' own two already do.
    // `.commented` gates the comment button to classes that actually have a comment
    // (#387). Its clause must match `.novars` too — it was an exact `==` test, so
    // adding a second suffix silently took the button off a commented class with no
    // variables.
    this.contextValue = `explorerClass${hasVars ? '' : '.novars'}${hasComment ? '.commented' : ''}`;
    this.iconPath = new vscode.ThemeIcon(SYMBOLS.objectClass.icon);
    // Fires on every click (selection still drives navigation separately); the
    // controller uses the timing to detect a double-click → open definition.
    this.command = {
      command: 'gemstone.explorer.classClicked',
      title: '',
      arguments: [className],
    };
  }
}

// A locally-defined instance variable, shown under its class's "instance"
// variable-side node. The pencil (inline) action renames it; selecting the row
// does not navigate.
export class IvarItem extends vscode.TreeItem {
  constructor(
    public readonly className: string,
    public readonly ivarName: string,
    // Drives the inline ▼ "Push Down" arrow: with no subclasses there's nowhere to push
    // to, so the row uses a contextValue the push-down menu doesn't match. The ▲ "Push Up"
    // and ✎ rename actions match both contextValues.
    hasSubclasses = true,
  ) {
    super(ivarName, vscode.TreeItemCollapsibleState.None);
    this.id = `k:${className}/iv:${ivarName}`;
    this.contextValue = hasSubclasses ? 'explorerIvar' : 'explorerIvarNoSubs';
    this.iconPath = new vscode.ThemeIcon(SYMBOLS.objectInstVar.icon);
    this.tooltip = `Instance variable defined in ${className}`;
  }
}

// A locally-defined class variable, shown under its class's "class" variable-side
// node. The pencil (inline) action renames it across the class and its subclasses;
// selecting the row does not navigate.
class ClassVarItem extends vscode.TreeItem {
  constructor(
    public readonly className: string,
    public readonly classVarName: string,
  ) {
    super(classVarName, vscode.TreeItemCollapsibleState.None);
    this.id = `k:${className}/cv:${classVarName}`;
    this.contextValue = 'explorerClassVar';
    this.iconPath = new vscode.ThemeIcon(SYMBOLS.objectClassVar.icon);
    this.tooltip = `Class variable defined in ${className}`;
  }
}

// The "instance" / "class" grouping node under a ClassItem that separates instance
// variables from class variables — mirroring the Methods pane's instance/class
// sides. isMeta=false holds the IvarItem rows; isMeta=true holds the ClassVarItem
// rows. A class with variables of either kind shows BOTH rows, so the inline "+" is
// reachable for the side that is still empty (#499); a class with none shows neither.
// Exported for the unit tests that pin the empty-side rendering.
export class VarSideItem extends vscode.TreeItem {
  constructor(
    public readonly className: string,
    public readonly isMeta: boolean,
    // A side with no variables renders as an empty state: no expansion caret
    // (there is nothing to open) and a dimmed "(none)" after the label. Defaults
    // to false because the reveal call sites build a node purely to address an
    // existing row by `id`, which does not encode emptiness.
    isEmpty = false,
  ) {
    super(
      isMeta ? 'class variables' : 'instance variables',
      isEmpty ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Expanded,
    );
    this.id = `k:${className}/vside:${isMeta}`;
    // Split by side so the inline "+" (Add Instance Variable) targets only the
    // instance side; the class side keeps the base token. Empty and populated
    // sides share the token: the "+" is what the row is there for when it is empty.
    this.contextValue = isMeta ? 'explorerVarSide.class' : 'explorerVarSide.instance';
    this.iconPath = new vscode.ThemeIcon(SYMBOLS.objectClass.icon);
    if (isEmpty) this.description = '(none)';
    const kind = isMeta ? 'Class variables' : 'Instance variables';
    this.tooltip = isEmpty
      ? `No ${kind.toLowerCase()} defined in ${className}`
      : `${kind} of ${className}`;
  }
}

type ClassNode = ClassItem | VarSideItem | IvarItem | ClassVarItem;

// Method pane is a 3-level tree: side ▸ method-category ▸ selector.
// Exported for unit tests that drive the New Method / category flows.
export class MethodCategoryItem extends vscode.TreeItem {
  constructor(
    public readonly isMeta: boolean,
    public readonly category: string,
    public readonly computed: boolean,
    // Open the node up front. Categories do this while a filter is active, so matches
    // show without expanding every folder by hand. (Before #387 the ALL METHODS
    // row also forced itself open as the landing view; that row is gone, so nothing is
    // expanded by default any more and the real categories start at the top.)
    forceExpanded = false,
  ) {
    super(
      category,
      forceExpanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );
    this.id = `mcat:${isMeta}:${category}`;
    this.iconPath = new vscode.ThemeIcon(computed ? 'list-flat' : 'symbol-folder');
    // Real (non-computed) protocols host the rename pencil; the computed
    // ALL/SESSION rows don't (they aren't renamable categories). The token
    // avoids the substring "explorerMethod" so it can't match the method-row
    // menu regexes.
    if (!computed) this.contextValue = 'explorerProtocol';
  }
}

const OPEN_HINT = 'Single-click previews (one reusable tab) · double-click or $(pin) keeps it open';
const SIDE_BY_SIDE_HINT = 'Click to show the source · double-click to open it for editing';

export class MethodItem extends vscode.TreeItem {
  // Set on the rows of the side-by-side lists, whose click shows the source instead of opening.
  inSideBySidePane = false;

  // A row of a side-by-side list: it expands to show its source, and its hover says so.
  // VS Code keeps a row expanded by its id, so the id names the class: without it, a method
  // expanded in one class would come up expanded, and be read, in the next class that has it.
  showInSideBySide(className: string): void {
    this.inSideBySidePane = true;
    this.id = `msel:${className}:${this.isMeta}:${this.displayCategory ?? ''}:${this.info.selector}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
    // A test result replaces the hover with a plain note, which has no hint to change.
    if (this.tooltip instanceof vscode.MarkdownString) {
      const tooltip = new vscode.MarkdownString(
        this.tooltip.value.replace(OPEN_HINT, SIDE_BY_SIDE_HINT),
      );
      tooltip.supportThemeIcons = true;
      tooltip.isTrusted = true;
      this.tooltip = tooltip;
    }
  }
  // `displayCategory` is the category node this row is shown *under* (a real
  // category, SESSION METHODS, or undefined when category grouping is off). It's
  // needed so MethodProvider.getParent can walk up for reveal().
  constructor(
    public readonly isMeta: boolean,
    public readonly info: SelectorInfo,
    public readonly displayCategory?: string,
    // The method's gemstone:// source URI, when known. Only used to carry a
    // FileDecoration (the "shown in the active editor" tint) — the label and icon
    // are still set explicitly below, so it doesn't affect how the row renders.
    // Stored as an explorerRowUri, so the editor tab's session badge stays off the row.
    resourceUri?: vscode.Uri,
    // Under an active reads:/writes:/accesses: ivar filter, the row's role for the
    // filtered ivar: 'r' (reads), 'w' (writes), or 'rw' (both). Shown as a glyph.
    accessMark?: 'r' | 'w' | 'rw',
  ) {
    super(info.selector, vscode.TreeItemCollapsibleState.None);
    this.id = `msel:${isMeta}:${displayCategory ?? ''}:${info.selector}`;
    this.resourceUri = resourceUri && explorerRowUri(resourceUri);
    // The context value carries the indicator state so the right-click menu can
    // offer superclass/subclass-implementation browsing only where an override
    // arrow is actually present (▲ overrides super, ▼ overridden below). Base
    // Senders/Implementors are always offered on the plain `explorerMethod` token.
    this.contextValue =
      'explorerMethod' +
      (info.overrideBits & 1 ? '.up' : '') +
      (info.overrideBits & 2 ? '.down' : '') +
      (info.sessionBit ? '.session' : '');

    // Indicators (tree items can't render italics, so we surface override/
    // session state via a compact glyph description + an explanatory tooltip).
    const marks: string[] = [];
    if (accessMark) marks.push(ACCESS_MARKS[accessMark]);
    if (info.overrideBits & 1) marks.push(SYMBOLS.overridesSuperclass.glyph);
    if (info.overrideBits & 2) marks.push(SYMBOLS.overriddenBelow.glyph);
    if (info.sessionBit === 1) marks.push(SYMBOLS.sessionExtension.glyph);
    if (info.sessionBit === 2) marks.push(SYMBOLS.sessionOverride.glyph);
    this.description = marks.join(' ');

    // Encode the selector/side as a command-link argument so the tooltip lines
    // below are *clickable* (a guaranteed-working path to the browse actions,
    // independent of whether the inline row buttons render).
    const arg = encodeURIComponent(JSON.stringify([{ selector: info.selector, isMeta }]));
    const cmd = (id: string) => `command:gemstone.explorer.${id}?${arg}`;

    const lines = [OPEN_HINT];
    lines.push(`[Implementors](${cmd('implementorsOf')}) · [Senders](${cmd('sendersOf')})`);
    if (info.overrideBits & 1) {
      lines.push(
        `[${SYMBOLS.overridesSuperclass.glyph} Superclass implementors](${cmd('superImplementors')}) — overrides a superclass method`,
      );
    }
    if (info.overrideBits & 2) {
      lines.push(
        `[${SYMBOLS.overriddenBelow.glyph} Subclass overrides](${cmd('subOverrides')}) — overridden in a subclass`,
      );
    }
    if (info.sessionBit === 1)
      lines.push(
        `${SYMBOLS.sessionExtension.glyph} session method (extension — adds new behavior)`,
      );
    if (info.sessionBit === 2)
      lines.push(
        `${SYMBOLS.sessionOverride.glyph} session method (overrides a persistent base method)`,
      );
    const tooltip = new vscode.MarkdownString(lines.join('\n\n'));
    tooltip.supportThemeIcons = true;
    tooltip.isTrusted = true; // required for command: links to be clickable
    this.tooltip = tooltip;

    if (info.sessionBit) {
      this.iconPath = new vscode.ThemeIcon(
        SYMBOLS.sessionMethodIcon.icon,
        new vscode.ThemeColor(SYMBOLS.sessionMethodIcon.color),
      );
    } else if (isMeta) {
      this.iconPath = new vscode.ThemeIcon(
        SYMBOLS.objectClassMethod.icon,
        new vscode.ThemeColor(SYMBOLS.objectClassMethod.color),
      );
    } else {
      this.iconPath = new vscode.ThemeIcon(SYMBOLS.objectMethod.icon);
    }

    // Fires on every click (a re-click of the already-selected row too, which
    // onDidChangeSelection misses). Selection still drives the single-click
    // preview open; the controller uses this hook's timing to detect a
    // double-click and promote that preview to a permanent tab.
    this.command = {
      command: 'gemstone.explorer.methodClicked',
      title: '',
      arguments: [this],
    };
  }
}

// A "filter chip" root row shown while a pane's filter is active: a funnel icon,
// the label "Filter:", and the pattern in grey description text — visually
// distinct from method/selector rows. Clicking it re-runs the pane's filter
// button; its inline × clears the filter. Carries the owning view id so one
// clear command serves every pane.
//
// The label keeps its colon: seeing the pattern is easy, but NOTICING that a
// filter is on at all is the hard part, and "Filter: foo*" reads as a statement
// about the pane where a bare "Filter foo*" reads like a button (#387).
export class FilterChipItem extends vscode.TreeItem {
  constructor(
    public readonly viewId: string,
    pattern: string,
  ) {
    super('Filter:', vscode.TreeItemCollapsibleState.None);
    this.id = `filterchip:${viewId}`;
    this.description = pattern;
    this.iconPath = new vscode.ThemeIcon('filter-filled');
    this.contextValue = 'explorerFilterChip';
    // The Methods pane has no filter editor to re-open — its button opens VS Code's own
    // find box, which narrows the rows this filter has already selected rather than editing
    // the filter itself. A Methods filter therefore comes from an instance-variable row's
    // context menu, and × (or re-running that menu item) is how it changes.
    this.tooltip =
      viewId === VIEW_METHODS
        ? `Active filter: ${pattern} — click to search within it, ${SYMBOLS.close.glyph} to clear`
        : `Active filter: ${pattern} — click to edit, ${SYMBOLS.close.glyph} to clear`;
    this.command = { command: `${viewId}.filter`, title: '' };
  }
}

type MethodNode = MethodCategoryItem | MethodItem | MethodSourceLineItem | FilterChipItem;

/**
 * What to say on a hierarchy row whose class the symbol list no longer binds.
 *
 * It names the failed-refactoring case explicitly, because that is the one where the recourse is
 * immediate and specific: Undo puts the parent's old version back and the subtree is whole again.
 * After a hand redefinition the same row means something different -- the user redefined the
 * class themselves and the subclasses simply have not been carried across -- and Undo there is
 * about their own earlier edit, which may not be what they want at all. Same row, same words up
 * to that point, and the difference is worth the sentence.
 */
/**
 * Refuse a command on a hierarchy row the symbol list no longer binds, saying which of the two
 * things happened rather than letting the query come back with "not a class: Object".
 *
 * The commands here all address a class THROUGH a dictionary, which is what makes them right for
 * a shadowed name (#396) and what leaves them nothing to say about a class no dictionary holds.
 * Answers true when the caller should stop.
 */
function declineIfUnbound(item: ClassItem | HierarchyItem, what: string): boolean {
  if (!(item instanceof HierarchyItem) || item.binding === 'bound') return false;
  const why =
    item.binding === 'superseded'
      ? `${item.className} here is an older version of the class — the name now binds a newer one, ` +
        'and no dictionary holds this one. A refactoring that failed part-way leaves exactly this: ' +
        'Undo reverses it and puts the subtree back together.'
      : item.binding === 'aliased'
        ? `${item.className} here is held only under another name, so no dictionary reaches it ` +
          `as ${item.className}. Browse it through the name it is bound under.`
        : `No class named ${item.className} is bound in any dictionary; it has been removed.`;
  void vscode.window.showWarningMessage(`${what} is not available here. ${why}`);
  return true;
}

// The dictionary note for each move-destination row: its dictionary's name, plus its SymbolList
// position when another row has the same class name in a dictionary of the same name — the one
// case where the name alone still leaves two rows reading alike.
function dictionaryLabels(rows: { className: string; dictName: string; dictIndex?: number }[]) {
  return rows.map((r) => {
    if (!r.dictName) return '';
    const twin = rows.some(
      (o) => o !== r && o.className === r.className && o.dictName === r.dictName,
    );
    return twin && r.dictIndex ? `${r.dictName} (${r.dictIndex})` : r.dictName;
  });
}

function hierarchyRowKey(
  className: string,
  dictIndex: number | undefined,
  dictName: string,
): string {
  return `${dictIndex ?? dictName}:${className}`;
}

// ── Hierarchy pane ───────────────────────────────────────────────────────────
// Shows the selected class's lineage: superclasses (root-first) → the class
// itself → its immediate subclasses. Clicking any row navigates to that class.
// Exported so the Explorer controller tests can construct a genuine hierarchy-node item — the
// insert/extract-superclass handlers branch on `instanceof HierarchyItem` to resolve the dictionary.
export class HierarchyItem extends vscode.TreeItem {
  constructor(
    public readonly className: string,
    public readonly dictName: string,
    public readonly role: 'ancestor' | 'self' | 'subclass',
    // Position in the ancestor→self chain; -1 for subclasses.
    public readonly chainIndex: number,
    hasChildren: boolean,
    // The class's position in its class history, when it has more than one version
    // (same rule as the Classes pane). Rendered as a `[vcurrent/total]` tag on the
    // label and spelled out in the tooltip; never affects the id.
    version?: queries.ClassVersionInfo,
    // The 1-based SymbolList position of the dictionary that binds this class, when the hierarchy
    // query could place it. Two dictionaries can share a name, so `dictName` alone lands on the
    // first of them (#396).
    public readonly dictIndex?: number,
    // Whether the symbol list still binds this class object under its own name. A SUPERSEDED row
    // is a real class -- it is this subclass's actual superclass -- that the name no longer
    // points at, so every command scoped by dictionary has nowhere to send it.
    public readonly binding: 'bound' | 'aliased' | 'superseded' | 'unbound' = 'bound',
  ) {
    const versionTag = versionTagOf(version);
    super(
      versionTag === undefined ? className : `${className}[${versionTag}]`,
      hasChildren ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
    );
    this.tooltip = versionTooltipOf(className, version);
    // A row nothing binds says so on its face, and says it in full on hover. Without this the
    // row is indistinguishable from any other ancestor, and every command on it failed with
    // "not a class" -- which reads as a broken tool rather than as what it is.
    if (binding !== 'bound') {
      this.description = unboundHierarchyMarker(binding);
      this.tooltip = unboundHierarchyTooltip(className, binding);
    }
    // The dictionary position is part of the id: every subclass has chainIndex -1, so two
    // same-named subclasses from different dictionaries would otherwise share one, which a tree
    // view refuses outright.
    this.id = `h:${role}:${chainIndex}:${dictIndex ?? ''}:${className}`;
    // A separate context value so the menus that cannot act on an unbound class are withheld
    // rather than offered and then refused.
    this.contextValue = binding === 'bound' ? 'explorerHierClass' : 'explorerHierClassUnbound';
    // The current class is shown by keeping it *selected* in this pane (synced
    // with the Classes pane), so no extra "current" label is needed; up/down
    // arrows distinguish superclasses from subclasses.
    this.iconPath = new vscode.ThemeIcon(
      role === 'self'
        ? 'symbol-class'
        : role === 'ancestor'
          ? SYMBOLS.superclassRow.icon
          : SYMBOLS.subclassRow.icon,
    );
  }

  /** How to address this class's dictionary in a query: its position when known, else its name. */
  get dictRef(): number | string {
    return this.dictIndex ?? this.dictName;
  }
}

// The browse commands accept either a tree item (inline button / right-click) or
// a plain {selector, isMeta} payload (from a tooltip command: link, which can
// only carry JSON). Normalize both to the selector + side.
// Payload carried while dragging a method (same-window drag keeps the object).
interface MethodDragPayload {
  selector: string;
  isMeta: boolean;
  category: string;
  className: string;
  dictName: string;
  dictIndex: number;
}
const METHOD_MIME = 'application/vnd.gemstone.explorermethod';

// A class row being dragged from the Classes pane onto a Class Categories row.
interface ClassDragPayload {
  className: string;
  // The category the class is in RIGHT NOW, so a drop onto that same category is a
  // no-op rather than a pointless server round-trip.
  category: string | undefined;
  dictIndex: number;
}
const CLASS_MIME = 'application/vnd.gemstone.explorerclass';

// A class picker that filters by PREFIX on the class name as the user types. VS Code's
// default showQuickPick does fuzzy SUBSTRING matching — typing "Z" would also surface
// "AZure" / "BtreeOptimiZed" (a 'z' anywhere) — which reads as random. Here we own the
// items and prefix-filter them ourselves (matchOnDescription/Detail off), so "Z" shows
// only Z… classes. Returns the chosen entry, or undefined if dismissed.
async function pickClassByPrefix(
  entries: queries.ClassNameEntry[],
  title: string,
): Promise<queries.ClassNameEntry | undefined> {
  type Item = vscode.QuickPickItem & { entry: queries.ClassNameEntry };
  const all: Item[] = entries.map((e) => ({
    label: e.className,
    description: e.dictName,
    entry: e,
  }));
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = title;
  qp.placeholder = 'Type the start of the destination class name…';
  qp.matchOnDescription = false;
  qp.matchOnDetail = false;
  qp.items = all;
  qp.onDidChangeValue((value) => {
    qp.items = all.filter((it) => matchesClassPrefix(it.label, value));
  });
  try {
    return await new Promise<queries.ClassNameEntry | undefined>((resolve) => {
      qp.onDidAccept(() => {
        resolve(qp.selectedItems[0]?.entry);
        qp.hide();
      });
      qp.onDidHide(() => resolve(undefined));
      qp.show();
    });
  } finally {
    qp.dispose();
  }
}

// Unchecking a method in the rename-instance-variable preview does not "leave it
// alone" — the class is re-versioned, and a method that isn't carried onto the new
// version is gone. Deleting a method can be exactly what the user wants, but it
// should never be a surprise, so name the casualties and make them say yes.
async function confirmDroppedMethods(labels: string[]): Promise<boolean> {
  const shown = labels.slice(0, 5).join(', ');
  const more = labels.length > 5 ? ` (+${labels.length - 5} more)` : '';
  const DELETE = 'Delete Them';
  const choice = await vscode.window.showWarningMessage(
    `${labels.length} unchecked method${labels.length === 1 ? '' : 's'} will be DELETED, not ` +
      `left unchanged: ${shown}${more}. Renaming reshapes the class, and a method that isn't ` +
      'recompiled cannot be carried onto the new version.',
    { modal: true },
    DELETE,
  );
  return choice === DELETE;
}

// One open method-history viewer, tracked so a compile elsewhere can refresh it and
// so a repeat request reveals the existing tab instead of opening a duplicate.
interface MethodHistoryPanelEntry {
  sessionId: number;
  className: string;
  selector: string;
  isMeta: boolean;
  // The dictionary the panel was opened against. Part of the panel's identity: two
  // classes with the same name in different SymbolDictionaries are different methods
  // and get their own tab, rather than one revealing the other's history.
  dict: number | string | undefined;
  panel: vscode.WebviewPanel;
  refresh: () => void;
}

/** What a method removal judges its rows against: the class it started on, the dictionary
 *  that resolves it, and the method list the rows came from. Captured at the click, so a
 *  removal that waits its turn or on a whole-image scan cannot judge its rows against a pane
 *  the user has since moved. */
interface RemovalTarget {
  className: string;
  dictIndex: number | undefined;
  envLines: queries.EnvCategoryLine[];
}

/** A method removal's target with its session, taken when the removal is clicked. */
interface MethodRemovalPlace extends RemovalTarget {
  session: ActiveSession;
}

/** What a removal's "was not removed" notice names. */
type RemovalNotice = Pick<SafeDeleteTarget, 'kind' | 'label'>;

/** What a guarded delete's reference scan found (see `scanReferences`). */
interface ReferenceScan {
  references: queries.MethodSearchResult[];
  scanFailed?: string;
  truncated: boolean;
}

type MethodCommandArg = MethodItem | { selector: string; isMeta: boolean } | undefined;
function methodArg(arg: MethodCommandArg): { selector: string; isMeta: boolean } | undefined {
  if (arg instanceof MethodItem) return { selector: arg.info.selector, isMeta: arg.isMeta };
  if (arg && typeof arg.selector === 'string')
    return { selector: arg.selector, isMeta: !!arg.isMeta };
  return undefined;
}

// The MethodItem set a tree command should act on. VS Code passes a multi-select
// command (focusedItem, allSelectedItems); prefer the full selection, falling back to
// the focused row when the array is absent (single-select / palette). Non-method nodes
// are filtered out.
function methodSelection(
  item: MethodItem | undefined,
  selected: MethodItem[] | undefined,
): MethodItem[] {
  const source = Array.isArray(selected) && selected.length > 0 ? selected : item ? [item] : [];
  return source.filter((n): n is MethodItem => n instanceof MethodItem);
}

// The rows a context-menu command acts on. The selection wins when the right-clicked row is
// part of it; VS Code does not select a row right-clicked outside the selection, so that row
// means itself alone.
function rowsToActOn<T>(
  node: unknown,
  selection: unknown[] | undefined,
  isRow: (n: unknown) => n is T,
): T[] {
  const selected = (Array.isArray(selection) ? selection : []).filter(isRow);
  if (isRow(node) && !selected.includes(node)) return [node];
  return selected.length > 0 ? selected : isRow(node) ? [node] : [];
}
const isMethodItem = (n: unknown): n is MethodItem => n instanceof MethodItem;
const isIvarItem = (n: unknown): n is IvarItem => n instanceof IvarItem;

const reportRunTestsFailure = (e: unknown) => {
  void vscode.window.showErrorMessage(`Run tests failed: ${messageOf(e)}`);
};

const reportPushFailure = (direction: PushDirection) => (e: unknown) => {
  void vscode.window.showErrorMessage(`Push ${direction} failed: ${messageOf(e)}`);
};

// Views the controller updates with the current selection (shown as the greyed
// description beside each pane title).
interface ExplorerViews {
  // The filterable panes can each lead with a FilterChipItem row (MethodNode
  // already includes it).
  dict: vscode.TreeView<DictItem | FilterChipItem>;
  category: vscode.TreeView<ClassCategoryItem | FilterChipItem>;
  klass: vscode.TreeView<ClassNode | FilterChipItem>;
  hierarchy: vscode.TreeView<HierarchyItem>;
  method: vscode.TreeView<MethodNode>;
  instanceMethod?: vscode.TreeView<MethodNode>;
  classMethod?: vscode.TreeView<MethodNode>;
}

// The selection-bearing Explorer panes, named as `ExplorerViews` names them.
type ExplorerPane = keyof ExplorerViews;

// Whether to fire the one-time "how to keep methods open" hint. It fires the first
// time a single-click preview REPLACES a different previously previewed method —
// the moment the reused preview tab makes a first method appear to be lost. Not on
// the very first open (nothing has been replaced yet), not when re-opening the same
// method, and never once it has been shown.
export function shouldHintKeepMethodsOpen(
  prevKey: string | undefined,
  key: string,
  alreadyShown: boolean,
): boolean {
  return !alreadyShown && prevKey !== undefined && prevKey !== key;
}

// What to do about a category that still holds methods. One string, because the same
// situation is caught in two places — the pane's own count before the round trip, and
// the doit's re-count during it — and which one gets there first is an accident of
// timing that must not decide whether the user is told what to do next.
function stillHoldsAdvice(methodCount: number): string {
  return `move or delete ${methodCount === 1 ? 'it' : 'them'} first, then remove the category.`;
}

// Why a method-category removal was refused, in the user's terms. Every branch
// means nothing was removed.
function refusalMessage(
  result: Extract<RemoveCategoryResult, { removed: false }>,
  className: string,
  category: string,
): string {
  switch (result.reason) {
    case 'has-methods':
      return (
        `'${category}' now holds ${result.methodCount} ` +
        `method${result.methodCount === 1 ? '' : 's'} — nothing was removed; ` +
        stillHoldsAdvice(result.methodCount)
      );
    case 'no-category':
      return `${className} no longer has a method category '${category}'.`;
    case 'no-class':
      return `Couldn't resolve ${className} to remove the method category '${category}'.`;
    case 'not-removed':
      return `GemStone kept the method category '${category}' on ${className}.`;
    case 'unrecognized':
      // We could not read the stone's reply, so we do not know what it did — say
      // that, and carry the raw text, rather than reporting the removal as refused
      // and claiming knowledge of GemStone's behaviour we do not have.
      return (
        `Couldn't understand GemStone's answer while removing the method category ` +
        `'${category}' from ${className}, so it may or may not be gone: ${result.raw}`
      );
  }
}

// ── Controller ───────────────────────────────────────────────────────────────

/** The last-known outcome of one test class or test method, as the Explorer needs it. */
export interface ExplorerTestResult {
  outcome: 'running' | 'passed' | 'failed' | 'error';
  /** Running results only: whether the run can be broken. False under the debugger,
   *  which owns the suspended gem and ends it with its own Terminate. */
  stoppable?: boolean;
  /** The code changed since this ran, so it describes something no longer in the stone. */
  stale?: boolean;
}

/**
 * What the Explorer needs from the SUnit controller to show test affordances on
 * its rows. Narrow on purpose — the Explorer neither runs tests nor knows how
 * they run; it marks the rows that can be run and paints the last outcome.
 */
export interface ExplorerSunitHooks {
  isTestClass(dictName: string, className: string): boolean;
  /** True when a URI is the document a test item points at. Lets the Explorer leave its
   *  panes alone for a Testing-view row click, which is an open it did not cause. */
  isTestItemUri(uri: vscode.Uri): boolean;
  resultFor(dictName: string, className: string, selector?: string): ExplorerTestResult | undefined;
  onDidChangeResults: vscode.Event<void>;
  /** Select and scroll to this class, or one of its test methods, in the Testing view.
   *  False when there is nothing there to reveal. */
  revealInTestExplorer(dictName: string, className: string, selector?: string): Promise<boolean>;
}

/**
 * The row icon for an outcome. A stale result keeps its shape but is dimmed to a
 * muted grey: what it says was true of code that has since been recompiled, so it
 * should read as "was passing" rather than "is passing". Deliberately NOT the
 * queued yellow — that colour already means "skipped" in the Testing view and
 * most IDEs, so a stale pass in yellow reads as a test that never ran.
 */
function testResultIcon(result: ExplorerTestResult): vscode.ThemeIcon {
  if (result.outcome === 'running') return new vscode.ThemeIcon(SYMBOLS.statusWorking.icon);
  const [icon, color] =
    result.outcome === 'passed'
      ? ['pass', 'testing.iconPassed']
      : result.outcome === 'failed'
        ? ['error', 'testing.iconFailed']
        : ['warning', 'testing.iconErrored'];
  return new vscode.ThemeIcon(
    icon,
    new vscode.ThemeColor(result.stale ? 'disabledForeground' : color),
  );
}

/**
 * The selector-shape half of "SUnit would run this": an instance-side unary
 * selector beginning with 'test'. Matches GemStone's own `TestCase>>testSelectors`.
 * The class-level check (a discovered TestCase subclass) is the caller's — see
 * ExplorerController.isTestSelector and decorateTestRow, which share this so the
 * rule lives in exactly one place.
 */
function isTestSelectorShape(isMeta: boolean, selector: string): boolean {
  return !isMeta && selector.startsWith('test') && !selector.includes(':');
}

function testResultTooltip(result: ExplorerTestResult): string {
  const said =
    result.outcome === 'running'
      ? 'Running…'
      : result.outcome === 'passed'
        ? 'Last run: passed'
        : result.outcome === 'failed'
          ? 'Last run: failed'
          : 'Last run: error';
  return result.stale && result.outcome !== 'running'
    ? `${said} — before the code was recompiled`
    : said;
}

/**
 * What the Explorer remembers about an editor it opened, so the focus event that open fires
 * can be recognised and ignored (`selfOpenedUris`).
 *
 * Not the URI string: the editor can hand back a URI that names the same method spelled
 * differently -- the default environment written out as `env=0`, the query reordered -- and a
 * string match then missed the Explorer's own open and re-revealed the row under the click.
 * So a method or definition is keyed by what it IS, read through `parseUri`. The category is
 * left out: it is where the method is filed, not which method it is. Anything that will not
 * parse falls back to the string.
 */
export function selfOpenKey(uri: vscode.Uri): string {
  let p: ParsedUri;
  try {
    p = parseUri(uri);
  } catch {
    return uri.toString();
  }
  const where = `${p.sessionId}|${p.dictName}|${'dictIndex' in p ? (p.dictIndex ?? '') : ''}`;
  if (p.kind === 'method') {
    const side = p.isMeta ? 'class' : 'instance';
    return `method|${where}|${p.className}|${side}|${p.selector}|${p.environmentId}|${p.base}|${p.diffView}`;
  }
  if (p.kind === 'definition' || p.kind === 'comment') return `${p.kind}|${where}|${p.className}`;
  return uri.toString();
}

/** A class's lineage as the Hierarchy pane shows it. */
interface ClassHierarchy {
  /** Superclasses from the root down, then the class itself. */
  chain: queries.ClassHierarchyEntry[];
  subs: queries.ClassHierarchyEntry[];
}

const noHierarchy = (): ClassHierarchy => ({ chain: [], subs: [] });

/**
 * How soon after a row click that was dropped a report of a click on the same row counts as
 * that click's second report rather than a click of its own, timed from the click: a slow read
 * can drop it long after. Measured on Linux with a local stone:
 * the second report came 0.3–2.9 ms after the first (about 30 clicks), and the fastest
 * deliberate repeat click 165 ms after the one before. Some clicks are reported only once, so
 * a window as long as a quick repeat click would swallow it.
 */
export const SECOND_REPORT_MS = 50;

/** A row whose click reads GemStone: a dictionary, a class, or a Hierarchy node. */
type ClickedRow = ClassItem | DictItem | HierarchyItem;

function sameRow(a: ClickedRow, b: ClickedRow): boolean {
  if (a instanceof HierarchyItem) return b instanceof HierarchyItem && a.id === b.id;
  if (a instanceof ClassItem) return b instanceof ClassItem && a.className === b.className;
  return b instanceof DictItem && a.dictName === b.dictName && a.dictIndex === b.dictIndex;
}

function samePane(a: ClickedRow, b: ClickedRow): boolean {
  return paneOf(a) === paneOf(b);
}

function paneOf(row: ClickedRow): 'hierarchy' | 'class' | 'dict' {
  if (row instanceof HierarchyItem) return 'hierarchy';
  return row instanceof ClassItem ? 'class' : 'dict';
}

/**
 * How a click waits for a run holding its session: with its pane's progress bar, from the
 * moment it starts to wait until `done`, which the caller calls however the click ends.
 */
function clickWait(
  viewId: string,
  withdraw: vscode.CancellationToken,
  session: ActiveSession | undefined,
): { wait: queries.ClickWait; done: () => void } {
  let done!: () => void;
  const ended = new Promise<void>((resolve) => (done = resolve));
  let shown = false;
  const onWaitForRun = (): void => {
    if (shown) return;
    shown = true;
    void vscode.window.withProgress({ location: { viewId } }, () => ended);
  };
  // A click can wait behind another click before it reaches the session; it is waiting for
  // the run all the same.
  if (session && runHolds(session) && !queuedReadHolds(session)) onWaitForRun();
  return { wait: { withdraw, onWaitForRun }, done };
}

/** Cancels `source`, and answers a fresh one to take its place. */
function renewed(source: vscode.CancellationTokenSource): vscode.CancellationTokenSource {
  source.cancel();
  source.dispose();
  return new vscode.CancellationTokenSource();
}

// A read that failed with a BrowserQueryError has already given the busy notice or logged
// its error, and a cancelled one was the user's choice. So was one whose session the user
// left while it ran (logged out of or switched away from): it fails with the session gone.
function logClickFailure(e: unknown, sessionLeft: boolean): void {
  if (sessionLeft || e instanceof queries.BrowserQueryError || e instanceof NbCancelledError)
    return;
  logWarning(`Explorer click failed: ${e instanceof Error ? e.message : String(e)}`);
}

// Tells the user a command's read failed, unless the busy notice already said why, the read
// was taken back, or the user left the session.
function warnUnlessQuiet(e: unknown, what: string, sessionLeft: boolean): void {
  if (sessionLeft || queries.isQuietEnding(e)) return;
  void vscode.window.showWarningMessage(`${what}: ${e instanceof Error ? e.message : String(e)}`);
}

/** How a refused or cancelled read reads once VS Code has passed it back to `openTextDocument`. */
const QUIET_OPEN_FAILURES = [
  SESSION_BUSY_MESSAGE,
  RUN_IN_PROGRESS_MESSAGE,
  new NbCancelledError().message,
];

function hierarchyFrom(entries: queries.ClassHierarchyEntry[]): ClassHierarchy {
  const supers = entries.filter((e) => e.kind === 'superclass');
  const self = entries.find((e) => e.kind === 'self');
  // chain = superclasses (root-first) then the class itself (last element).
  return {
    chain: self ? [...supers, self] : supers,
    subs: entries.filter((e) => e.kind === 'subclass'),
  };
}

/** What selecting a class shows: its methods and its lineage. */
interface ClassSelection {
  envLines: queries.EnvCategoryLine[];
  hierarchy: ClassHierarchy;
}

/** Where revealClass puts the panes. */
interface RevealTarget {
  dictName: string;
  dictIndex: number;
  className: string;
}

interface RevealOptions {
  revealMethod?: { selector: string; isMeta: boolean };
  /** Reveal the method row with the tree's focus rather than leaving it in the
   *  editor -- see revealMethodRow. Only an explicit "take me there" gesture sets
   *  it; it is threaded through rather than kept on the controller so a sync that
   *  overlaps one cannot read it by accident. */
  keepTreeFocus?: boolean;
  /** Select the class's own category, overriding the rule in commitReveal. Only a class
   *  just created from the New Class template asks for it. */
  selectOwnCategory?: boolean;
  /** The dictionary's classes and row details, when the caller has just read them. */
  listing?: DictSelection;
  /** Takes back the reveal's reads while they wait for a run; by default a session switch does. */
  withdraw?: vscode.CancellationToken;
  /** When the command revealing it started, if before this call; see overtakes. */
  since?: CommandStart;
}

/** What a command started against, so a newer click or a move of the dictionaries overtakes it. */
interface CommandStart {
  clicks: number;
  moves: number;
}

/** How a command's dictionary selection ended. */
type DictOutcome = 'selected' | 'missing' | 'busy' | 'failed' | 'overtaken';

/** A row click whose reads haven't answered yet. */
interface PendingClick {
  item: ClickedRow;
  /** When the click was made, as `Date.now()`. */
  startedAt: number;
  /** Settles once the click has been committed or dropped; never rejects. */
  done: Promise<void>;
  /** A move-back took the pane's highlight off this click's row while it read. */
  highlightMoved?: boolean;
  /** Takes the click back out of the session's queue while it waits for a run. */
  withdraw: vscode.CancellationTokenSource;
}

/** A method open whose source hasn't been read yet. */
interface MethodOpening {
  uri: string;
  mode: OpenSourceMode;
  /** The method selected before the first of the opens overlapping this one. */
  selectorBefore: string | undefined;
  /** Settles with whether the method opened; never rejects. */
  done: Promise<boolean>;
  /** Why it didn't open. */
  error?: unknown;
  /** Takes the open back while it waits for a run. */
  withdraw: vscode.CancellationTokenSource;
}

/** What the Classes pane shows on each class row of a dictionary, besides its name. */
interface ClassRowMetadata {
  definedIvarCounts: Map<string, number>;
  definedClassVarCounts: Map<string, number>;
  classVersions: Map<string, queries.ClassVersionInfo>;
}

const noClassRowMetadata = (): ClassRowMetadata => ({
  definedIvarCounts: new Map(),
  definedClassVarCounts: new Map(),
  classVersions: new Map(),
});

// `read`'s answer. When a run refuses it, what `kept` answers (what is already shown for the same
// target, if anything) or else `empty`, with `refused` set. Any other failure answers `empty`.
function readOrKeep<T>(
  read: () => T,
  kept: () => T | undefined,
  empty: () => T,
): { value: T; refused: boolean } {
  try {
    return { value: read(), refused: false };
  } catch (e) {
    const refused = queries.isBusyRefusal(e);
    return { value: (refused ? kept() : undefined) ?? empty(), refused };
  }
}

/** What selecting a dictionary shows: its classes and the details on their rows. */
interface DictSelection {
  entries: queries.ClassCategoryEntry[];
  metadata: ClassRowMetadata;
}

function selectionOf({ entries, ...metadata }: queries.DictionaryListing): DictSelection {
  return { entries, metadata };
}

/** What a refactoring editor says above the assistant's suggestion. */
function suggestionNote(
  scope: keyof typeof SCOPE_WORDS,
  why: string | undefined,
  what: 'name' | 'signature',
): string {
  return (
    `Suggested by the Jasper Assistant, in ${SCOPE_WORDS[scope]}.${why ? ` ${why}` : ''} ` +
    `Change the ${what} or the scope if you like, then preview.`
  );
}

export class ExplorerController {
  readonly state: ExplorerState = {};
  // className → category for the current dictionary; fetched once per dict.
  // Assign through the accessor pair, never to the backing field: the setter derives
  // `commentedClasses` from the entries, so every reassignment (dict switch, refresh,
  // class create/rename, comment edit — see onClassCommentSaved, which reassigns a
  // locally-flipped copy rather than mutating an entry) keeps that set in step with
  // no site to forget.
  private classCategoryEntriesStore: queries.ClassCategoryEntry[] = [];
  // The commented subset of the above, as a set. `classHasComment` is asked once per
  // class ROW, so scanning the entries there made the Classes pane quadratic in class
  // count (~300k comparisons for the 769 classes in Globals, on every render). A set
  // lookup puts it back alongside the O(1) map reads its two row siblings do
  // (`classHasDefinedVars`, `classVersion`).
  private commentedClasses = new Set<string>();
  private get classCategoryEntries(): queries.ClassCategoryEntry[] {
    return this.classCategoryEntriesStore;
  }
  private set classCategoryEntries(entries: queries.ClassCategoryEntry[]) {
    this.classCategoryEntriesStore = entries;
    this.commentedClasses = new Set(entries.filter((e) => e.hasComment).map((e) => e.className));
  }
  // className → count of locally-defined instance variables, for the current
  // dictionary; fetched once per dict so class rows know whether to show an
  // expansion chevron. What an expanded row shows is fetched lazily, see classRow.
  private definedIvarCounts = new Map<string, number>();
  // Same, for locally-defined CLASS variables.
  private definedClassVarCounts = new Map<string, number>();
  // A removal's search leaves the editor free, so its 🗑 can be clicked again before it is done.
  // The repeat is dropped rather than searching and deleting a second time.
  private readonly removalsUnderway = new InFlightGuard();
  // Method, class and class-variable removals run whole, one at a time: each checks and deletes
  // with blocking calls, which another removal's search would have refused. Not an instance
  // variable's: it waits on its preview panel, and checks and deletes without blocking.
  private readonly removalsInTurn = new OneAtATime();
  // Holds the fetch from the moment a class is first asked for, not just its answer: a
  // class row and its two side rows ask at once, and must share one query. A fetch
  // started before the class list reloaded fills nothing, since clearing drops it.
  private readonly classRows = new Map<string, Promise<queries.ClassRowContents>>();
  // Counts how often classRows was cleared, so a fetch still queued from before skips its
  // query instead of making the fresh rows wait behind an answer nobody keeps.
  private classRowsCleared = 0;
  // Takes back the row reads still waiting for a run when the class list reloads.
  private classRowsWithdraw = new vscode.CancellationTokenSource();
  // Takes back a refresh's reads still waiting for a run when a newer refresh or a session
  // switch makes them pointless.
  private refreshWithdraw = new vscode.CancellationTokenSource();
  // Takes back a command's or an edit's reads still waiting for a run when the session changes.
  private sessionWithdraw = new vscode.CancellationTokenSource();
  // Takes back a Back, Forward or history jump still waiting for a run.
  private landingWithdraw = new vscode.CancellationTokenSource();
  // How many jumps, their wait over, drive the panes: the clicks they make are their own,
  // and must not take the newest back. A count, since an older jump can still be landing.
  private jumpsLanding = 0;
  private readonly reads = new OneAtATime();
  // The row click still waiting for its reads. Only this one may commit: a newer click
  // replaces it, and every commit clears it, so a jump made meanwhile wins too. A click that
  // stops being pending is withdrawn, lest it wait for a run only to be thrown away.
  private currentClick: PendingClick | undefined;
  private get pendingClick(): PendingClick | undefined {
    return this.currentClick;
  }
  private set pendingClick(click: PendingClick | undefined) {
    if (this.currentClick !== click) this.currentClick?.withdraw.cancel();
    this.currentClick = click;
  }
  // The latest row click dropped, and when, so its second report is not read as a new click.
  private droppedClick: { item: ClickedRow; at: number } | undefined;
  // Counts the refreshes that found the dictionaries at new positions. A dictionary click reads
  // by the clicked row's index, which such a refresh shifts to another dictionary, so a click
  // that read across one is dropped.
  private dictionaryMoves = 0;
  // Counts the user's clicks on a new row, so a command that read across one gives way to it.
  // A click on the row already selected isn't counted: VS Code reports the Explorer's own
  // reveals that way too.
  private clicksMade = 0;
  // Counts refreshes, so an older one still reading knows a newer one has started.
  private refreshes = 0;
  // Rows being highlighted again because the pane highlights another row (a dropped
  // click's move-back, or a committed click's row after one). The move fires the pane's
  // selection event like a user's click would, and it can arrive after the user has
  // clicked another row; startClick must not read it as the user going back.
  private readonly rowsBeingRehighlighted = new Set<ClickedRow>();
  // className → {current,total} position in its class history, for classes with
  // more than one version in the current dictionary; fetched once per dict so a
  // reshaped class row can render `Foo[2/3]`. Single-version classes are absent
  // (they render with no version tag).
  private classVersions = new Map<string, queries.ClassVersionInfo>();
  // Per-method metadata for the selected class; fetched once per class.
  private envLines: queries.EnvCategoryLine[] = [];
  // Per-method instance-variable read/write map for the selected class, keyed
  // `${isMeta}:${selector}`. Lazily loaded (only when a reads:/writes:/accesses:
  // filter is actually used); see methodIvarAccess. Cache validity is tied to the
  // `envLines` array *identity* — envLines is replaced on every method-list reload
  // (class switch, refresh, post-edit reloadIfCurrent), so a changed reference
  // means the class's methods may have changed and the map must be rebuilt. This
  // auto-invalidates without having to touch each envLines-assignment site.
  private ivarAccessCache?: {
    envLines: queries.EnvCategoryLine[];
    map: Map<string, queries.MethodInstVarAccess>;
  };
  private views?: ExplorerViews;
  // Per session, the reads a run refused that nothing has read since. Read again once the
  // session is free; a click or a refresh that reads one in the meantime takes it off.
  private readonly refusedReads = new Map<number, Set<RefusedRead>>();
  private readonly retryWhenFree: RetryWhenFree;
  // The names the Dictionaries pane last showed, kept on screen while a run refuses a redraw.
  private shownDictionaries?: { sessionId: number; names: string[] };
  // The dictionary the class rows' details were read for, and the class and dictionary the
  // Hierarchy pane's rows were read for: a read a run refuses keeps them only for the same target.
  private rowDetailsDictIndex: number | undefined;
  private hierarchyFor: { className: string | undefined; dictIndex: number | undefined } = {
    className: undefined,
    dictIndex: undefined,
  };
  // Classes whose own Hierarchy row the user collapsed (see revealHierarchySelf), by dictionary and
  // name: the row's id also carries its chain position, which changes with the class selected.
  // Cleared by reset(): a dictionary position means nothing in another session.
  private readonly hierarchyCollapsedByUser = new Set<string>();
  // Active filter pattern per pane (view id → pattern); empty/absent = no filter.
  private readonly filters = new Map<string, string>();
  // The pane whose filter input is currently open (so its header shows the
  // live "Filter: …" label while typing, even if a method is already selected).
  private filteringView?: string;
  // The open filter input, if any, and the way to close it as ACCEPTED. Set by
  // beginFilter, used by commitFilterInput when a row click ends the filtering.
  private openFilterBox?: LiveFilterBox;
  // Freshly-created (via the + button) class categories that have no class yet,
  // so they still appear in the Class Categories pane. Cleared on dict change.
  private readonly newClassCategories = new Set<string>();
  // Freshly-created method categories, per side, that hold no method yet.
  // Cleared on class change.
  private readonly newMethodCategories = { instance: new Set<string>(), meta: new Set<string>() };
  // A New Method "+" opened a template; on the next compile of this class, select
  // the newly-added selector (unknown until the user saves). `before` is the
  // side's selector set at template-open time, diffed against the refreshed set.
  private pendingNewMethod?: {
    className: string;
    dictIndex: number;
    isMeta: boolean;
    before: Set<string>;
  };
  // Editors we opened ourselves (method/definition clicks), by `selfOpenKey`; syncToEditor
  // ignores its own opens so a tree click doesn't bounce the selection. A Set (not
  // a single value) because opens can overlap — clicking through methods faster
  // than each preview settles — and each open must match its own later
  // onDidChangeActiveTextEditor event; a scalar got overwritten by the next click,
  // letting the earlier open's event slip past the guard and re-reveal (scroll) the
  // Methods pane.
  private readonly selfOpenedUris = new Set<string>();
  // URIs someone is about to open deliberately — GemStone Search through
  // `gemstone.openDocument`, or Reveal in GemStone Explorer from a test row.
  // VS Code gives no way to ask where an open came from, so a Testing-view row
  // click is recognised by elimination: an open of a test item's URI that nobody
  // claimed. Claiming the deliberate ones keeps them navigating as they always have.
  private readonly attributedOpens = new Set<string>();
  /**
   * Set while a deliberate reveal has just placed the tree, so the NEXT editor activation does
   * not drag it away again.
   *
   * Closing a webview panel makes VS Code activate whatever tab is next to it. That activation
   * is not a navigation -- the user did not go anywhere, a panel merely went away -- but it
   * fires `onDidChangeActiveTextEditor` like any other, and the follow then moved the Explorer
   * onto that tab's class. Applying a refactoring with any other GemStone editor open landed
   * you in its dictionary rather than the one you had just refactored in.
   *
   * A one-shot claim, like `attributedOpens`, and cleared on a timer for the same reason: an
   * activation may never arrive (nothing else was open), and a claim left standing would
   * swallow the user's next real editor click.
   */
  private revealClaim: NodeJS.Timeout | undefined;

  /** Claim the next open of `uri`, so syncToEditor treats it as a deliberate
   *  navigation rather than a Testing-view row click. */
  markAttributedOpen(uri: vscode.Uri): void {
    this.attributedOpens.add(uri.toString());
  }

  /**
   * Claim the next editor activation, so a deliberate reveal survives a panel closing.
   *
   * Called by the flows that drive a PREVIEW PANEL, and called BEFORE they await anything. The
   * panel resolves and then disposes itself, so the activation its disposal causes can arrive
   * while the reveal is still awaiting -- which is to say before a claim made afterwards exists.
   * A claim made too late is worse than none: it is still standing when the user's next real
   * click arrives, and swallows that instead.
   *
   * Not called by the paths where no panel closes -- adding or removing a class variable, and
   * Class History Restore, whose panel stays open -- since there is no stray activation there to
   * absorb, only the user's own next click.
   *
   * The window is one activation OR a short moment, whichever comes first: long enough to cover
   * the activation a disposing panel causes, short enough that a claim nobody spends cannot
   * affect a later click.
   */
  private claimNextEditorActivation(): void {
    if (this.revealClaim) clearTimeout(this.revealClaim);
    this.revealClaim = setTimeout(() => {
      this.revealClaim = undefined;
    }, 1000);
  }

  /** Drop a claim that was never consumed — the open threw or kept focus, so
   *  nothing synced the panes to spend it. Without
   *  this the claim lingers and the next genuine Testing-view click on the same
   *  URI is misread as a deliberate navigation. A no-op once syncToEditor has
   *  already consumed the claim. */
  clearAttributedOpen(uri: vscode.Uri): void {
    this.attributedOpens.delete(uri.toString());
  }

  /**
   * Navigate the panes to `uri`'s class/method on purpose — what Reveal in
   * GemStone Explorer does from a Testing view row, where a plain click
   * deliberately navigates nothing. Claims the open first, so the guard that
   * ignores test-item documents lets this one through.
   *
   * Shows the Explorer's container before cascading, because this one IS the
   * user asking to be taken there: revealing into a sidebar still showing the
   * Testing view scrolls rows nobody can see, which reads as the button having
   * done nothing. That is the same argument revealInTestExplorer makes for
   * focusing the Testing view first, going the other way. The plain click is
   * untouched by this and still navigates nothing.
   *
   * The reveal underneath also TAKES the tree's focus, where an editor-driven
   * reveal leaves it in the editor (see revealMethodRow): a row selected while its
   * tree has no focus is drawn in VS Code's inactive-selection colour, so the
   * method you asked for would arrive looking like nothing was landed on.
   */
  async revealDocument(uri: vscode.Uri): Promise<void> {
    this.markAttributedOpen(uri);
    await this.showExplorerAndWait();
    // keepTreeFocus: an editor-driven sync scrolls the row into view without
    // taking focus -- you are working in the editor and the tree must not steal
    // your cursor. This gesture is the opposite: being taken to the pane is the
    // whole point, so focus goes there and the row is drawn as the active selection.
    await this.syncToEditor(uri, { keepTreeFocus: true });
  }

  /**
   * Show the Explorer's activity-bar container and wait for VS Code to have
   * resolved the views inside it, so the cascade that follows has visible panes
   * to reveal into.
   *
   * Only for a jump from OUTSIDE the Explorer whose reveals go through
   * `revealCascade`: those are skipped while their view is not visible, so the
   * container has to be up FIRST. Three groups deliberately do not call this --
   * anything reached by a click inside the Explorer (its container is already
   * showing), anything reached by a background event rather than a gesture
   * (`onExternalClassCompiled` must not yank the sidebar out from under you),
   * and the reveals that do NOT cascade: `revealDictionaryByName` and the
   * class-category jump reveal with `focus: true` outside `revealCascade`, and a
   * plain `TreeView.reveal` brings its own view up, container and all.
   *
   * Waits for ANY pane to report visible rather than one named pane, because
   * what is being waited for is the container rendering: once one pane in it is
   * up, a pane still reporting false is one the user has collapsed, and waiting
   * on that would burn the whole deadline to reach a reveal that is going to be
   * skipped anyway. Bounded, and deliberately not an error when it expires --
   * every pane collapsed is a container that never reports a visible view, and a
   * jump must not hang on one. The reveal is then skipped exactly as the
   * collapsed-pane rule intends, and deferred to reapplyPaneHighlight.
   *
   * That catch-up scrolls its row into view too, so the wait is not what keeps a
   * row on screen. What it keeps is the jump itself: without it the rows land
   * only when the panes happen to appear, and the explicit Reveal in GemStone
   * Explorer loses the tree focus it asked for, because the catch-up never takes
   * focus.
   */
  private async showExplorerAndWait(timeoutMs = 1000): Promise<void> {
    await focusGemStoneExplorer();
    const deadline = Date.now() + timeoutMs;
    while (!this.anyPaneVisible() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Has VS Code resolved the views inside the Explorer's container yet? Views we
   *  don't have at all (a test that builds none) count as resolved: there is
   *  nothing to wait for, and nothing a reveal could land in either. */
  private anyPaneVisible(): boolean {
    const views = this.views;
    if (!views) return true;
    return Object.values(views).some((v) => v.visible);
  }

  // Owns where our source editors land. Balances "open to the side" across only
  // our own groups, so we neither clump nor invade the System Browser's group.
  readonly placement = new SourceEditorPlacement();

  // Go Back / Go Forward over the places the panes have landed. Kept on the
  // controller (not per view) because a landing spans every pane at once.
  readonly history = new ExplorerNavigationHistory({
    go: (landing) => this.goToLanding(landing),
    onChange: () => this.syncNavigationState(),
    takeBack: () => this.withdrawWaitingLanding(),
    // Our Back/Forward take over VS Code's keybindings wherever the Explorer or a
    // gemstone:// editor has focus, so with no GemStone landing left that way the
    // press has to reach VS Code's own history rather than doing nothing.
    passThrough: (direction) =>
      void vscode.commands.executeCommand(
        direction === 'back' ? 'workbench.action.navigateBack' : 'workbench.action.navigateForward',
      ),
  });
  // The Actions & Navigation pane — the always-visible button row over the trail. Set once
  // at registration; absent in tests that don't build it.
  private navigation?: NavigationViewProvider;

  readonly dictProvider = new DictProvider(this);
  readonly categoryProvider = new CategoryProvider(this);
  readonly classProvider = new ClassProvider(this);
  readonly hierarchyProvider = new HierarchyProvider(this);
  readonly methodProvider = new MethodProvider(this);
  readonly instanceMethodProvider = new MethodProvider(this, false);
  readonly classMethodProvider = new MethodProvider(this, true);
  // Every redraw of the Methods pane is a redraw of the side-by-side panes too, so the many
  // places that refresh the one don't each have to name the others.
  private readonly sidePanesFollowMethods = this.methodProvider.onDidChangeTreeData(() => {
    this.instanceMethodProvider.refresh();
    this.classMethodProvider.refresh();
    this.clearStalePreview();
  });

  // Selected class's lineage: [superclasses root-first…, self] and its subclasses.
  private hierChain: queries.ClassHierarchyEntry[] = [];
  private hierSubs: queries.ClassHierarchyEntry[] = [];

  constructor(
    private readonly sessionManager: SessionManager,
    /** Called after a symbol-list structural change (dictionary add/remove/rename) so other views —
     *  e.g. GemStone Search's cached dictionary corpus, or the class-name list — can refresh.
     *  Uncommitted, but visible in-session. */
    private readonly onSymbolListChanged?: (sessionId: number) => void,
    /** Called once per class removed by Remove Class or moved by Move Class, so views holding a
     *  cached class corpus (GemStone Search, the class-name list) can drop it. Per class, not per
     *  command: the delete takes the whole subtree. */
    private readonly onClassRemoved?: (sessionId: number, className: string) => void,
    /** Extension global storage: the one-time "how to keep methods open" hint, and the
     *  directory File Out and File In remember between them. */
    private readonly globalState?: vscode.Memento,
    /** Test affordances on class/method rows. Absent in tests that don't exercise them,
     *  and before the SUnit controller exists. */
    private readonly sunit?: ExplorerSunitHooks,
    /** Tell the `gemstone://` file system that a document changed in the STONE, so an open
     *  editor on it re-reads instead of showing what the class used to be. Needed by the
     *  commands here that rewrite something an editor can be sitting on without going
     *  through a save — refiling a class rewrites the category line in its definition. */
    private readonly notifyDocumentChanged?: (uri: vscode.Uri) => void,
    /** Called when a class becomes the selected one, so a view that caches per-class data
     *  (completion's selector / instance-variable lists) can warm it before it is asked
     *  for. Selecting a class is the strongest signal its methods are about to be read. */
    private readonly onClassSelected?: (sessionId: number, className: string) => void,
    /** Called when the user asks the Explorer to re-read the image (the Refresh button),
     *  so anything cached FROM the image is dropped rather than surviving the refresh.
     *  The compile hooks catch the common case on their own; this is the escape hatch for
     *  the one they cannot see — a class or method created by executing code in a
     *  workspace, which the stone announces to nobody. */
    private readonly onImageReread?: () => void,
    /** Called when a class may have been renamed or added, so a cached list of class names
     *  drops it. */
    private readonly onClassNamesChanged?: () => void,
  ) {
    this.retryWhenFree = new RetryWhenFree(sessionManager, {
      retry: (id) => this.readAgain(id),
      gone: (id) => this.refusedReads.delete(id),
    });
  }

  /**
   * True when SUnit would run this selector of the class the Methods pane is
   * showing — i.e. the row should offer to run it.
   *
   * Combines the class check (a discovered TestCase subclass) with the selector
   * shape rule in `isTestSelectorShape`. Decided from the selector rather than by
   * asking the SUnit controller for the class's test methods, because those are
   * listed lazily and this is answered while building rows, synchronously. A
   * selector that slips through runs and reports that it found no such test.
   */
  isTestSelector(isMeta: boolean, selector: string): boolean {
    const { dictName, className } = this.state;
    if (dictName === undefined || className === undefined) return false;
    if (!this.sunit?.isTestClass(dictName, className)) return false;
    return isTestSelectorShape(isMeta, selector);
  }

  /**
   * Give a rendered row its test affordances: a `.test` token on the context
   * value — which is what puts the inline ▶ there and nowhere else — and an icon
   * for the last-known outcome.
   *
   * One helper for all three panes so a class row in Classes, the same class in
   * Hierarchy, and its methods all say the same thing about the same run. A row
   * that has never been run keeps the icon it was built with; only a result
   * replaces it.
   *
   * Pass `selector` for a method row; omit it for a class row.
   */
  decorateTestRow(
    item: vscode.TreeItem,
    dictName: string | undefined,
    className: string,
    selector?: string,
    isMeta = false,
  ): void {
    if (dictName === undefined || !this.sunit?.isTestClass(dictName, className)) return;
    // A test class's non-test methods (setUp, helpers) are not runnable rows.
    // Same selector-shape rule isTestSelector uses — one home, so the copy under
    // test is the copy that runs.
    if (selector !== undefined && !isTestSelectorShape(isMeta, selector)) return;

    item.contextValue = `${item.contextValue ?? ''}.test`;
    const result = this.sunit.resultFor(dictName, className, selector);
    if (!result) return;
    // A running row swaps its ▶ for a ■ — see the `.running` when-clauses. The
    // token goes last so the menus can anchor on `.test$` vs `.running$`. A test
    // suspended in the debugger gets neither: there is no ▶ to offer mid-run, and
    // nothing our ■ could break.
    if (result.outcome === 'running' && result.stoppable) {
      item.contextValue = `${item.contextValue}.running`;
    } else if (result.outcome === 'running') {
      item.contextValue = `${item.contextValue}.debugging`;
    }
    item.iconPath = testResultIcon(result);
    const note = testResultTooltip(result);
    item.tooltip =
      typeof item.tooltip === 'string' && item.tooltip.length > 0
        ? `${item.tooltip}\n${note}`
        : note;
  }

  session(): ActiveSession | undefined {
    return this.sessionManager.getSelectedSession();
  }

  // Resolve the session a reveal should run against. When a caller (GemStone Search) names the session its
  // result came from, switch the Explorer to that session first so the reveal targets the right data —
  // otherwise, after the user switches the active session, a click would resolve against the new one
  // and land in the wrong session (or a same-named dictionary/category). With no id, fall back to the
  // normal "resolve the selected session (prompting if ambiguous)" path.
  private async resolveSessionFor(sessionId?: number): Promise<ActiveSession | undefined> {
    if (sessionId === undefined) return await this.sessionManager.resolveSession();
    const session = this.sessionManager.getSession(sessionId);
    if (!session) {
      void vscode.window.showWarningMessage(
        `That result's GemStone session (${sessionId}) is no longer active.`,
      );
      return undefined;
    }
    // Only switch when the result came from a DIFFERENT session than the one already selected. The
    // common case — searching and clicking a result in the session you are already in — must not fire a
    // needless `selectSession`, which unconditionally emits onDidChangeSelection (sessionManager.ts) and
    // drives a full downstream refresh it doesn't need: symbol-cache invalidation, admin-panel restale,
    // sunit resync, tree refreshes. Mirrors OmniSearchPanel.show()'s session-id compare before switching.
    if (this.sessionManager.getSelectedSession()?.id !== sessionId) {
      this.sessionManager.selectSession(sessionId);
    }
    return session;
  }

  setViews(views: ExplorerViews): void {
    this.views = views;
    this.syncTitles();
  }

  // ── Reveals: cascade highlights vs. the user's own request ──────────────────
  //
  // Two kinds of `reveal` live in this file and they are NOT interchangeable.
  //
  //   * A CASCADE highlight follows from something selected somewhere else: a
  //     Hierarchy click, Go Back/Forward, an Actions & Navigation row, a
  //     GemStone Search hit, Go to Definition, a jump from the Inspector or the
  //     debugger, or a passive resync after a refresh or an abort. The panes are
  //     already correct from state by the time it runs, so the reveal only
  //     scrolls a row into sight. But `TreeView.reveal` makes VS Code *show* the
  //     view the row belongs to, so an unguarded cascade re-opens a pane the
  //     user deliberately collapsed -- and with six panes in this container one
  //     unwanted pane costs the others their height (once a sixth is expanded VS
  //     Code stops drawing the sashes, so nothing can be resized back). Cascades
  //     go through `revealCascade`, which skips while the pane is closed;
  //     `reapplyPaneHighlight` catches that pane up the moment the user opens
  //     it, so a skipped highlight is deferred, not lost.
  //
  //   * A reveal that IS the user's request -- a GemStone Search jump to a
  //     dictionary or a class category, or the row the user's own action in that
  //     pane just created, renamed or moved. Being shown the thing is the point,
  //     so these call `view.reveal` directly and are expected to open their pane.
  //
  // Showing the Explorer's CONTAINER is a third thing, and belongs to neither
  // group: `focusGemStoneExplorer` (explorerContainer.ts) brings the activity-bar
  // container up without expanding anything inside it, so a jump from GemStone
  // Search, from the Inspector's or the debugger's Browse, or from Reveal in
  // GemStone Explorer lands somewhere the user can see. That is not the gesture
  // the rule above forbids: it opens the container, and which of the six panes
  // are expanded within it stays the user's business. It has to happen BEFORE
  // the cascade, because a view inside a hidden container is not `visible` and
  // `revealCascade` would skip every reveal in the jump.
  //
  // A reveal added later belongs to one group or the other; decide which before
  // writing it, rather than defaulting to whichever line is nearer.
  private async revealCascade<T>(
    view: vscode.TreeView<T> | undefined,
    item: T,
    opts: { select?: boolean; focus?: boolean; expand?: boolean } = { select: true },
    warnAs?: string,
  ): Promise<void> {
    if (!view?.visible) return;
    try {
      await view.reveal(item, opts);
    } catch (e) {
      // reveal() rejects when the row isn't (yet) in the rebuilt tree. Silent by
      // default -- the state behind the pane is already right -- but the paths
      // that used to log keep logging, so a failure there stays diagnosable from
      // the GCI log.
      if (warnAs !== undefined) {
        logWarning(`${warnAs}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  // Re-apply the cascade highlight one pane skipped while it was closed, reading
  // the same state the pane's rows are already built from. Called when a pane
  // becomes visible and by the post-refresh resync, so both spell "highlight the
  // current selection in this pane" the one way.
  private async reapplyPaneHighlight(pane: ExplorerPane): Promise<void> {
    const { dictName, dictIndex, classCategory, className, selectedSelector } = this.state;
    switch (pane) {
      case 'dict':
        if (dictName !== undefined && dictIndex !== undefined) {
          await this.revealCascade(this.views?.dict, new DictItem(dictName, dictIndex));
        }
        return;
      case 'category': {
        if (!classCategory) return;
        const segment = classCategory.split('-').pop() ?? classCategory;
        await this.revealCascade(
          this.views?.category,
          new ClassCategoryItem(segment, classCategory, false),
          { select: true, expand: true },
        );
        return;
      }
      case 'klass':
        // ClassItem's optional constructor arguments never affect its id, so the
        // plain name is enough for reveal to match the rendered row.
        if (className !== undefined) {
          await this.revealCascade(this.views?.klass, new ClassItem(className));
        }
        return;
      case 'hierarchy':
        await this.revealHierarchySelf();
        return;
      case 'method': {
        if (selectedSelector === undefined) return;
        const isMeta = this.state.selectedIsMeta === true;
        const info = this.selectorsFor(isMeta, ALL_METHODS_CATEGORY).find(
          (i) => i.selector === selectedSelector,
        );
        if (!info) return;
        // Deliberately does NOT switch the pane's side toggle the way revealMethodRow
        // does: opening a pane must not change what it is showing. A recorded
        // selection on the side the pane is not displaying simply finds no row, and
        // the reveal is skipped.
        await this.revealCascade(this.views?.method, this.methodRowNode(isMeta, info), {
          select: true,
          expand: true,
        });
        return;
      }
      case 'instanceMethod':
      case 'classMethod': {
        if (selectedSelector === undefined) return;
        const isMeta = this.state.selectedIsMeta === true;
        if (isMeta !== (pane === 'classMethod')) return;
        const info = this.selectorsFor(isMeta, ALL_METHODS_CATEGORY).find(
          (i) => i.selector === selectedSelector,
        );
        if (!info) return;
        await this.revealCascade(this.views?.[pane], this.sideRowNode(isMeta, info), {
          select: true,
          expand: true,
        });
        return;
      }
    }
  }

  // Re-highlight the current selection when a pane reappears. Cascade reveals are
  // skipped while a pane is hidden -- either collapsed, or the whole Explorer
  // container is off-screen, which `TreeView.visible` reports as the same thing --
  // so a class navigated to while it was hidden would otherwise leave the pane on
  // a stale row until the next navigation. Only acts on becoming visible, so it
  // never forces a deliberately-collapsed pane open.
  onPaneVisibilityChanged(pane: ExplorerPane, visible: boolean): void {
    if (visible) void this.reapplyPaneHighlight(pane);
  }

  private maxEnv(): number {
    return vscode.workspace.getConfiguration('gemstone').get<number>('maxEnvironment', 0);
  }

  // Whether a class is selected, for the side-by-side lists' empty-list message
  // (package.json viewsWelcome), sent only when it changes.
  private hasClassShown?: boolean;

  private syncTitles(): void {
    const hasClass = this.state.className !== undefined;
    if (hasClass !== this.hasClassShown) {
      this.hasClassShown = hasClass;
      void vscode.commands.executeCommand('setContext', 'gemstone.explorer.hasClass', hasClass);
    }
    if (!this.views) return;
    // Show the live "Filter: …" label while this pane's filter input is open
    // (even over a prior selection) or whenever a filter is set with nothing
    // selected; otherwise the selection wins.
    const compose = (viewId: string, selection?: string, fallback = ''): string => {
      const f = this.filters.get(viewId);
      if (f && (this.filteringView === viewId || !selection)) return `Filter: ${f}`;
      return selection || fallback;
    };
    this.views.dict.description = compose(VIEW_DICTS, this.state.dictName);
    this.views.category.description = compose(VIEW_CATEGORIES, this.state.classCategory);
    this.views.klass.description = compose(VIEW_CLASSES, this.state.className);
    this.views.hierarchy.description = this.state.className ?? '';
    // The side (instance/class) is a title toggle rather than a tree row now, so
    // keep it in the header description; don't append the selected selector (the
    // grayed "instance · roll" just clutters, and the selection is already
    // highlighted in the tree). The active filter is shown by the filter-chip row
    // at the top of the tree (see MethodProvider), not in the header.
    this.views.method.description = this.showClassMethods ? 'class' : 'instance';
  }

  getFilter(viewId: string): string | undefined {
    return this.filters.get(viewId);
  }

  private providerFor(viewId: string): RefreshableProvider<unknown> {
    switch (viewId) {
      case VIEW_DICTS:
        return this.dictProvider;
      case VIEW_CATEGORIES:
        return this.categoryProvider;
      case VIEW_CLASSES:
        return this.classProvider;
      default:
        return this.methodProvider;
    }
  }

  // Set (or clear, with an empty pattern) a pane's filter: update the map, then
  // refresh the pane and titles. Clearing is offered via the in-pane filter chip
  // (see FilterChipItem), so no context key is needed to gate a title Clear button.
  private setFilterState(viewId: string, pattern: string | undefined): void {
    if (pattern) this.filters.set(viewId, pattern);
    else this.filters.delete(viewId);
    this.providerFor(viewId).refresh();
    this.syncTitles();
    // A changed Methods filter changes which ivar (if any) is highlighted.
    if (viewId === VIEW_METHODS) this.refreshIvarHighlights();
  }

  clearFilter(viewId: string): void {
    this.setFilterState(viewId, undefined);
  }

  // A jump the user asked for (GemStone Search, Reveal in GemStone Explorer) must land on a row
  // they can see. A switch to another class clears the filter anyway; this covers the class already
  // shown. A plain tab switch keeps the filter: the user didn't ask to leave it.
  private clearMethodsFilterHiding(isMeta: boolean, selector: string): void {
    const filter = this.filters.get(VIEW_METHODS);
    if (filter !== undefined && !this.methodMatchesFilter(isMeta, selector, filter))
      this.clearFilter(VIEW_METHODS);
  }

  private clearFilters(...viewIds: string[]): void {
    for (const id of viewIds) this.setFilterState(id, undefined);
  }

  // Narrow the Methods pane with VS Code's own find box — the one that opens inside the
  // tree, at its top right, with the toggles for filtering (hiding non-matching rows)
  // rather than highlighting. It is a better fit than our quick-input box for the reason
  // that box kept going wrong: a floating input has to guess what a click somewhere else
  // means, while the built-in box lives in the pane, keeps the narrowing while you click a
  // result, and leaves VS Code — not us — mapping a clicked row back to its element.
  //
  // There is no API for it: `list.find` acts on whichever list was focused last, so focus
  // the pane first and let the command find it. Nothing about the widget is readable from
  // here afterwards — its query, its mode, whether it is even open — which is why the
  // reads:/writes:/accesses: filters stay on our own state (see setFilterState): they are
  // seeded from an instance-variable row's menu, and no built-in text search could run the
  // GemStone query behind them. The two compose: ours picks the rows, VS Code's box then
  // searches within them.
  async openPaneFindWidget(viewId: string): Promise<void> {
    // A box left open over another pane would sit on top of the widget we are about to open.
    this.commitFilterInput();
    await vscode.commands.executeCommand(`${viewId}.focus`);
    await vscode.commands.executeCommand('list.find');
  }

  // The Methods pane's find box (see openPaneFindWidget) can hide the row a GemStone Search jump
  // is about to reveal. Nothing tells us whether it is open, so a jump closes it regardless;
  // `list.closeFind` on a list with no box open does nothing. Skipped when the Methods pane is
  // collapsed: focusing it would expand it. The side-by-side panes, when shown, have find boxes
  // of their own.
  async closeMethodsFindBox(): Promise<void> {
    await this.showExplorerAndWait();
    const sideBySide = this.sideBySideOpen;
    const panes: [vscode.TreeView<MethodNode> | undefined, string][] = [
      [sideBySide ? this.views?.instanceMethod : undefined, VIEW_INSTANCE_METHODS],
      [sideBySide ? this.views?.classMethod : undefined, VIEW_CLASS_METHODS],
      [this.views?.method, VIEW_METHODS],
    ];
    for (const [view, viewId] of panes) {
      if (!view?.visible) continue;
      await vscode.commands.executeCommand(`${viewId}.focus`);
      await vscode.commands.executeCommand('list.closeFind');
    }
  }

  // Open a live filter input for a pane: prefix match, '*' wildcard. Typing
  // filters the pane immediately; an empty value clears the filter. See
  // openLiveFilterBox for how Escape, Enter and a click on a result end it.
  //
  // The Methods pane is the exception: its button opens VS Code's find box instead
  // (openPaneFindWidget). The other three panes are still to follow (#523).
  //
  // Async only for the Methods pane's two commands: the returned promise goes back to VS Code
  // from the command handler, so a `${viewId}.focus` or `list.find` that fails (a command id
  // changed underneath us, the pane not registered yet) is reported instead of leaving the
  // Filter button looking like it did nothing. The other panes' work is all synchronous and the
  // promise they return is already resolved.
  async beginFilter(viewId: string): Promise<void> {
    if (viewId === VIEW_METHODS) {
      return await this.openPaneFindWidget(viewId);
    }
    // A box already open (another pane's funnel, say) no longer closes itself when focus moves
    // here, so put it away first — and as an accept, since opening a second filter box is not a
    // way of saying the first one was a mistake. Doing it here rather than leaving it to VS
    // Code (which hides a displaced input box) keeps the order deterministic: the old box's
    // onDidHide has finished before this one records itself as the open box.
    this.commitFilterInput();
    this.filteringView = viewId;
    this.syncTitles();
    const box: LiveFilterBox = openLiveFilterBox({
      initial: this.filters.get(viewId),
      placeholder: 'starts with… (use * as a wildcard)',
      apply: (filter) => this.setFilterState(viewId, filter),
      current: () => this.filters.get(viewId),
      onClosed: () => {
        this.filteringView = undefined;
        // Deregister this box only, so a hide delivered late (after another box has opened)
        // can't leave that newer box with no way to commit.
        if (this.openFilterBox === box) this.openFilterBox = undefined;
        this.syncTitles();
      },
    });
    this.openFilterBox = box;
  }

  // Close an open filter input, keeping what was typed. Clicking a row in a pane is a USE of
  // the filter, not a cancellation of it, so the pane's selection handlers call this: the box
  // no longer closes itself on focus-out (see openLiveFilterBox), and left open it would hang over
  // the panes until Escape — which would then undo a filter the user had already acted on.
  // beginFilter calls it too, to put away a box left open over another pane. A no-op when no
  // box is open, which is every path but a click (or a second funnel) during filtering.
  commitFilterInput(): void {
    this.openFilterBox?.commit();
  }

  // From an instance-variable row's context menu: filter the Methods pane to the
  // methods that read / write / reference that ivar, by seeding the matching
  // reads:/writes:/accesses: token. Selects the ivar's OWN class first (selecting
  // an ivar row is otherwise inert, so the pane could still be showing another
  // class — which would filter the wrong method list and find nothing), then
  // switches to the instance side, since instance variables are only accessed by
  // instance-side methods. `selectClass` clears the Methods filter, so seed the
  // token after it.
  filterMethodsByIvar(
    kind: 'reads' | 'writes' | 'accesses',
    ivarName: string,
    className: string,
  ): void {
    if (
      className !== this.state.className &&
      !this.unlessBusy(() => this.selectClass(new ClassItem(className), false))
    )
      return;
    // Loads the access map the filter reads before anything changes, so for the class already
    // selected, a refusal leaves the side and the filter as they were.
    if (!this.unlessBusy(() => this.methodIvarAccess())) return;
    // The filter is the Methods pane's, which shows only a link while the side-by-side lists
    // are open, so they close and the filtered methods show there.
    if (this._sideBySideOpen) void this.setSideBySideOpen(false);
    this.setMethodSide(false);
    this.setFilterState(VIEW_METHODS, `${kind}:${ivarName}`);
  }

  applyFilter(names: string[], viewId: string): string[] {
    const pattern = this.filters.get(viewId);
    return pattern ? names.filter((n) => filterMatches(n, pattern)) : names;
  }

  // Called when the active session changes: reset everything and reload dicts.
  reset(): void {
    this.refreshWithdraw = renewed(this.refreshWithdraw);
    this.sessionWithdraw = renewed(this.sessionWithdraw);
    this.clearPanes();
  }

  // Clears the panes and selects a default dictionary, leaving queued reads alone: a refresh
  // that finds its dictionary gone does this, and a command queued behind it still lands.
  private clearPanes(): void {
    this.pendingClick = undefined;
    this.state.dictName = undefined;
    this.state.dictIndex = undefined;
    this.state.classCategory = undefined;
    this.state.className = undefined;
    this.state.selectedSelector = undefined;
    this.state.selectedIsMeta = undefined;
    this.state.selectedMethodCategory = undefined;
    this.classCategoryEntries = [];
    this.commitClassRowMetadata(noClassRowMetadata(), undefined);
    this.envLines = [];
    this.commitHierarchy(noHierarchy(), undefined, undefined);
    this.hierarchyCollapsedByUser.clear();
    this.newClassCategories.clear();
    this.newMethodCategories.instance.clear();
    this.newMethodCategories.meta.clear();
    this.pendingNewMethod = undefined;
    this.clearFilters(...EXPLORER_VIEWS);
    this.dictProvider.refresh();
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();
    // Auto-select a default dictionary so the class/category panes are populated on
    // first open, instead of staying empty until the user clicks a dictionary. Selecting
    // it here, not through the dictionary pane's selection handler: the reveal at the end
    // does fire that handler, but only after a round trip to the window, by which time
    // the dictionary is already selected and the handler skips it.
    this.selectDefaultDictInBackground();
  }

  // Select a sensible default dictionary (UserGlobals if present, else the first)
  // and populate + reveal it. Called ONLY from reset() — i.e. on a session switch,
  // which has already cleared any prior selection — so it never stomps a user's
  // current selection (the manual Refresh button uses refreshRetainingSelection,
  // which does NOT call this). Lets a freshly-connected session land on a populated
  // dictionary instead of empty class/category panes. No-op without a session or
  // dictionaries. A run refusing it selects one once the run ends, unless the user has.
  // Nothing awaits it, so a failure is logged rather than left unhandled.
  private selectDefaultDictInBackground(): void {
    this.autoSelectDefaultDict().catch((e: unknown) =>
      logWarning(`Explorer could not select a default dictionary: ${messageOf(e)}`),
    );
  }

  // Reads without blocking VS Code, so a selection the user makes meanwhile wins.
  private async autoSelectDefaultDict(): Promise<void> {
    const session = this.session();
    if (session === undefined) return;
    const untouched = () => this.session() === session && this.state.dictName === undefined;
    let item: DictItem | undefined;
    const outcome = await this.selectDictChosen(
      (names) => {
        const i = defaultDictionaryIndex(names);
        return (item = i < 0 ? undefined : new DictItem(names[i], i + 1));
      },
      { stillApplies: untouched },
    );
    // Only a busy session is worth asking again: any other failure would fail again, and the
    // read's own end frees the session, so it would be asked again at once, and again.
    if (outcome === 'busy' && untouched()) this.readAgainOnceFree('defaultDictionary');
    if (outcome !== 'selected' || !item) return;
    // A cascade: selecting the dictionary above is what populates the panes, and
    // the reveal only scrolls the row into sight -- worth nothing to someone not
    // looking at it, and worth less than the sidebar being yanked away from what
    // they were doing when they logged in from the Databases section.
    void this.revealCascade(this.views?.dict, item);
  }

  // Re-fetch everything for the CURRENT selection WITHOUT clearing it — the
  // manual Refresh button and a session abort both use this so a stale tree
  // reloads in place (new/removed classes, recompiled methods) while the user
  // stays where they were. Unlike reset(), state and filters are preserved.
  //
  // The one thing NOT preserved is a selection the stone has stopped holding: a class the
  // re-read listing does not have is dropped, along with the category that only it was
  // filed under (see dropVanishedSelection).
  //
  // `reveal` re-highlights (and scrolls to) the retained rows, which also forces
  // the Explorer view visible/forward. That's wanted for the in-Explorer Refresh
  // button, but NOT for an abort fired from another view (e.g. the Sessions
  // tree) — there it would yank focus over to the Explorer. The tree keeps the
  // selection highlighted across a data refresh on its own (stable row ids), so
  // skipping reveal loses nothing but the unwanted jump.
  async refreshRetainingSelection({ reveal = true }: { reveal?: boolean } = {}): Promise<void> {
    const refreshes = ++this.refreshes;
    // An expanded method in a side-by-side list re-reads its source too.
    this.forgetSourceReads();
    // Before anything is re-read, not after: a refresh means what is held is suspect.
    this.onImageReread?.();
    const session = this.session();
    // Remember the method row currently selected so it can be re-revealed.
    const selectedMethod = this.methodRevealTarget(
      this.state.selectedIsMeta === true,
    ).view?.selection.find((n) => n instanceof MethodItem);
    const revealMethod = selectedMethod
      ? { selector: selectedMethod.info.selector, isMeta: selectedMethod.isMeta }
      : undefined;
    // The class it belongs to: a click that lands before the refresh's turn selects another,
    // whose method of the same name was never selected.
    const methodsClass = this.state.className;
    const reloadDictionaryList = () => {
      this.dictProvider.refresh();
      this.syncTitles();
    };
    if (!session) return reloadDictionaryList();

    // Re-resolve the selected dictionary. A commit elsewhere can remove it or shift
    // every dictionary's index — e.g. uninstalling the server plugin drops
    // GsRefactoring / GsEnhancedInspector. If the selected dictionary is gone, don't
    // reload by its stale index (that would show a different dictionary's classes, or
    // leave the removed one's classes orphaned in the panes); reset to a default
    // dictionary so the class/category/hierarchy/method panes reflect the stone.
    // The retained index is kept while the dictionary there still has the name: two
    // dictionaries can share one, and a plain name lookup moved a selection on the
    // second of them to the first (#396).
    //
    // Both reads wait out a run, as a dictionary click does. The selection is taken when the
    // refresh's turn comes, so a click that read before it lands, and is checked by it. A newer
    // refresh or a session switch made meanwhile drops what they read.
    this.refreshWithdraw = renewed(this.refreshWithdraw);
    let landed: boolean | 'nothing selected';
    try {
      landed = await this.inReadOrderWaiting(
        VIEW_CLASSES,
        this.refreshWithdraw.token,
        async (wait) => {
          const { dictName, dictIndex } = this.state;
          if (dictName === undefined || dictIndex === undefined) return 'nothing selected';
          const overtaken = () =>
            this.refreshes !== refreshes ||
            this.session() !== session ||
            this.state.dictName !== dictName ||
            this.state.dictIndex !== dictIndex;
          let currentDictIndex = dictIndex;
          let names: string[] | undefined;
          try {
            names = await queries.getDictionaryNamesAsync(session, wait);
            currentDictIndex = resolveDictionaryIndex(names, dictName, dictIndex);
          } catch (e) {
            if (e instanceof NbCancelledError) throw e;
            /* keep the retained index if the dictionary list can't be read */
          }
          if (overtaken()) return false;
          let listing: queries.DictionaryListing | undefined;
          let listingRefused = false;
          if (currentDictIndex !== 0) {
            try {
              listing = await queries.getDictionaryListingAsync(session, currentDictIndex, wait);
            } catch (e) {
              if (e instanceof NbCancelledError) throw e;
              listingRefused = queries.isBusyRefusal(e);
            }
            if (overtaken()) return false;
          }
          // Committed in turn, so a read queued behind this one reads the index it leaves.
          if (names) this.noteDictionaryNames(session, names);
          if (currentDictIndex === 0) {
            this.clearPanes();
            return false;
          }
          this.commitRefresh(dictIndex, currentDictIndex, listing, listingRefused);
          const className = this.state.className;
          if (className !== undefined)
            await this.refreshSelectedClass(
              session,
              className,
              currentDictIndex,
              wait,
              () => this.refreshes === refreshes && this.session() === session,
            );
          return true;
        },
      );
    } catch (e) {
      if (!(e instanceof NbCancelledError)) logWarning(`Explorer refresh failed: ${messageOf(e)}`);
      return;
    }
    if (landed === 'nothing selected') return reloadDictionaryList();
    if (!landed) return;

    this.dictProvider.refresh();
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();

    if (reveal)
      await this.revealRetainedSelection(
        this.state.className === methodsClass ? revealMethod : undefined,
      );
    this.syncTitles();
  }

  // Records the dictionary names a refresh read. Only names at new positions, or a list the
  // Dictionaries pane hasn't shown, move a click's dictionary index; a click made meanwhile
  // still lands otherwise.
  private noteDictionaryNames(session: ActiveSession, names: string[]): void {
    const shown =
      this.shownDictionaries?.sessionId === session.id ? this.shownDictionaries.names : undefined;
    if (!shown || shown.length !== names.length || shown.some((name, i) => name !== names[i]))
      this.dictionaryMoves++;
    this.shownDictionaries = { sessionId: session.id, names };
  }

  // What a refresh read, put in place. A failed listing read keeps the stale data rather than
  // blanking the tree out from under the user.
  private commitRefresh(
    dictIndex: number,
    currentDictIndex: number,
    listing: queries.DictionaryListing | undefined,
    listingRefused: boolean,
  ): void {
    this.state.dictIndex = currentDictIndex;
    // The same dictionary at a new position: what was read for it still describes it.
    if (this.rowDetailsDictIndex === dictIndex) this.rowDetailsDictIndex = currentDictIndex;
    if (this.hierarchyFor.dictIndex === dictIndex)
      this.hierarchyFor = { ...this.hierarchyFor, dictIndex: currentDictIndex };
    if (listing) {
      this.commitListing(listing, currentDictIndex);
      this.readSinceRefused('refresh');
    } else if (listingRefused) {
      this.readAgainOnceFree('refresh');
    }
    // Expanded class rows are read again when next expanded, whatever the reads below find:
    // what they remembered is exactly what a refresh distrusts.
    this.forgetClassRows();
    // Only against a listing that was actually re-read: a failed read leaves the stale one,
    // which says nothing about what is bound now.
    if (listing) this.dropVanishedSelection();
  }

  // Reads the selected class's methods and hierarchy again for a refresh, as a class click
  // reads them, in the refresh's turn. A busy session reads the whole refresh again once it is
  // free; any other failure keeps what the panes showed.
  private async refreshSelectedClass(
    session: ActiveSession,
    className: string,
    dictIndex: number,
    wait: queries.ClickWait,
    refreshApplies: () => boolean,
  ): Promise<void> {
    const stillApplies = () =>
      refreshApplies() &&
      this.session() === session &&
      this.state.className === className &&
      this.state.dictIndex === dictIndex;
    try {
      const klass = await this.readClassSelection(
        new ClassItem(className),
        dictIndex,
        stillApplies,
        wait,
      );
      if (!klass || !stillApplies()) return;
      this.envLines = klass.envLines;
      this.commitHierarchy(klass.hierarchy, className, dictIndex);
    } catch (e) {
      if (e instanceof NbCancelledError) throw e;
      if (queries.isBusyRefusal(e)) this.readAgainOnceFree('refresh');
    }
  }

  // Drop a retained selection the stone no longer holds, once the class listing has been
  // re-read. A refresh is the only thing that tells the Explorer a class went away behind its
  // back — an undo of "create class", a session abort, a delete from another view — and a
  // vanished class left selected is not cosmetic: New Method, New Method Category and the rest
  // all build their doits from `state.className`, so they compile into a class that is not
  // there and fail with an error about the class rather than about the selection (#434).
  //
  // The class CATEGORY goes the same way and for the same reason: the Classes pane filters on
  // it, so a category whose last class has just been undone away leaves the pane showing
  // nothing at all while the dictionary is still full of classes. A category made by the "+"
  // button survives — `allCategoryPaths` includes the overlay, and an empty one there is
  // exactly what the user asked for.
  //
  // So does the NAVIGATION CHAIN, which is the third place the class's name is on screen: the
  // Actions & Navigation pane pins the current landing as "In UserGlobals · NewCat · Foo", and
  // clearing the panes while that line still named Foo just moved the confusion one pane over.
  private dropVanishedSelection(): void {
    const { className, classCategory } = this.state;
    if (
      className !== undefined &&
      !this.classCategoryEntries.some((e) => e.className === className)
    ) {
      this.state.className = undefined;
      this.state.selectedSelector = undefined;
      this.state.selectedIsMeta = undefined;
      this.state.selectedMethodCategory = undefined;
      this.newMethodCategories.instance.clear();
      this.newMethodCategories.meta.clear();
      this.pendingNewMethod = undefined;
      this.envLines = [];
      this.hierChain = [];
      this.hierSubs = [];
      const sessionId = this.session()?.id;
      if (sessionId !== undefined) this.history.forgetClass(sessionId, className);
    }
    if (
      classCategory !== undefined &&
      !this.allCategoryPaths().some((path) => categoryMatches(path, classCategory))
    ) {
      this.state.classCategory = undefined;
    }
  }

  // Re-highlight the retained dict/category/class/method rows after a refresh.
  // Pure cascade: the panes are already correct from state, nobody asked to be
  // shown anything, so a closed pane stays closed and catches up when it opens.
  private async revealRetainedSelection(revealMethod?: {
    selector: string;
    isMeta: boolean;
  }): Promise<void> {
    await this.reapplyPaneHighlight('dict');
    await this.reapplyPaneHighlight('category');
    await this.reapplyPaneHighlight('klass');
    void this.revealHierarchySelf();
    // The method is passed in rather than read off state: a refresh re-reveals the
    // row it was told to keep, which isn't always the last selector recorded.
    if (revealMethod) {
      const info = this.selectorsFor(revealMethod.isMeta, ALL_METHODS_CATEGORY).find(
        (i) => i.selector === revealMethod.selector,
      );
      if (info) await this.revealMethodRow(revealMethod.isMeta, info);
    }
  }

  // A session abort discards uncommitted changes and refreshes the session's
  // view of the repository, so the Explorer's cached listing can be stale.
  // Reload in place (keeping the selection) when it's OUR current session.
  onSessionAborted(sessionId: number): void {
    // Its uncommitted methods are gone, and it may now see others' commits.
    announceMethodsChanged();
    const session = this.session();
    if (!session || session.id !== sessionId) return;
    // Reload in place but DON'T reveal — the abort was pressed from another view,
    // so the Explorer must not jump to the foreground.
    void this.refreshRetainingSelection({ reveal: false });
  }

  /**
   * Selects dictionary `item` for a command, reading it as a dictionary click does. False
   * when the read failed or the user switched sessions meanwhile; a failure the user wasn't
   * already told about gets a warning.
   *
   * Everything is read before anything changes, so a failed read leaves the previous
   * dictionary selected and nothing the user set up (filters, new categories, a method being
   * written) thrown away (#843).
   */
  async selectDict(
    item: DictItem,
    options: { withdraw?: vscode.CancellationToken; since?: CommandStart } = {},
  ): Promise<boolean> {
    return (await this.selectDictChosen(item, options)) === 'selected';
  }

  /** Where the user and the dictionaries are as a command starts; see overtakes. */
  private commandStart(): CommandStart {
    return { clicks: this.clicksMade, moves: this.dictionaryMoves };
  }

  // A click made since the command started is newer than it. So is a refresh that found the
  // dictionaries moved, when the command chose its dictionary by an index read before it.
  private overtakes(since: CommandStart, { byIndex = true } = {}): boolean {
    return this.clicksMade !== since.clicks || (byIndex && this.dictionaryMoves !== since.moves);
  }

  /**
   * Selects dictionary `pick` for a command, reading it as a dictionary click does. A pick
   * made from the names (a function) reads them in the same turn, so no Refresh can move the
   * dictionaries between them. A failure the user wasn't already told about gets a warning.
   */
  private async selectDictChosen(
    pick: DictItem | ((names: string[]) => DictItem | undefined),
    {
      stillApplies = () => true,
      withdraw = this.sessionWithdraw.token,
      since = this.commandStart(),
    }: {
      stillApplies?: () => boolean;
      withdraw?: vscode.CancellationToken;
      since?: CommandStart;
    } = {},
  ): Promise<DictOutcome> {
    const fromNames = typeof pick === 'function';
    const session = this.session();
    if (!session) return 'failed';
    const applies = () =>
      this.session() === session &&
      stillApplies() &&
      !this.overtakes(since, { byIndex: !fromNames });
    const startedWith = this.pendingClick;
    let chosen: DictItem | undefined;
    try {
      return await this.inReadOrderWaiting(VIEW_DICTS, withdraw, async (wait) => {
        chosen = fromNames ? pick(await queries.getDictionaryNamesAsync(session, wait)) : pick;
        if (!chosen) return 'missing';
        const item = chosen;
        const selection = await this.readDictSelection(item, applies, wait);
        if (!selection || !applies()) return 'overtaken';
        this.commitForCommand(startedWith, () => this.commitDictSelection(item, selection));
        return 'selected';
      });
    } catch (e) {
      if (queries.isBusyRefusal(e)) return 'busy';
      const what = chosen ? `Couldn't open ${chosen.dictName}` : "Couldn't read the dictionaries";
      warnUnlessQuiet(e, what, this.session() !== session);
      return 'failed';
    }
  }

  // The dictionary names for a command, read as a click reads: without blocking VS Code, in
  // read order, waiting out a run with the Dictionaries pane's progress bar.
  private dictionaryNamesInTurn(
    session: ActiveSession,
    withdraw = this.sessionWithdraw.token,
  ): Promise<string[]> {
    return this.inReadOrderWaiting(VIEW_DICTS, withdraw, (wait) =>
      queries.getDictionaryNamesAsync(session, wait),
    );
  }

  /**
   * Runs a command's `commit`, which takes off any row click still pending, but puts back a
   * click made after the command started: that click reads after the command's reads, so it
   * lands after it. `startedWith` is the click pending when the command started.
   */
  private commitForCommand<T>(startedWith: PendingClick | undefined, commit: () => T): T {
    const later = this.pendingClick !== startedWith ? this.pendingClick : undefined;
    // Set aside past the setter, which would withdraw it.
    if (later) this.currentClick = undefined;
    const result = commit();
    if (later) this.currentClick = later;
    return result;
  }

  private commitDictSelection(item: DictItem, { entries, metadata }: DictSelection): void {
    this.pendingClick = undefined;
    this.state.dictName = item.dictName;
    this.state.dictIndex = item.dictIndex;
    this.state.classCategory = undefined;
    this.state.className = undefined;
    this.state.selectedSelector = undefined;
    this.state.selectedIsMeta = undefined;
    this.state.selectedMethodCategory = undefined;
    this.envLines = [];
    this.readSinceRefused('defaultDictionary');
    this.commitHierarchy(noHierarchy(), undefined, item.dictIndex);
    this.newClassCategories.clear();
    this.newMethodCategories.instance.clear();
    this.newMethodCategories.meta.clear();
    this.pendingNewMethod = undefined;
    this.clearFilters(VIEW_CATEGORIES, VIEW_CLASSES, VIEW_METHODS);
    this.classCategoryEntries = entries;
    this.commitClassRowMetadata(metadata, item.dictIndex);
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();
    this.recordLanding();
  }

  selectClassCategory(item: ClassCategoryItem): void {
    // A row click still reading would commit over this choice: a class the category may
    // filter out of the Classes pane, or a dictionary whose commit clears the category.
    this.pendingClick = undefined;
    this.clicksMade++;
    this.withdrawWaitingClicks();
    this.state.classCategory = item.fullPath;
    // A category node keeps showing (and the classes pane keeps highlighting) a
    // selected class that still lives under it. Dropping the controller's className
    // here would desync from that highlight — the row looks selected, yet New
    // Method and the Hierarchy pane would report "no class selected". So keep the
    // current class (and its already-loaded hierarchy) when it remains under this
    // category; only reset when the class is filtered out of view.
    const keepClass =
      this.state.className !== undefined &&
      categoryContains(item.fullPath, this.categoryOfClass(this.state.className));
    if (!keepClass) {
      this.state.className = undefined;
      this.envLines = [];
      this.hierChain = [];
      this.hierSubs = [];
    }
    this.clearFilters(VIEW_CLASSES, VIEW_METHODS);
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();
    this.recordLanding();
  }

  // The class-category of a class as the classes pane currently knows it, or
  // undefined if not loaded. Used to decide whether a class stays selected when its
  // category node is clicked (see selectClassCategory).
  private categoryOfClass(className: string): string | undefined {
    return this.classCategoryEntries.find((e) => e.className === className)?.category;
  }

  // The class currently highlighted in the Classes pane, if any. A fallback for
  // when the controller's className has been cleared (e.g. by a category click)
  // but a class row is still visually selected — actions should act on what the
  // user sees selected. Returns undefined if the selection isn't a class row.
  //
  // A row can outlive its class: the highlight is VS Code's, held on an element the rebuilt
  // tree no longer produces, so a class an undo has just removed can still be sitting in
  // `selection`. Adopting that would put it straight back into `state.className` — undoing
  // what `dropVanishedSelection` just did — so the listing has the final say.
  private selectedClassInTree(): ClassItem | undefined {
    const node = this.views?.klass.selection?.[0];
    if (!(node instanceof ClassItem)) return undefined;
    return this.classCategoryEntries.some((e) => e.className === node.className) ? node : undefined;
  }

  // Record which side / method-category the user last touched in the Methods
  // pane, so New Method and New Method Category default to the right place.
  recordMethodContext(isMeta: boolean, category?: string): void {
    this.state.selectedIsMeta = isMeta;
    this.state.selectedMethodCategory = category;
  }

  // Reload the current class's method/environment data (the source the Methods
  // pane renders from) and refresh the affected panes. Called after a change that
  // alters the visible class's selectors — e.g. a method rename — so the method
  // list, override arrows, and class list reflect it without reselecting the class.
  reloadCurrentClassMethods(): void {
    const session = this.session();
    this.envLines =
      session && this.state.dictIndex !== undefined && this.state.className !== undefined
        ? queries.getClassEnvironments(
            session,
            this.state.dictIndex,
            this.state.className,
            this.maxEnv(),
          )
        : [];
    // A refactoring rewrote methods: expanded ones and the Source view read their source again.
    this.forgetSourceReads();
    this.methodProvider.refresh();
    this.hierarchyProvider.refresh();
    this.classProvider.refresh();
  }

  // After a method rename, bring already-open editors on the affected methods up
  // to date: a recompiled sender is reopened on the same URI (re-reading its new
  // body), a renamed implementor is reopened on its NEW selector's URI (the old
  // one no longer exists). An editor with UNSAVED changes is left alone — we
  // never discard the user's in-progress edits. Best-effort and clean-only.
  private async refreshRenamedSelectorEditors(
    oldSelector: string,
    newSelector: string,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    if (oldSelector === newSelector) return; // pure reorder: same selector, same URI

    for (const { tab, uri } of listOpenGemstoneTabs()) {
      if (tab.isDirty) continue; // never clobber unsaved edits

      let parsed;
      try {
        parsed = parseUri(uri);
      } catch {
        continue;
      }
      if (parsed.kind !== 'method' || parsed.sessionId !== session.id) continue;
      if (parsed.base || parsed.diffView) continue; // read-only override-diff views

      // The rename maps oldSelector → newSelector uniformly, so an editor open on
      // an implementor of the old selector should reopen on the new one (the old
      // method no longer exists). Senders keep their own selector — left as is.
      if (unescapeSelectorSlashes(parsed.selector) !== oldSelector) continue;

      const targetUri = buildMethodUri({
        kind: 'method',
        sessionId: parsed.sessionId,
        dictName: parsed.dictName,
        className: parsed.className,
        isMeta: parsed.isMeta,
        category: parsed.category,
        selector: escapeSelectorSlashes(newSelector),
        environmentId: parsed.environmentId,
        dictIndex: parsed.dictIndex,
      });
      const viewColumn = tab.group.viewColumn;
      try {
        await vscode.window.tabGroups.close(tab);
        await vscode.window.showTextDocument(targetUri, { viewColumn, preview: false });
      } catch {
        // Best-effort: a failed reopen just leaves the tab closed.
      }
    }
  }

  // After a push moves a method OUT of its source class, an editor still open on the
  // source method is stale — the method no longer resolves there — and, via syncToEditor
  // (onDidChangeActiveTextEditor), it drags the navigator back to the source, clobbering
  // the reveal of the method in its NEW home. Close such editors (non-dirty only), but only
  // for selectors the source no longer defines: a partial push-down can leave the source
  // method in place, and that editor is still valid.
  private async closeStaleSourceMethodEditors(
    session: ActiveSession,
    dictName: string,
    sourceClass: string,
    selectors: string[],
    isMeta: boolean,
  ): Promise<void> {
    for (const { tab, uri } of listOpenGemstoneTabs()) {
      if (tab.isDirty) continue;
      let parsed;
      try {
        parsed = parseUri(uri);
      } catch {
        continue;
      }
      if (parsed.kind !== 'method' || parsed.sessionId !== session.id) continue;
      if (parsed.base || parsed.diffView) continue;
      if (parsed.className !== sourceClass || parsed.dictName !== dictName) continue;
      if (parsed.isMeta !== isMeta) continue;
      const sel = unescapeSelectorSlashes(parsed.selector);
      if (!selectors.includes(sel)) continue;
      if (this.classStillDefines(session, sourceClass, sel, isMeta)) continue;
      try {
        await vscode.window.tabGroups.close(tab);
      } catch {
        /* best-effort: a failed close just leaves the (now stale) tab open */
      }
    }
  }

  // After a dictionary is renamed, every open editor URI for a class in it still
  // embeds the OLD dictionary name (parseUri(uri).dictName), so saving one would
  // resolve a dictionary that no longer exists under that name. Close the clean stale
  // tabs; leave dirty ones open (never discard unsaved work) but warn about them.
  private async closeStaleTabsForRenamedDictionary(
    session: ActiveSession,
    oldName: string,
  ): Promise<void> {
    let dirty = 0;
    for (const { tab, uri } of listOpenGemstoneTabs()) {
      let parsed;
      try {
        parsed = parseUri(uri);
      } catch {
        continue;
      }
      if (parsed.sessionId !== session.id || parsed.dictName !== oldName) continue;
      if (tab.isDirty) {
        dirty += 1;
        continue;
      }
      try {
        await vscode.window.tabGroups.close(tab);
      } catch {
        /* best-effort: a failed close just leaves the (now stale) tab open */
      }
    }
    if (dirty > 0) {
      void vscode.window.showWarningMessage(
        `${dirty} unsaved editor${dirty === 1 ? '' : 's'} still reference${dirty === 1 ? 's' : ''} ` +
          `the old dictionary name '${oldName}'. Save or close ${dirty === 1 ? 'it' : 'them'} — a save ` +
          `under the old name will fail with "dictionary not found".`,
      );
    }
  }

  // True when className still defines selector on the given side (its OWN method), used to
  // decide whether a source-method editor is stale after a push. On any query error, assume
  // it is still defined (do not close the editor).
  private classStillDefines(
    session: ActiveSession,
    className: string,
    selector: string,
    isMeta: boolean,
  ): boolean {
    const behavior = isMeta ? `${className} class` : className;
    try {
      return (
        queries
          .executeFetchString(
            session,
            `((${behavior} compiledMethodAt: #'${selector}' environmentId: 0 otherwise: nil) notNil) printString`,
          )
          .trim() === 'true'
      );
    } catch {
      return true;
    }
  }

  // `revealHierarchy` false loads the hierarchy data but doesn't reveal (and thus
  // can't force-open) the Hierarchy pane — used when selecting the class is a
  // side effect (e.g. filtering methods by one of its ivars), not a navigation.
  selectClass(item: ClassItem, revealHierarchy = true): void {
    // Read everything before changing anything: a failed read throws with the previous
    // class still selected and its methods still listed, never the new class over the old
    // one's methods (#843).
    const session = this.session();
    const envLines =
      session && this.state.dictIndex !== undefined
        ? queries.getClassEnvironments(session, this.state.dictIndex, item.className, this.maxEnv())
        : [];
    const hierarchy = this.fetchHierarchy(item.className);
    this.commitClassSelection(item, { envLines, hierarchy }, revealHierarchy);
  }

  // Runs a command's blocking read. False when a run holds the session: the refused read
  // has already given the busy notice, so the command stops there.
  private unlessBusy(read: () => unknown): boolean {
    try {
      read();
      return true;
    } catch (e) {
      if (queries.isBusyRefusal(e)) return false;
      throw e;
    }
  }

  private commitClassSelection(
    item: ClassItem,
    { envLines, hierarchy }: ClassSelection,
    revealHierarchy: boolean,
  ): void {
    this.pendingClick = undefined;
    const session = this.session();
    this.state.className = item.className;
    this.state.selectedSelector = undefined;
    this.state.selectedIsMeta = undefined;
    this.state.selectedMethodCategory = undefined;
    this.newMethodCategories.instance.clear();
    this.newMethodCategories.meta.clear();
    this.pendingNewMethod = undefined;
    this.clearFilters(VIEW_METHODS);
    this.envLines = envLines;
    this.commitHierarchy(hierarchy, item.className, this.state.dictIndex);
    this.methodProvider.refresh();
    this.hierarchyProvider.refresh();
    if (revealHierarchy) void this.revealHierarchySelf();
    this.syncTitles();
    this.recordLanding();
    // Warming this class's completions is best-effort and debounced on the other side,
    // so a click-through does not fetch per row and selection stays immediate.
    if (session) this.onClassSelected?.(session.id, item.className);
    // NOTE: a plain class click no longer auto-opens the definition editor —
    // that cluttered the editor area with a definition tab per class browsed.
    // Use the inline "Open Definition" button (gemstone.explorer.openDefinition).
  }

  /**
   * Selects a dictionary row the user clicked, reading its classes without blocking VS
   * Code.
   *
   * A run holding the session makes the click wait, with the pane's progress bar, and
   * the click loads once the run ends.
   *
   * VS Code moves the highlight before this runs. When the click doesn't take, because
   * the dictionary can't be read, a later click or jump replaced it, or a refresh ran
   * while it read, the highlight goes back to the dictionary
   * still selected. A failure once the clicked dictionary is selected leaves the highlight
   * where it is, since there is nothing to go back to.
   *
   * Clicking the dictionary already selected reads nothing: its row also gets highlighted
   * by a refused click moving back, or by a jump that selects a dictionary and then
   * reveals its row, and reading it again would only clear whatever was chosen under it.
   *
   * @returns A promise that settles once the click has been committed or dropped, and
   * never rejects: a failure is logged, unless the read already gave the busy notice or
   * logged it.
   */
  selectDictFromTree(item: DictItem): Promise<void> {
    const session = this.session();
    const isSelected = () =>
      item.dictName === this.state.dictName && item.dictIndex === this.state.dictIndex;
    const moves = this.dictionaryMoves;
    return this.startClick(item, isSelected(), async (isLatest, withdraw) => {
      const stillApplies = () => isLatest() && this.dictionaryMoves === moves;
      const waiting = clickWait(VIEW_DICTS, withdraw, session);
      try {
        // Committed in turn, so a read queued behind this one reads the dictionary it leaves.
        const committed = await this.inReadOrder(async () => {
          const selection = await this.readDictSelection(item, stillApplies, waiting.wait);
          if (!selection || !stillApplies()) return false;
          this.commitClick(this.views?.dict, item, () => this.commitDictSelection(item, selection));
          return true;
        });
        if (committed) return;
      } catch (e) {
        logClickFailure(e, this.session() !== session);
        if (isSelected()) return;
      } finally {
        waiting.done();
      }
      const { dictName, dictIndex } = this.state;
      if (this.dropClick(item, isLatest) && dictName !== undefined && dictIndex !== undefined)
        this.rehighlightSelection(this.views?.dict, new DictItem(dictName, dictIndex));
    });
  }

  // What selecting `item` would show, or undefined once the click no longer applies.
  private async readDictSelection(
    item: DictItem,
    stillApplies: () => boolean,
    click?: queries.ClickWait,
  ): Promise<DictSelection | undefined> {
    const session = this.session();
    if (!stillApplies()) return undefined;
    if (!session) return { entries: [], metadata: noClassRowMetadata() };
    return selectionOf(await queries.getDictionaryListingAsync(session, item.dictIndex, click));
  }

  /**
   * Selects a class row the user clicked, reading it without blocking VS Code.
   *
   * A run holding the session makes the click wait, with the pane's progress bar, and
   * the click loads once the run ends.
   *
   * VS Code moves the highlight before this runs. When the click doesn't take, because
   * the class can't be read or a later click or jump replaced it, the highlight goes
   * back to the class still selected; otherwise it would
   * light a row whose methods aren't the ones listed. A failure once the clicked class is
   * selected leaves the highlight where it is, since there is nothing to go back to.
   *
   * @returns A promise that settles once the click has been committed or dropped, and
   * never rejects: a failure is logged, unless the read already gave the busy notice or
   * logged it.
   */
  selectClassFromTree(item: ClassItem): Promise<void> {
    const session = this.session();
    const { dictIndex } = this.state;
    return this.startClick(
      item,
      item.className === this.state.className,
      async (isLatest, withdraw) => {
        // A refresh can move the selected dictionary to another index while the click reads,
        // and a class read at the old one may be another dictionary's class of that name.
        const stillApplies = () => isLatest() && this.state.dictIndex === dictIndex;
        const waiting = clickWait(VIEW_CLASSES, withdraw, session);
        try {
          // Committed in turn, as a dictionary click is.
          const committed = await this.inReadOrder(async () => {
            const selection = await this.readClassSelection(
              item,
              dictIndex,
              stillApplies,
              waiting.wait,
            );
            if (!selection || !stillApplies()) return false;
            this.commitClick(this.views?.klass, item, () =>
              this.commitClassSelection(item, selection, true),
            );
            return true;
          });
          if (committed) return;
        } catch (e) {
          logClickFailure(e, this.session() !== session);
          if (this.state.className === item.className) return;
        } finally {
          waiting.done();
        }
        if (this.dropClick(item, isLatest) && this.state.className !== undefined)
          this.rehighlightSelection(this.views?.klass, new ClassItem(this.state.className));
      },
    );
  }

  // What selecting `item` in the dictionary at `dictIndex` would show, or undefined once
  // the click no longer applies, so the queries it hasn't started yet are skipped.
  private async readClassSelection(
    item: ClassItem,
    dictIndex: number | undefined,
    stillApplies: () => boolean,
    click?: queries.ClickWait,
  ): Promise<ClassSelection | undefined> {
    const session = this.session();
    if (!stillApplies()) return undefined;
    if (!session) return { envLines: [], hierarchy: noHierarchy() };
    const envLines =
      dictIndex === undefined
        ? []
        : await queries.getClassEnvironmentsAsync(
            session,
            dictIndex,
            item.className,
            this.maxEnv(),
            click,
          );
    if (!stillApplies()) return undefined;
    return {
      envLines,
      hierarchy: await this.fetchHierarchyAsync(session, item.className, dictIndex, click),
    };
  }

  // What revealing `className` in dictionary `dictIndex` shows: `known` when the caller has just
  // read the dictionary, else read with the class, without blocking VS Code. Undefined once
  // `stillApplies` no longer holds.
  private async readRevealSelection(
    { dictName, dictIndex, className }: RevealTarget,
    stillApplies: () => boolean,
    click?: queries.ClickWait,
    known?: DictSelection,
  ): Promise<(DictSelection & ClassSelection) | undefined> {
    const dict =
      known ??
      (await this.readDictSelection(new DictItem(dictName, dictIndex), stillApplies, click));
    if (!dict) return undefined;
    const klass = await this.readClassSelection(
      new ClassItem(className),
      dictIndex,
      stillApplies,
      click,
    );
    return klass && { ...dict, ...klass };
  }

  // Runs a row click, unless it repeats the one still pending or just dropped (VS Code
  // reports a class or dictionary click twice, once as a selection and once through the
  // row's command) or clicks the row already selected. Clicking the
  // selected row abandons a click pending in the same pane: the user went back. One
  // pending in another pane is left alone, and so is one in the same pane while that
  // row is being highlighted again, since that highlight's selection event lands here
  // too. A real click back to that row during the move is indistinguishable and is
  // ignored too; the window lasts until the reveal settles.
  private startClick(
    item: ClickedRow,
    alreadySelected: boolean,
    run: (isLatest: () => boolean, withdraw: vscode.CancellationToken) => Promise<void>,
  ): Promise<void> {
    const pending = this.pendingClick;
    if (pending && sameRow(pending.item, item)) return pending.done;
    const dropped = this.droppedClick;
    if (dropped && sameRow(dropped.item, item) && Date.now() - dropped.at < SECOND_REPORT_MS) {
      this.droppedClick = undefined;
      return Promise.resolve();
    }
    if (alreadySelected) {
      const rehighlighting = [...this.rowsBeingRehighlighted].some((row) => sameRow(row, item));
      // A real click back to where the panes are takes back whatever still waits to move them.
      if (!rehighlighting) this.withdrawWaitingClicks();
      // A pending Hierarchy click would change the class too.
      const goesBack =
        pending &&
        (samePane(pending.item, item) ||
          (item instanceof ClassItem && pending.item instanceof HierarchyItem));
      if (pending && goesBack) {
        if (rehighlighting) pending.highlightMoved = true;
        else this.pendingClick = undefined;
      }
      return Promise.resolve();
    }
    const click: PendingClick = {
      item,
      startedAt: Date.now(),
      done: Promise.resolve(),
      withdraw: new vscode.CancellationTokenSource(),
    };
    this.pendingClick = click;
    this.clicksMade++;
    this.withdrawWaitingClicks();
    click.done = run(() => this.pendingClick === click, click.withdraw.token);
    void click.done.finally(() => click.withdraw.dispose());
    return click.done;
  }

  // Commits the latest click, then highlights its row again if a move-back left the
  // highlight on the previous row while the click read.
  private commitClick<T>(
    view: vscode.TreeView<T> | undefined,
    item: T & (ClassItem | DictItem),
    commit: () => void,
  ): void {
    const highlightMoved = this.pendingClick?.highlightMoved;
    commit();
    if (highlightMoved) this.rehighlightSelection(view, item);
  }

  // Highlights the selected row again when the pane highlights another one. VS Code
  // delivers the selection event this fires before the reveal settles (40 of 40 reveals
  // in VS Code 1.129.1 and 1.144.0), so the row stops counting as being highlighted again once it does.
  private rehighlightSelection<T>(
    view: vscode.TreeView<T> | undefined,
    row: T & (ClassItem | DictItem),
  ): void {
    this.rowsBeingRehighlighted.add(row);
    void this.revealCascade(view, row).finally(() => this.rowsBeingRehighlighted.delete(row));
  }

  // Ends a click that didn't commit. Answers whether its pane's highlight should go back to
  // the selection: not when a later click in the same pane has already moved it.
  private dropClick(item: ClickedRow, isLatest: () => boolean): boolean {
    if (isLatest() && this.pendingClick) {
      this.droppedClick = { item, at: this.pendingClick.startedAt };
      this.pendingClick = undefined;
    }
    const later = this.pendingClick;
    return !(later && samePane(later.item, item));
  }

  // Resolve a class's dictionary (name + 1-based index) without blocking VS Code. Prefers the
  // given dict name -- at `dictIndex` when the caller knows its position, since two dictionaries
  // can share a name -- and falls back to looking the class up by name when it's blank or
  // unresolvable. A Hierarchy node names its dictionary when the hierarchy query could place the
  // class; one it couldn't, such as a class reachable only in another symbol-list scope, is
  // looked up by name so nodes like Object always navigate.
  private async resolveClassDictAsync(
    session: ActiveSession,
    className: string,
    dictName?: string,
    dictIndex?: number,
    click?: queries.ClickWait,
  ): Promise<{ dictName: string; dictIndex: number } | undefined> {
    if (dictName) {
      const names = await queries.getDictionaryNamesAsync(session, click);
      const index = resolveDictionaryIndex(names, dictName, dictIndex);
      if (index > 0) return { dictName, dictIndex: index };
    }
    const [match] = await queries.getClassNameEntriesForAsync(session, className, click);
    return match ? { dictName: match.dictName, dictIndex: match.dictIndex } : undefined;
  }

  // resolveClassDictAsync for a command. Answers null, and the command stops without a word of
  // its own, when the session refused the lookup or the user stopped it (both already reported),
  // or the user switched sessions while it ran: its answer is about the old session.
  private async locateClassFor(
    session: ActiveSession,
    className: string,
    dictName?: string,
    dictIndex?: number,
  ): Promise<{ dictName: string; dictIndex: number } | undefined | null> {
    try {
      const where = await this.resolveClassDictAsync(session, className, dictName, dictIndex);
      return this.session() === session ? where : null;
    } catch (e) {
      if (queries.isQuietEnding(e)) return null;
      throw e;
    }
  }

  // Open a class's (editable, compilable) definition editor. `item` comes from
  // the inline button (which doesn't change tree selection); falls back to the
  // currently-selected class for Find Class / new-class flows. `pin` pins it
  // in the neighbouring editor group so several definitions can be compared.
  async openClassDefinition(item?: ClassItem, pin = false): Promise<void> {
    const className = item?.className ?? this.state.className;
    if (
      this.state.dictName === undefined ||
      className === undefined ||
      this.state.dictIndex === undefined
    ) {
      return;
    }
    await this.openDefinitionFor(className, this.state.dictName, this.state.dictIndex, pin);
  }

  // Open a class's (editable) comment editor — the same gemstone://…/comment
  // document the System Browser saves, but reached from the Explorer's class row
  // or Classes-pane toolbar. Opens to the side so the comment sits alongside
  // whatever the developer is reading, and as a PREVIEW tab rather than a pinned
  // one: reading a comment is usually a peek, and a preview tab is reused by the
  // next one and dismissed with a single click instead of two (#387).
  // Double-clicking the tab still promotes it to a permanent one. `item` comes
  // from the inline button; falls back to the selected class for the toolbar /
  // palette.
  async openClassComment(item?: ClassItem): Promise<void> {
    const className = item?.className ?? this.state.className;
    if (
      this.state.dictName === undefined ||
      className === undefined ||
      this.state.dictIndex === undefined
    ) {
      return;
    }
    await this.openCommentFor(className, this.state.dictName, this.state.dictIndex);
  }

  // Same as openClassComment, but for a Hierarchy node — resolves the class's own
  // dictionary (it may live elsewhere than the currently-shown one), mirroring
  // openHierarchyDefinition.
  async openHierarchyComment(item: HierarchyItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const resolved = await this.locateClassFor(
      session,
      item.className,
      item.dictName,
      item.dictIndex,
    );
    if (resolved === null) return;
    if (!resolved) {
      void vscode.window.showWarningMessage(`Can't locate class ${item.className}.`);
      return;
    }
    await this.openCommentFor(item.className, resolved.dictName, resolved.dictIndex);
  }

  // An open normally fires onDidChangeActiveTextEditor, and the mark lets syncToEditor know
  // the Explorer caused it. But if the editor is ALREADY the active one (the user clicked the
  // row or class whose tab is focused), re-showing it fires no such event: a mark would never
  // be consumed, and would later swallow a genuine open of the same editor from somewhere
  // else -- a GemStone Search result, a tab focus -- leaving the Explorer on the wrong class.
  // Only mark when the active editor is actually going to change.
  private markSelfOpen(uri: vscode.Uri): void {
    const key = selfOpenKey(uri);
    const active = vscode.window.activeTextEditor?.document.uri;
    if (active === undefined || selfOpenKey(active) !== key) {
      this.selfOpenedUris.add(key);
    }
  }

  private async openCommentFor(
    className: string,
    dictName: string,
    dictIndex: number,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    const uri = buildClassCommentUri(session.id, dictName, className, dictIndex);
    this.markSelfOpen(uri);
    const doc = await vscode.workspace.openTextDocument(uri);
    await openGemstoneDocument(doc, 'preview', this.placement);
  }

  // Generate an editable Grail `.py` stub for a class. Invoked from the Classes-
  // and Hierarchy-pane context menus (with a tree item) or the Command Palette
  // (no item — falls back to the current selection, then a class picker).
  async generateGrailStub(item?: ClassItem | HierarchyItem): Promise<void> {
    const session = this.session();
    if (!session) {
      void vscode.window.showWarningMessage('No active GemStone session.');
      return;
    }

    let className: string | undefined;
    let dictName: string | undefined;
    let dictIndex: number | undefined;
    if (item instanceof ClassItem) {
      className = item.className;
      dictName = this.state.dictName;
      dictIndex = this.state.dictIndex;
    } else if (item instanceof HierarchyItem) {
      className = item.className;
      const resolved = await this.locateClassFor(
        session,
        item.className,
        item.dictName,
        item.dictIndex,
      );
      if (resolved === null) return;
      dictName = resolved?.dictName;
      dictIndex = resolved?.dictIndex;
    } else if (this.state.className) {
      className = this.state.className;
      dictName = this.state.dictName;
      dictIndex = this.state.dictIndex;
    }

    if (!className) {
      const entry = await this.pickClass(session);
      if (!entry) return;
      ({ className, dictName, dictIndex } = entry);
    }
    if (!dictName || dictIndex === undefined) {
      const resolved = await this.locateClassFor(session, className, dictName);
      if (resolved === null) return;
      if (!resolved) {
        void vscode.window.showWarningMessage(`Can't locate class ${className}.`);
        return;
      }
      ({ dictName, dictIndex } = resolved);
    }

    await generateAndSaveGrailStub(session, className, dictName, dictIndex);
  }

  // Prompt for a class across the whole symbolList (Command Palette entry point).
  private async pickClass(
    session: ActiveSession,
  ): Promise<{ className: string; dictName: string; dictIndex: number } | undefined> {
    const classes = await loadAllClassNames(session);
    if (!classes) return undefined;
    if (classes.length === 0) {
      void vscode.window.showInformationMessage('No classes found in this session.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      classes.map((c) => ({ label: c.className, description: c.dictName, entry: c })),
      { placeHolder: 'Select a class to generate a Grail .py stub for', matchOnDescription: true },
    );
    return picked
      ? {
          className: picked.entry.className,
          dictName: picked.entry.dictName,
          dictIndex: picked.entry.dictIndex,
        }
      : undefined;
  }

  // Open the definition of a class shown in the Hierarchy pane (which may live
  // in a different dictionary than the one currently browsed). Opens to the side
  // like the Classes-pane button, without changing the navigator selection.
  async openHierarchyDefinition(item: HierarchyItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const resolved = await this.locateClassFor(
      session,
      item.className,
      item.dictName,
      item.dictIndex,
    );
    if (resolved === null) return;
    if (!resolved) {
      void vscode.window.showWarningMessage(`Can't locate class ${item.className}.`);
      return;
    }
    await this.openDefinitionFor(item.className, resolved.dictName, resolved.dictIndex, true);
  }

  private async openDefinitionFor(
    className: string,
    dictName: string,
    dictIndex: number,
    pin: boolean,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    const uri = buildClassDefinitionUri(session.id, dictName, className, dictIndex);
    this.markSelfOpen(uri);
    const doc = await vscode.workspace.openTextDocument(uri);
    await openGemstoneDocument(doc, pin ? 'pin' : 'preview', this.placement);
  }

  // Manual double-click detection for the Classes pane: VS Code trees have no
  // double-click event, so a class row's `command` (fired on each click) records
  // the click; two that each select the same class within the threshold open its
  // definition.
  private readonly classClicks = new DoubleClickDetector(500);
  handleClassClick(className: string): void {
    // (Re)select the class even when VS Code's tree still shows it highlighted from
    // a DIFFERENT dictionary: a same-named class in another dictionary shares this
    // row's tree id (`k:<className>`), so switching dictionaries leaves the row
    // highlighted while selectDict cleared the controller's className — and clicking
    // the already-highlighted row fires no onDidChangeSelection, so the hierarchy
    // would never reload. classClicked fires on EVERY click, so re-sync here. The
    // classView selection wiring reports the same click; selectClassFromTree reads it once.
    const { dictIndex } = this.state;
    const selected = this.selectClassFromTree(new ClassItem(className));
    // Recorded now, so the threshold runs from the click itself rather than from when a
    // slow read answers.
    const click = this.classClicks.click(className);
    // Settled, a click that left its class unselected (refused while busy, dropped, or
    // replaced by another dictionary's selection) opens nothing, and is withdrawn so the
    // next click on the class can't pair with it.
    void this.openFromExplorer(
      selected.then(() => {
        if (this.state.className !== className || this.state.dictIndex !== dictIndex) {
          click.withdraw();
          return;
        }
        if (click.completesPair) return this.openClassDefinition(new ClassItem(className));
      }),
    );
  }

  // Opens an editor for an Explorer click or row button, answering whether it opened. VS Code
  // hands a failed open back as a plain Error that keeps only its message, so a refused or
  // cancelled read, which has already said so, is recognised by its wording. For the other ways
  // a run holds a session only the session's state is known, which can't tell a refusal from a
  // real failure, so those get a plain log line rather than a warning; a run that ended in
  // between can still leave one needless warning.
  private openFromExplorer(open: Promise<void>): Promise<boolean> {
    const openedIn = this.session();
    return open.then(
      () => true,
      (e: unknown) => {
        if (this.session() !== openedIn) return false;
        if (queries.isBusyRefusal(e) || e instanceof NbCancelledError) return false;
        const message = e instanceof Error ? e.message : String(e);
        if (QUIET_OPEN_FAILURES.some((quiet) => message.includes(quiet))) return false;
        if (openedIn && runHolds(openedIn)) {
          logInfo(`Explorer could not open the editor while a run held the session: ${message}`);
          return false;
        }
        logWarning(`Explorer could not open the editor: ${message}`);
        return false;
      },
    );
  }

  // A method open the click's other report is already making, for that report to share.
  private methodOpeningFor(node: MethodItem, mode: OpenSourceMode): MethodOpening | undefined {
    const uri = this.methodSourceUri(node.isMeta, node.info)?.toString();
    const opening = this.methodOpening;
    return uri !== undefined && opening?.uri === uri && opening.mode === mode ? opening : undefined;
  }

  // Answers whether the method opened. VS Code reports one click twice, as a selection change
  // and as the row's command (handleMethodClick), in no promised order: the second report
  // shares the first's open, which alone reports a failure.
  openClickedMethod(node: MethodItem, mode: OpenSourceMode = 'preview'): Promise<boolean> {
    if (this.expandsInPlace(node, mode)) return Promise.resolve(this.noteExpandedMethod(node));
    const opening = this.methodOpeningFor(node, mode);
    if (opening) return opening.done;
    return this.openFromExplorer(this.openMethod(node, mode));
  }

  // A single click in a side-by-side list expands the method in place, its source shown as
  // lines under it (VS Code expands the row; methodSourceLines reads them), so a class method
  // and an instance method can be read at once. Double-click and Ctrl+Enter still open an
  // editor, and so does any click in the Explorer's own Methods pane.
  private expandsInPlace(node: MethodItem, mode: OpenSourceMode): boolean {
    return mode === 'preview' && node.inSideBySidePane && this.sideBySideOpen;
  }

  // The click selects the method and puts it on the navigation trail, as opening it would.
  private noteExpandedMethod(node: MethodItem): boolean {
    this.state.selectedIsMeta = node.isMeta;
    this.state.selectedSelector = node.info.selector;
    this.recordLanding({ selector: node.info.selector, isMeta: node.isMeta });
    this.showInPreview(node);
    // VS Code expands a row that has a command only from its arrow, so the click expands it.
    void Promise.resolve(
      this.methodRevealTarget(node.isMeta).view?.reveal(node, {
        expand: true,
        select: false,
        focus: false,
      }),
    ).catch(() => undefined);
    return true;
  }

  // Expanded methods' source and the Source view beside the lists (explorerSideBySide.ts).
  private readonly sideSource = new SideBySideSource({
    session: () => this.session(),
    state: () => this.state,
    isOpen: () => this._sideBySideOpen,
    open: (node) => this.openClickedMethod(node, 'keep'),
    current: (node) => {
      const info = this.selectorsFor(node.isMeta, ALL_METHODS_CATEGORY).find(
        (i) => i.selector === node.info.selector,
      );
      return info && this.sideRowNode(node.isMeta, info);
    },
    reloadRow: (node) =>
      (node.isMeta ? this.classMethodProvider : this.instanceMethodProvider).refresh(node),
    clickWait,
    environmentId: EXPLORER_METHOD_ENVIRONMENT,
  });

  forgetSourceReads(): void {
    this.sideSource.forget();
  }

  methodSourceLines(node: MethodItem): Promise<MethodSourceLineItem[]> {
    return this.sideSource.methodSourceLines(node);
  }

  setMethodPreview(preview: MethodPreviewViewProvider): void {
    this.sideSource.setPreview(preview);
  }

  showInPreview(node: MethodItem): void {
    this.sideSource.show(node);
  }

  openPreviewedMethod(): void {
    this.sideSource.openPreviewed();
  }

  private clearStalePreview(): void {
    this.sideSource.clearStale();
  }

  handleSourceLineClick(line: MethodSourceLineItem): void {
    this.sideSource.handleSourceLineClick(line);
  }

  openClickedDefinition(item?: ClassItem, pin = false): void {
    void this.openFromExplorer(this.openClassDefinition(item, pin));
  }

  // Same manual double-click detection for the Methods pane: a single click opens the
  // method as a preview tab; a double-click on the same row promotes it to a permanent
  // tab so a later single click elsewhere won't replace it.
  private readonly methodClicks = new DoubleClickDetector(500);
  handleMethodClick(node: MethodItem): void {
    const click = this.methodClicks.click(`${node.isMeta}:${node.info.selector}`);
    if (click.completesPair) {
      void this.openClickedMethod(node, 'keep');
      return;
    }
    // Usually the click's selection change opens the method. But a refused open leaves
    // its row highlighted, and clicking a highlighted row changes no selection, so a
    // click on a method that isn't the selected one opens it here, as handleClassClick
    // re-syncs a class. Either way, a click that opened nothing is withdrawn so the
    // next one can't pair with it.
    if (
      !this.methodOpeningFor(node, 'preview') &&
      this.state.selectedSelector === node.info.selector &&
      // The same selector on the other side is another method; an unrecorded side is not.
      (this.state.selectedIsMeta ?? node.isMeta) === node.isMeta
    )
      return;
    void this.openClickedMethod(node).then((ok) => {
      if (!ok) click.withdraw();
    });
  }

  // ── Hierarchy pane ──────────────────────────────────────────────────────────

  // Fetch the selected class's superclass chain + immediate subclasses.
  private loadHierarchy(): void {
    const { className, dictIndex } = this.state;
    const lineage = this.readHierarchy(className, dictIndex);
    this.commitHierarchy(lineage.value, className, dictIndex);
    if (lineage.refused) this.readAgainOnceFree('hierarchy');
  }

  // The Hierarchy pane's rows for `className` in dictionary `dictIndex`; see readOrKeep.
  private readHierarchy(className: string | undefined, dictIndex: number | undefined) {
    const shown = this.hierarchyFor;
    return readOrKeep(
      () => this.fetchHierarchy(className, dictIndex),
      () =>
        shown.className === className && shown.dictIndex === dictIndex
          ? { chain: this.hierChain, subs: this.hierSubs }
          : undefined,
      noHierarchy,
    );
  }

  private commitHierarchy(
    hierarchy: ClassHierarchy,
    className: string | undefined,
    dictIndex: number | undefined,
  ): void {
    this.hierChain = hierarchy.chain;
    this.hierSubs = hierarchy.subs;
    this.hierarchyFor = { className, dictIndex };
    this.readSinceRefused('hierarchy');
  }

  // The Hierarchy pane's rows for `className` in the selected dictionary. A read a busy
  // session refused is thrown, since it says nothing about the class; any other failure
  // answers no rows.
  private fetchHierarchy(
    className: string | undefined,
    dictIndex = this.state.dictIndex,
  ): ClassHierarchy {
    const session = this.session();
    if (!session || className === undefined) return noHierarchy();
    let entries: queries.ClassHierarchyEntry[];
    try {
      // Scope the lookup to the selected dictionary: without dictIndex, a class
      // name shadowed across dictionaries resolves to the global first match, so
      // the Hierarchy pane would show the OTHER dictionary's class's lineage.
      entries = queries.getClassHierarchy(session, className, dictIndex);
    } catch (e) {
      if (queries.isBusyRefusal(e)) throw e;
      return noHierarchy();
    }
    return hierarchyFrom(entries);
  }

  // fetchHierarchy without blocking VS Code. A cancelled read is thrown too.
  private async fetchHierarchyAsync(
    session: ActiveSession,
    className: string,
    dictIndex: number | undefined,
    click?: queries.ClickWait,
  ): Promise<ClassHierarchy> {
    let entries: queries.ClassHierarchyEntry[];
    try {
      entries = await queries.getClassHierarchyAsync(session, className, dictIndex, click);
    } catch (e) {
      if (queries.isBusyRefusal(e) || e instanceof NbCancelledError) throw e;
      return noHierarchy();
    }
    return hierarchyFrom(entries);
  }

  // Children of a hierarchy node (for HierarchyProvider): the chain nests as a
  // single branch (each ancestor's only child is the next), and the class itself
  // parents its subclasses.
  hierarchyChildren(element?: HierarchyItem): HierarchyItem[] {
    if (this.hierChain.length === 0) return [];
    const lastIdx = this.hierChain.length - 1;
    const chainItem = (i: number): HierarchyItem => {
      const e = this.hierChain[i];
      const isSelf = i === lastIdx;
      const hasChildren = !isSelf || this.hierSubs.length > 0;
      const item = new HierarchyItem(
        e.className,
        e.dictName,
        isSelf ? 'self' : 'ancestor',
        i,
        hasChildren,
        this.classVersion(e.className),
        e.dictIndex,
        e.binding,
      );
      // Each row carries its own dictionary — an ancestor often lives in another
      // one — so the affordance and the outcome are for the right class.
      this.decorateTestRow(item, e.dictName, e.className);
      return item;
    };
    if (!element) return [chainItem(0)];
    if (element.role === 'subclass') return [];
    if (element.chainIndex < lastIdx) return [chainItem(element.chainIndex + 1)];
    // element is the current class → list its subclasses.
    return this.hierSubs.map((s) => {
      const item = new HierarchyItem(
        s.className,
        s.dictName,
        'subclass',
        -1,
        false,
        this.classVersion(s.className),
        s.dictIndex,
        s.binding,
      );
      this.decorateTestRow(item, s.dictName, s.className);
      return item;
    });
  }

  // Select the current class's node in the Hierarchy pane so its selection stays
  // in sync with the Classes pane.
  // A cascade highlight: it follows the Classes pane's selection, so it must not
  // open a collapsed Hierarchy pane. See revealCascade.
  async revealHierarchySelf(): Promise<void> {
    if (this.hierChain.length === 0) return;
    const lastIdx = this.hierChain.length - 1;
    const e = this.hierChain[lastIdx];
    const self = new HierarchyItem(
      e.className,
      e.dictName,
      'self',
      lastIdx,
      this.hierSubs.length > 0,
      undefined,
      e.dictIndex,
      e.binding,
    );
    // Expanded on purpose: VS Code remembers a row collapsed under its id, so a class that briefly
    // had no subclasses -- re-versioned by a refactoring, or by its undo -- otherwise came back as a
    // closed row, and showing the subclasses is the point of the pane. Unless the user closed it:
    // VS Code reports a collapse only when someone collapses a row, never for a row that came back
    // closed, so honouring the user's collapse leaves the disappearing-subclasses case still fixed.
    const expand =
      this.hierSubs.length > 0 &&
      !this.hierarchyCollapsedByUser.has(
        hierarchyRowKey(self.className, self.dictIndex, self.dictName),
      );
    this.rowsBeingRehighlighted.add(self);
    try {
      await this.revealCascade(this.views?.hierarchy, self, {
        select: true,
        focus: false,
        ...(expand ? { expand: true } : {}),
      });
    } finally {
      this.rowsBeingRehighlighted.delete(self);
    }
  }

  onHierarchyRowCollapsed(item: HierarchyItem): void {
    this.hierarchyCollapsedByUser.add(
      hierarchyRowKey(item.className, item.dictIndex, item.dictName),
    );
  }

  onHierarchyRowExpanded(item: HierarchyItem): void {
    this.hierarchyCollapsedByUser.delete(
      hierarchyRowKey(item.className, item.dictIndex, item.dictName),
    );
  }

  hierarchyParent(element: HierarchyItem): HierarchyItem | undefined {
    if (element.role === 'subclass') {
      const selfIdx = this.hierChain.length - 1;
      if (selfIdx < 0) return undefined;
      const e = this.hierChain[selfIdx];
      return new HierarchyItem(
        e.className,
        e.dictName,
        'self',
        selfIdx,
        true,
        undefined,
        e.dictIndex,
        e.binding,
      );
    }
    if (element.chainIndex <= 0) return undefined;
    const i = element.chainIndex - 1;
    const e = this.hierChain[i];
    return new HierarchyItem(
      e.className,
      e.dictName,
      'ancestor',
      i,
      true,
      undefined,
      e.dictIndex,
      e.binding,
    );
  }

  /**
   * Navigates to the class of a Hierarchy node the user clicked, reloading the panes
   * around it, and reads it without blocking VS Code.
   *
   * It is a row click like a class or dictionary click: the latest click wins, a jump made
   * while it reads replaces it, and a click back on the selected class's own row cancels it.
   * When it doesn't take, the Hierarchy pane's highlight goes back to the selected class.
   *
   * @returns A promise that settles once the click has been committed or dropped, and
   * never rejects.
   */
  selectHierarchyNode(item: HierarchyItem): Promise<void> {
    return this.startClick(item, item.role === 'self', (isLatest, withdraw) =>
      this.revealHierarchyNode(item, isLatest, withdraw),
    );
  }

  private async revealHierarchyNode(
    item: HierarchyItem,
    isLatest: () => boolean,
    withdraw: vscode.CancellationToken,
  ): Promise<void> {
    const session = this.session();
    // A refresh can move the dictionary the node resolved to to another index.
    const moves = this.dictionaryMoves;
    const stillApplies = () => isLatest() && this.dictionaryMoves === moves;
    const waiting = clickWait(VIEW_HIERARCHY, withdraw, session);
    try {
      // Committed in turn, as a dictionary click is; commitReveal commits before its first await.
      const read = await this.inReadOrder(async () => {
        const found = await this.readHierarchyNode(item, stillApplies, waiting.wait);
        if (!found || !stillApplies()) return found === null ? null : undefined;
        return { committed: this.commitReveal(found.target, found.selection) };
      });
      if (read) return await read.committed;
      if (read === null && stillApplies())
        void vscode.window.showWarningMessage(`Can't locate class ${item.className}.`);
    } catch (e) {
      logClickFailure(e, this.session() !== session);
    } finally {
      waiting.done();
    }
    if (this.dropClick(item, isLatest)) void this.revealHierarchySelf();
  }

  // What revealing the node's class would show: null when the class can't be found,
  // undefined once the click no longer applies, so the reads it hasn't started are skipped.
  private async readHierarchyNode(
    item: HierarchyItem,
    stillApplies: () => boolean,
    click?: queries.ClickWait,
  ): Promise<
    { target: RevealTarget; selection: DictSelection & ClassSelection } | null | undefined
  > {
    const session = this.session();
    if (!session || !stillApplies()) return undefined;
    const where = await this.resolveClassDictAsync(
      session,
      item.className,
      item.dictName,
      item.dictIndex,
      click,
    );
    if (!where) return null;
    if (!stillApplies()) return undefined;
    const target = { ...where, className: item.className };
    const selection = await this.readRevealSelection(target, stillApplies, click);
    return selection && { target, selection };
  }

  // All distinct category paths in the current dictionary (incl. just-created).
  private allCategoryPaths(): string[] {
    const set = new Set(
      this.classCategoryEntries.map((e) => e.category).filter((c) => c && c.length),
    );
    for (const c of this.newClassCategories) set.add(c);
    return [...set];
  }

  // When the category pane is filtered, it drops the tree and shows a flat list
  // of matching full category paths (mirrors the Methods pane's filter mode).
  categoryFilterActive(): boolean {
    return this.getFilter(VIEW_CATEGORIES) !== undefined;
  }
  filteredCategoryPaths(): string[] {
    return this.applyFilter(
      this.allCategoryPaths().sort((a, b) => a.localeCompare(b)),
      VIEW_CATEGORIES,
    );
  }

  // Direct child category-nodes under `parentPath` (undefined = top level),
  // built from the '-' segments of every category path (see explorerCategories).
  categoryChildren(
    parentPath?: string,
  ): { segment: string; fullPath: string; hasChildren: boolean }[] {
    return categoryChildNodes(this.allCategoryPaths(), parentPath);
  }

  // The parent node of a category path (for TreeView.reveal / getParent), or
  // undefined when it's a top-level segment.
  categoryParent(fullPath: string): ClassCategoryItem | undefined {
    const parent = categoryParentPath(fullPath);
    return parent ? new ClassCategoryItem(parent.segment, parent.fullPath, true) : undefined;
  }

  // Class names in the selected dictionary. When a category node is selected,
  // include the classes in that category AND all of its sub-categories (so a
  // "super" category shows everything beneath it). No selection = all classes.
  classNames(): string[] {
    const { classCategory } = this.state;
    const names = this.classCategoryEntries
      .filter((e) => categoryMatches(e.category, classCategory))
      .map((e) => e.className);
    return this.applyFilter(
      [...new Set(names)].sort((a, b) => a.localeCompare(b)),
      VIEW_CLASSES,
    );
  }

  // ── Instance-variable sub-tree (Classes pane) ────────────────────────────────

  /**
   * Reads dictionary `dictIndex`'s classes and row details again after an edit, as a Refresh
   * does: without blocking VS Code, in read order, waiting out a run with the Classes pane's
   * progress bar. Undefined when the read failed, which the panes survive with what they
   * showed, or `stillApplies` no longer holds once it answers.
   */
  private async readListingAfterEdit(
    session: ActiveSession,
    dictIndex: number,
    stillApplies: () => boolean,
  ): Promise<queries.DictionaryListing | undefined> {
    try {
      return await this.inReadOrderWaiting(
        VIEW_CLASSES,
        this.sessionWithdraw.token,
        async (wait) => {
          if (!stillApplies()) return undefined;
          const listing = await queries.getDictionaryListingAsync(session, dictIndex, wait);
          return stillApplies() ? listing : undefined;
        },
      );
    } catch (e) {
      if (queries.isBusyRefusal(e)) this.readAgainOnceFree('refresh');
      else logClickFailure(e, this.session() !== session);
      // The edit may have changed an expanded class's variables, listing or not.
      this.forgetClassRows();
      return undefined;
    }
  }

  // Reads the shown dictionary's classes again after an edit, and puts them in the Classes pane
  // unless the user moved to another dictionary or session meanwhile. Answers what it read.
  private async reloadShownListing(
    session: ActiveSession,
  ): Promise<queries.DictionaryListing | undefined> {
    const shown = this.state.dictIndex;
    if (shown === undefined) return undefined;
    const listing = await this.readListingAfterEdit(
      session,
      shown,
      () => this.session() === session && this.state.dictIndex === shown,
    );
    if (listing) this.commitListing(listing, shown);
    return listing;
  }

  // Puts dictionary `dictIndex`'s re-read classes and row details in the Classes pane.
  private commitListing({ entries, ...rowDetails }: queries.DictionaryListing, dictIndex: number) {
    this.classCategoryEntries = entries;
    this.commitClassRowMetadata(rowDetails, dictIndex);
  }

  private commitClassRowMetadata(metadata: ClassRowMetadata, dictIndex: number | undefined): void {
    this.rowDetailsDictIndex = dictIndex;
    this.forgetClassRows();
    this.definedIvarCounts = metadata.definedIvarCounts;
    this.definedClassVarCounts = metadata.definedClassVarCounts;
    this.classVersions = metadata.classVersions;
  }

  // Whether a class has locally-defined instance variables.
  classHasDefinedIvars(className: string): boolean {
    return (this.definedIvarCounts.get(className) ?? 0) > 0;
  }

  // Whether a class has locally-defined variables of EITHER kind — the class row
  // shows an expansion chevron when it has instance OR class variables to reveal,
  // and `variableSides` builds rows on exactly the same condition.
  classHasDefinedVars(className: string): boolean {
    return (
      this.classHasDefinedIvars(className) || (this.definedClassVarCounts.get(className) ?? 0) > 0
    );
  }

  // Whether a class carries a real comment — drives whether the row offers the
  // comment button at all (#387), so the button never promises a document
  // that turns out to be GemStone's synthesised "No class-specific documentation
  // for …" placeholder. Answered from the set derived from the class list already
  // fetched for this dictionary, so asking costs no extra query and no scan. Saving
  // a comment in this session keeps the set in step without a refetch, through
  // onClassCommentSaved. A class we have no entry for (a stale row, or one from
  // another dictionary) is treated as uncommented: the Classes-pane toolbar button
  // still reaches it, so nothing becomes unreachable.
  classHasComment(className: string): boolean {
    return this.commentedClasses.has(className);
  }

  // The class's position in its class history when it has more than one version in
  // the current dictionary (so the row renders `Foo[v2/3]` and says "version 2 of 3"
  // on hover), or undefined for a single-version class (a plain `Foo`). The two item
  // classes do the formatting — see versionTagOf / versionTooltipOf — so the tag and
  // its explanation cannot drift apart between the Classes and Hierarchy panes.
  classVersion(className: string): queries.ClassVersionInfo | undefined {
    return this.classVersions.get(className);
  }

  /**
   * What `className`'s row in the Classes pane shows when expanded: the instance
   * and class variables it declares itself, and whether it has subclasses (the
   * ▼ arrow on its instance variables). Fetched without blocking VS Code and
   * remembered until the class list reloads.
   *
   * A run holding the session makes the fetch wait, with the Classes pane's
   * progress bar. A fetch refused, cancelled by the user, or taken back because
   * the class list reloaded answers an empty row and isn't remembered, so the
   * row fills in once asked again. Any other failure is remembered as an empty row.
   */
  classRow(className: string): Promise<queries.ClassRowContents> {
    const known = this.classRows.get(className);
    if (known) return known;
    const session = this.session();
    if (!session) return Promise.resolve(EMPTY_CLASS_ROW);

    const row = this.fetchClassRow(session, className);
    this.classRows.set(className, row);
    return row;
  }

  // Never rejects: every caller sharing the fetch gets a row.
  private async fetchClassRow(
    session: ActiveSession,
    className: string,
  ): Promise<queries.ClassRowContents> {
    const dictIndex = this.state.dictIndex;
    const cleared = this.classRowsCleared;
    const waiting = clickWait(VIEW_CLASSES, this.classRowsWithdraw.token, session);
    try {
      return await this.inReadOrder(() =>
        cleared === this.classRowsCleared
          ? queries.classRowContents(session, className, dictIndex, waiting.wait)
          : Promise.resolve(EMPTY_CLASS_ROW),
      );
    } catch (e) {
      if (
        (queries.isBusyRefusal(e) || e instanceof NbCancelledError) &&
        cleared === this.classRowsCleared
      ) {
        this.classRows.delete(className);
      }
      return EMPTY_CLASS_ROW;
    } finally {
      waiting.done();
    }
  }

  private withdrawWaitingLanding(): void {
    this.landingWithdraw = renewed(this.landingWithdraw);
  }

  // A click somewhere else takes back a method open or a jump still waiting for a run, so
  // the last click is the one that lands. (Row clicks replace each other: see pendingClick.)
  private withdrawWaitingClicks(): void {
    this.methodOpening?.withdraw.cancel();
    this.withdrawWaitingLanding();
    this.takeBackWaitingJump();
  }

  private takeBackWaitingJump(): void {
    if (this.jumpsLanding === 0) this.history.abandonWaitingJump();
  }

  private forgetClassRows(): void {
    this.classRows.clear();
    this.classRowsCleared++;
    this.classRowsWithdraw = renewed(this.classRowsWithdraw);
  }

  /**
   * Runs `read` once every read queued before it has settled. Each query
   * already waits its turn on the session, so this isn't what keeps rows from
   * refusing each other. The session orders single queries; this orders whole
   * reads, which may be several queries (a class click runs two), so no
   * other read lands between them, and `readAgain` reads for the selection the
   * click queued before it leaves. It also lets a row read decide whether it is
   * still wanted when its turn comes rather than when it was asked for.
   */
  private inReadOrder<T>(read: () => Promise<T>): Promise<T> {
    return this.reads.run(read);
  }

  /**
   * Runs `step` in read order, its reads waiting out a run as a click's do: without blocking VS
   * Code, with `viewId`'s progress bar while they wait. `step` puts in place what it read
   * itself, so a read queued behind it reads what it leaves. Cancelling `withdraw` takes back
   * reads still waiting.
   */
  private async inReadOrderWaiting<T>(
    viewId: string,
    withdraw: vscode.CancellationToken,
    step: (wait: queries.ClickWait) => Promise<T>,
  ): Promise<T> {
    const waiting = clickWait(viewId, withdraw, this.session());
    try {
      return await this.inReadOrder(() => step(waiting.wait));
    } finally {
      waiting.done();
    }
  }

  /**
   * The Dictionaries pane's names. VS Code redraws the pane by itself, so a run refusing
   * the read says so in the pane rather than in a notice, keeps the names it showed for
   * this session, and reads them again once the run ends. Undefined with no session.
   */
  dictionaryNamesToShow(): string[] | undefined {
    const session = this.session();
    let names: string[] | undefined;
    let message: string | undefined;
    if (session) {
      names = [];
      try {
        names = queries.quietly(() => queries.getDictionaryNames(session));
        this.shownDictionaries = { sessionId: session.id, names };
        this.readSinceRefused('dictionaries');
      } catch (e) {
        if (!queries.isBusyRefusal(e)) throw e;
        if (this.shownDictionaries?.sessionId === session.id) names = this.shownDictionaries.names;
        message = RUN_HOLDS_DICTIONARIES_MESSAGE;
        this.readAgainOnceFree('dictionaries');
      }
    }
    if (this.views) this.views.dict.message = message;
    return names;
  }

  dispose(): void {
    this.retryWhenFree.dispose();
    this.sidePanesFollowMethods.dispose();
    this.compileReload.dispose();
    this.sideSource.dispose();
  }

  // The selected session refused `read` because a run holds it: read it again once it is free.
  private readAgainOnceFree(read: RefusedRead): void {
    const session = this.session();
    if (!session) return;
    let reads = this.refusedReads.get(session.id);
    if (!reads) this.refusedReads.set(session.id, (reads = new Set()));
    reads.add(read);
    this.retryWhenFree.refused(session.id);
  }

  private readSinceRefused(read: RefusedRead): void {
    const session = this.session();
    if (session) this.refusedReads.get(session.id)?.delete(read);
  }

  // Reads again what session `id` refused, quietly: a refusal now waits for the next end of
  // a run. Queued behind a click's reads, so it reads for the selection that click leaves,
  // and skips what the click has read since.
  private readAgain(id: number): void {
    void this.inReadOrder(async () => {
      const reads = this.refusedReads.get(id);
      this.refusedReads.delete(id);
      if (!reads || this.session()?.id !== id) return;
      // A Refresh reads everything below again, and the dictionaries with it.
      // Not awaited: the refresh reads in this same order, so awaiting it here would deadlock.
      if (reads.has('refresh')) {
        this.refreshRetainingSelection({ reveal: false }).catch((e: unknown) =>
          logWarning(`Explorer read after a run failed: ${messageOf(e)}`),
        );
        return;
      }
      queries.quietly(() => {
        // Not awaited: it reads in this same order.
        if (reads.has('defaultDictionary') && this.state.dictName === undefined)
          this.selectDefaultDictInBackground();
        if (reads.has('hierarchy')) {
          this.loadHierarchy();
          this.hierarchyProvider.refresh();
        }
      });
      if (reads.has('dictionaries')) this.dictProvider.refresh();
    }).catch((e: unknown) => logWarning(`Explorer read after a run failed: ${messageOf(e)}`));
  }

  // Rename this instance variable across its defining class and every subclass,
  // over all symbol-list dictionaries, via the server-side refactoring engine.
  // The engine stages a non-committing change set (a recompile per affected
  // method plus the class-definition edit); we show VS Code's native refactor
  // preview so the user can uncheck any change and see per-change diffs, then
  // apply — which recompiles the kept changes in the stone (class definition
  // first) WITHOUT committing. The user commits explicitly, as everywhere else.
  async renameInstVar(item: IvarItem): Promise<void> {
    await this.renameInstVarNamed(item.className, item.ivarName, this.state.dictIndex);
  }

  // ---- Add / remove instance variable (V1) --------------------------------------
  // The engine recompiles the class (a new version), so both flows preview the
  // affected classes, surface the methods that will not recompile, and offer opt-in
  // (committing) instance migration / history deletion.

  // "+" on the instance variable-side node, or right-click on a class row: prompt for
  // a name and add it as an instance variable of that class.
  //
  // The engine check lives HERE, not on the menu clauses, so it is the single answer
  // to "do you have the engine?" for every route in: the side row's "+", the class
  // row's context menu, the class row's "+" quick pick, and the palette. Gating the
  // menus instead made the empty instance-variables row a dead end on a stone without
  // the engine — a row whose only reason to exist is hosting that "+" — while the
  // class row one line above offered the same add and routed it to the install prompt.
  async addInstVarOnClass(className: string): Promise<void> {
    await this.addInstVarNamed(className, this.state.dictIndex);
  }

  /** The add-instance-variable flow for `className` in `dict`. The Jasper Assistant passes the
   *  name and the accessors answer agreed in its chat, which are not asked for again. */
  async addInstVarNamed(
    className: string,
    dict: number | string | undefined,
    fromChat?: { name: string; accessors: boolean },
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    if (!(await this.ensureRbSupport('Adding an instance variable'))) return;
    const entered =
      fromChat?.name ??
      (await vscode.window.showInputBox({
        title: 'Add Instance Variable',
        prompt: `Add an instance variable to ${className}.`,
        placeHolder: 'newVariableName',
        // A FAST-FAIL only — the engine's isValidIvarName: is the authority and declines with a
        // fuller message. Kept so a typo is caught in the box without a round trip, and kept in
        // step with the engine: lowercase-or-underscore first, because a capitalised identifier
        // in a method body reads as a global.
        // Deliberately ASCII-only: the engine's `first isLowercase` also accepts non-ASCII lowercase
        // letters (é, ä, …), so this regex is intentionally the stricter, conservative side — it may
        // decline a rare Unicode-lowercase name the engine would accept, but never accepts one it
        // would reject, so there is no data risk. Widen to a Unicode letter class if that ever bites.
        validateInput: (v) => {
          const t = v.trim();
          if (t.length === 0) return 'Enter a name.';
          return /^[a-z_][A-Za-z0-9_]*$/.test(t)
            ? undefined
            : 'Must start with a lowercase letter or underscore, then letters, digits, or underscores.';
        },
      }));
    if (entered === undefined) return;
    const name = entered.trim();
    if (name.length === 0) return;
    // Ask the accessors question up front so the add feels atomic — escaping it
    // cancels the whole operation (nothing added) rather than leaving the variable
    // added with the question half-answered.
    const wantAccessors = fromChat?.accessors ?? (await this.askAddAccessors(name));
    if (wantAccessors === undefined) return;
    const outcome = await runInstVarRefactor({
      session,
      op: 'add',
      className,
      ivarNames: name,
      dict,
      // Accessors are compiled by the engine IN THE SAME transaction as the reshape, so
      // they commit or abort atomically with the instance-variable add (not a separate
      // fire-and-forget step after a possible commit).
      accessorSpecs: wantAccessors ? accessorSpecsFor(name, 'ivar').accessors : undefined,
    });
    if (outcome) {
      this.claimNextEditorActivation();
      const landed = await this.refreshAfterClassReshape(className);
      // Select the newly-added instance variable: refreshAfterClassReshape re-reveals
      // the CLASS, which would otherwise steal the selection, so re-reveal the new
      // ivar row last. Best-effort — the row (and its instance-side parent) must be in
      // the rebuilt tree, else fall back to the instance-variable side node.
      if (landed) {
        try {
          await this.views?.klass.reveal(new IvarItem(className, name), {
            select: true,
            focus: false,
          });
        } catch {
          try {
            await this.views?.klass.reveal(new VarSideItem(className, false), {
              select: true,
              focus: false,
            });
          } catch {
            /* best-effort — leave the class selected if neither row can be revealed */
          }
        }
      }
      // Accessors (if requested) were compiled inside the apply's transaction, so they are
      // already present and committed/aborted together with the reshape — no separate
      // generateAccessorsFor call here (that was the split-commit hazard).
    }
  }

  // "+" inline on the "instance" variable-side node.
  async addInstVarFromSide(item: VarSideItem): Promise<void> {
    if (item.isMeta) return; // the class-variable side is handled by addClassVar
    await this.addInstVarOnClass(item.className);
  }

  // "+" inline on the "class variables" side node.
  async addClassVarFromSide(item: VarSideItem): Promise<void> {
    if (!item.isMeta) return; // the instance side is handled by addInstVar
    await this.addClassVarOnClass(item.className);
  }

  // "+" inline on a CLASS row: add a variable to it, asking which kind. The two
  // kind-specific commands already exist and are also on this row's context menu;
  // this is the visible one-click route, and the only route on a class that has no
  // variables yet — such a class has no variable-side rows to host their "+", and it
  // cannot be given any, because a tree row can only carry children by declaring a
  // collapsible state and any collapsible state draws an expansion chevron (#499).
  //
  // Both kinds are always offered. Adding an instance variable needs the refactoring
  // engine (it reshapes the class) while adding a class variable does not, but hiding
  // the instance entry on a stone without the engine would leave the user guessing;
  // choosing it goes through the same install-or-decline prompt as the refactorings —
  // asked by `addInstVarOnClass` itself, so this dispatch doesn't repeat the question.
  async addVariableOnClass(className: string): Promise<void> {
    if (!this.session()) return;
    const INSTANCE = 'Instance variable';
    const CLASS = 'Class variable';
    const pick = await vscode.window.showQuickPick(
      [
        {
          label: INSTANCE,
          detail: `Add an instance variable to ${className} — reshapes the class, so it needs the refactoring engine.`,
        },
        {
          label: CLASS,
          detail: `Add a class variable to ${className} — a shared binding, no reshape.`,
        },
      ],
      { title: `Add Variable to ${className}`, placeHolder: 'Which kind of variable?' },
    );
    if (pick === undefined) return;
    if (pick.label === INSTANCE) {
      await this.addInstVarOnClass(className);
      return;
    }
    await this.addClassVarOnClass(className);
  }

  // Add a class variable to a class. Unlike adding an instance variable this does NOT
  // reshape the class (class variables are not part of instance layout), so there is
  // no preview / migration panel — just the name, then the shared binding is added
  // (initialized to nil), no new class version, no instances migrated, and no commit unless
  // the session has auto-commit on.
  async addClassVarOnClass(className: string): Promise<void> {
    const session = this.session();
    if (!session) return;
    const entered = await vscode.window.showInputBox({
      title: 'Add Class Variable',
      prompt: `Add a class variable to ${className}.`,
      placeHolder: 'NewVariableName',
      // Same identifier rule as the class-variable rename (letter/underscore first).
      validateInput: (v) => validateNewClassVarName(v, ''),
    });
    if (entered === undefined) return;
    const name = entered.trim();
    if (name.length === 0) return;

    // A class variable is visible to the whole subtree, so adding one already visible
    // (declared here OR inherited) would be a silent no-op in the image — refuse with
    // a reason instead.
    try {
      if (
        queries.getVisibleClassVarNames(session, className, this.state.dictIndex).includes(name)
      ) {
        void vscode.window.showWarningMessage(
          `'${name}' is already a class variable visible to ${className}.`,
        );
        return;
      }
    } catch {
      /* non-fatal: fall through and let the add surface any real problem */
    }

    // Ask the accessors question up front so the add feels atomic — escaping it
    // cancels the whole operation (nothing added).
    const wantAccessors = await this.askAddAccessors(name);
    if (wantAccessors === undefined) return;

    // Snapshot BEFORE adding anything, and include the accessor slots the add is about to
    // compile into: the user did one thing, so one Undo takes the variable AND its accessors
    // away again (#434). Slots are captured even for accessors that turn out to be skipped —
    // the planner reads their unchanged state and leaves them alone.
    const accessorSpecs = wantAccessors ? accessorSpecsFor(name, 'classvar') : undefined;
    const accessorSlots = (accessorSpecs?.accessors ?? []).map((a) => ({
      dict: this.state.dictIndex,
      className,
      isMeta: accessorSpecs?.isMeta ?? true,
      selector: a.selector,
      environmentId: 0,
    }));
    const recording = beginClassVarAdd(
      session,
      { dict: this.state.dictIndex, className, varName: name },
      accessorSlots,
    );

    let accessorsFailed = false;
    await runWithAutoCommitDeferred(
      session,
      'class variable add',
      async () => {
        let addResult: string;
        try {
          addResult = queries.addClassVariable(session, className, name, this.state.dictIndex);
        } catch (e: unknown) {
          void vscode.window.showErrorMessage(
            `Add class variable failed: ${e instanceof Error ? e.message : String(e)}`,
          );
          return;
        }
        // addClassVariable answers the non-throwing sentinel 'no-class' when the class
        // can't be resolved — treat that as a failure, not success, so we don't refresh,
        // reveal, and add accessors as if the variable had been added when it wasn't.
        if (addResult.trim() !== 'ok') {
          void vscode.window.showWarningMessage(
            `Couldn't resolve ${className} to add the class variable '${name}'.`,
          );
          return;
        }

        // Adding a class variable does NOT reshape the class (no new version); this is
        // just the general "class members changed" pane refresh, reused despite its name.
        const landed = await this.refreshAfterClassReshape(className);
        // Select the newly-added class variable (its row is under the "class" side); fall
        // back to the class-variable side node, then leave the class selected.
        if (landed) {
          try {
            await this.views?.klass.reveal(new ClassVarItem(className, name), {
              select: true,
              focus: false,
            });
          } catch {
            try {
              await this.views?.klass.reveal(new VarSideItem(className, true), {
                select: true,
                focus: false,
              });
            } catch {
              /* best-effort — leave the class selected if neither row can be revealed */
            }
          }
        }
        if (
          wantAccessors &&
          !(await this.generateAccessorsFor(className, name, 'classvar', false))
        ) {
          accessorsFailed = true;
        }

        // Announced last, so the notice carrying Undo is the one left on screen when accessors
        // were generated too.
        notifyUndoable(
          `Added class variable ${name} to ${className}` +
            (accessorsFailed ? `, without its accessors.${heldBackNote(session.id)}` : ''),
          recording?.commit(`Add class variable ${name} to ${className}`),
        );
      },
      () => !accessorsFailed,
    );
  }

  // Generate accessors for an existing variable (the "Add Accessors" row action, and
  // the follow-up when adding a variable). Skips any accessor already implemented, so
  // it never clobbers a hand-written one, and reports what it did.
  //
  // `undoable` is false when this runs as the follow-up to Add Class Variable: that flow
  // records ONE entry covering the variable and its accessors, and a second entry for the
  // accessors alone would make the user press Undo twice for one action (#434).
  //
  // Answers whether the accessors went in, so that flow can commit the pair or neither.
  async generateAccessorsFor(
    className: string,
    varName: string,
    kind: 'ivar' | 'classvar',
    undoable = true,
  ): Promise<boolean> {
    const session = this.session();
    if (!session) return false;
    const { isMeta, accessors } = accessorSpecsFor(varName, kind);
    // Snapshot the accessor slots BEFORE compiling: an accessor that already exists is
    // skipped by the add, and its unchanged state is what tells the undo to leave it alone.
    const slots = accessors.map((a) => ({
      dict: this.state.dictIndex,
      className,
      isMeta,
      selector: a.selector,
      environmentId: 0,
    }));
    const recording = undoable ? beginMethodEdit(session, slots) : undefined;
    let result;
    try {
      result = queries.addAccessors(session, className, isMeta, accessors, this.state.dictIndex);
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Add accessors failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
    if (result.noClass) {
      void vscode.window.showWarningMessage(`Couldn't resolve ${className} to add accessors.`);
      return false;
    }
    // Show the new accessors: navigate the panes to the class they were added to and
    // reveal the new getter on its side (instance for an ivar, class for a classvar).
    // Using revealClass (rather than only refreshing when this class happens to be the
    // shown one) means the accessors are shown even when a DIFFERENT class was
    // displayed — e.g. adding via V4Boat's "+" while viewing V4Car — and revealClass
    // reloads the class's methods, so the accessors are in the list before the getter
    // is revealed. Deferred a tick so any pending tree-selection event (the add flow's
    // own class reveal fires selectClass) settles first, letting this reveal win.
    const { dictName, dictIndex } = this.state;
    if (dictName !== undefined && dictIndex !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const getter = accessors[0]?.selector;
      await this.revealClass(dictName, dictIndex, className, {
        revealMethod: getter ? { selector: getter, isMeta } : undefined,
      });
    }
    const where = isMeta ? 'class-side ' : '';
    if (result.created === 0) {
      void vscode.window.showInformationMessage(`${varName}: ${where}accessors already existed.`);
      return true;
    }
    const skipNote = result.skipped > 0 ? ` (${result.skipped} already existed)` : '';
    const message =
      `Added ${result.created} ${where}accessor${result.created === 1 ? '' : 's'} ` +
      `for ${varName}${skipNote}.`;
    // Re-read what the add actually left rather than assume it compiled all of them: it
    // skips any selector the class already implements, and only the stone knows which.
    const after = recording ? readMethodSlotState(session, slots) : undefined;
    notifyUndoable(
      message,
      after && recording
        ? recording.commit(`Add ${where}accessors for ${varName} in ${className}`, after)
        : undefined,
    );
    return true;
  }

  // Ask, up front, whether to also generate accessors. Answers true/false, or
  // undefined if the user escaped — the caller treats escape as "cancel the whole
  // operation" so adding a variable feels atomic (all questions asked before any
  // change, nothing added if the user backs out).
  private async askAddAccessors(varName: string): Promise<boolean | undefined> {
    const YES = 'Add accessors';
    const choice = await vscode.window.showQuickPick([YES, 'No accessors'], {
      placeHolder: `Also generate accessors for ${varName}?`,
    });
    return choice === undefined ? undefined : choice === YES;
  }

  // Remove instance variables: the 🗑 on a row passes that row alone, the context menu the
  // selection. Guarded like every other delete — variables no method reads or writes go
  // straight through (no preview to show, since nothing can break) and are announced
  // afterwards, while ones that ARE accessed raise a confirmation naming the accessors and then
  // open the will-not-recompile preview. A selection spanning classes is one removal per class,
  // since each class is its own reshape.
  async removeInstVar(item: IvarItem): Promise<void> {
    await this.removeInstVars([item]);
  }

  async removeInstVars(items: readonly IvarItem[]): Promise<void> {
    const dict = this.state.dictIndex;
    const byClass = new Map<string, string[]>();
    for (const { className, ivarName } of items) {
      const names = byClass.get(className) ?? [];
      if (!names.includes(ivarName)) names.push(ivarName);
      byClass.set(className, names);
    }
    for (const [className, names] of byClass) {
      await this.removeInstVarsNamed(className, names, dict);
    }
  }

  /** The remove-instance-variable flow, addressed by name. Asked for by the Jasper Assistant, it
   *  always opens the preview: an unused variable would otherwise go without one, and the
   *  assistant only ever opens a refactoring for the user to apply. */
  async removeInstVarNamed(
    className: string,
    ivarName: string,
    dict: number | string | undefined,
    forAssistant = false,
  ): Promise<void> {
    await this.removeInstVarsNamed(className, [ivarName], dict, forAssistant);
  }

  private async removeInstVarsNamed(
    className: string,
    ivarNames: readonly string[],
    dict: number | string | undefined,
    forAssistant = false,
  ): Promise<void> {
    const key = [...ivarNames].sort().join(' ');
    await this.removalsUnderway.run(`instance variable|${dict}|${className}|${key}`, () =>
      this.removeInstVarsNow(className, ivarNames, dict, forAssistant),
    );
  }

  private async removeInstVarsNow(
    className: string,
    ivarNames: readonly string[],
    dict: number | string | undefined,
    forAssistant: boolean,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    const shownBefore = this.shows(className, dict);
    const several = ivarNames.length > 1;
    const names = ivarNames.join(', ');

    const scan = await this.scanReferences(
      `Finding methods that use ${names}…`,
      async (env, token) => {
        const found: queries.MethodSearchResult[] = [];
        for (const name of ivarNames) {
          found.push(
            ...(await queries.methodsAccessingInstVarAsync(
              session,
              className,
              name,
              dict,
              env,
              token,
            )),
          );
        }
        // Deduplicated before the cap check sees it: a method using two of the names is one row.
        return dedupeMethodResults(found);
      },
    );
    if (!scan) return;
    const target: SafeDeleteTarget = {
      kind: several ? `${ivarNames.length} instance variables` : 'instance variable',
      label: `${names} from ${className}`,
      references: scan.references,
      scanFailed: scan.scanFailed,
      truncated: scan.truncated,
    };

    const decision = await decideSafeDelete(session.id, target);
    if (decision === 'cancelled') return;

    const outcome = await runInstVarRefactor({
      session,
      op: 'remove',
      className,
      ivarNames,
      dict,
      autoApply: decision === 'silent' && !forAssistant,
    });
    if (!outcome) return;
    this.claimNextEditorActivation();
    await this.refreshAfterRemovalFrom(className, dict, shownBefore);
    // Only when the panel really was skipped: the engine can send an autoApply request to
    // the panel after all, and that removal was not unasked.
    if (outcome.autoApplied) announceSilentDelete(target);
  }

  // 🗑 inline on a class-variable row: remove it. The mirror of addClassVarOnClass and
  // just as lightweight — a class variable is not part of instance layout, so removing one
  // reshapes nothing, needs no preview panel and no refactoring engine. Guarded the same
  // way as every other delete: a variable no method references goes without a question and
  // is announced, one that is referenced asks first. Committed only if the session auto-commits.
  async removeClassVar(item: ClassVarItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const dictIndex = this.state.dictIndex;
    await this.removeOnceInTurn(
      `class variable|${dictIndex}|${item.className}|${item.classVarName}`,
      session,
      { kind: 'class variable', label: `${item.classVarName} from ${item.className}` },
      () => this.removeClassVarFrom(session, item, dictIndex),
    );
  }

  private async removeClassVarFrom(
    session: ActiveSession,
    item: ClassVarItem,
    dictIndex: number | undefined,
  ): Promise<void> {
    const { className, classVarName } = item;
    const shownBefore = this.shows(className, dictIndex);

    // Kernel/system classes can't be modified here, so a removal could only fail.
    if (!queries.canClassBeWritten(session, className, dictIndex)) {
      void vscode.window.showWarningMessage(`${className} cannot be modified in this repository.`);
      return;
    }

    // Belt and braces, not a case the tree produces: class-variable rows are built from
    // classRow, which lists only what the class DECLARES, so no row can name a
    // variable an ancestor owns. The real guard is server-side in deleteClassVariable, which
    // also covers the query and MCP paths; this is here so that if a caller ever does hand
    // over an inherited name, it is refused with a sentence rather than silently acting on
    // the wrong class. Reads the remembered row, the same list the row was built from, while the
    // Explorer still shows the session and dictionary the removal was clicked in.
    const row =
      this.session() === session && this.state.dictIndex === dictIndex
        ? await this.classRow(className)
        : await queries.classRowContents(session, className, dictIndex);
    if (!row.classVarNames.includes(classVarName)) {
      void vscode.window.showWarningMessage(
        `'${classVarName}' is not declared in ${className} — remove it from the class that declares it.`,
      );
      return;
    }

    const scan = await this.scanReferences(
      `Finding methods that use ${classVarName}…`,
      (env, token) =>
        queries.methodsAccessingClassVarAsync(
          session,
          className,
          classVarName,
          dictIndex,
          env,
          token,
        ),
    );
    if (!scan) return;
    const target: SafeDeleteTarget = {
      kind: 'class variable',
      label: `${classVarName} from ${className}`,
      references: scan.references,
      scanFailed: scan.scanFailed,
      truncated: scan.truncated,
      note: 'Methods that reference it keep their binding and will read a variable nothing declares.',
    };

    const decision = await decideSafeDelete(session.id, target);
    if (decision === 'cancelled') return;

    let result: string;
    try {
      const written = await whenSessionFreeOrRefused(session, () =>
        queries.deleteClassVariable(session, className, classVarName, dictIndex),
      );
      if (!written.started) {
        announceNotRemoved(target);
        return;
      }
      result = written.value;
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Remove class variable failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    if (result.trim() !== 'ok') {
      void vscode.window.showErrorMessage(
        `Couldn't remove the class variable '${classVarName}' from ${className} (${result.trim()}).`,
      );
      return;
    }

    // Removing a class variable does NOT reshape the class (no new version); this is just
    // the general "class members changed" pane refresh, reused despite its name.
    if (!(await this.refreshAfterRemovalFrom(className, dictIndex, shownBefore))) {
      if (decision === 'silent') announceSilentDelete(target);
      return;
    }
    // The variable's row is gone, so land the selection on the class-variable side
    // node — the parent row, which stays put while the class still has variables of
    // either kind — falling back to the class itself when that was the last one.
    try {
      await this.views?.klass.reveal(new VarSideItem(className, true), {
        select: true,
        focus: false,
      });
    } catch {
      try {
        await this.views?.klass.reveal(new ClassItem(className), { select: true, focus: false });
      } catch {
        /* best-effort — leave the class selected if neither row can be revealed */
      }
    }
    if (decision === 'silent') announceSilentDelete(target);
  }

  // Move an instance variable up the hierarchy (▲) or down into subclasses (▼), from the ivar
  // row. Each arrow opens a picker of destination classes IN THE HIERARCHY — ancestors for ▲
  // (pick one), descendants for ▼ (pick one or more) — so the two arrows cover push-up (V2),
  // push-down to a chosen subset (V3), and move to any hierarchy class (V4). The engine
  // recompiles the affected class definitions (new versions), previews, and applies WITHOUT
  // committing. After a successful apply the class shape changed, so re-cascade the class panes.
  async moveInstVar(item: IvarItem, direction: 'up' | 'down'): Promise<void> {
    const session = this.session();
    if (!session) return;

    const targets = await this.pickInstVarMoveTargets(session, item, direction);
    if (!targets || targets.length === 0) return;
    await this.moveInstVarTo(
      item.className,
      item.ivarName,
      direction,
      targets,
      this.state.dictIndex,
    );
  }

  /** The move-instance-variable flow once its destinations are known: from the Explorer's
   *  picker above, or named by the Jasper Assistant. */
  async moveInstVarTo(
    className: string,
    ivarName: string,
    direction: 'up' | 'down',
    targets: MoveTarget[],
    dictIndex: number | undefined,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    const applied = await moveInstVarFlow(
      session,
      direction,
      className,
      ivarName,
      targets,
      dictIndex,
    );
    if (!applied) return;
    this.claimNextEditorActivation();
    const landed = await this.refreshAfterClassReshape(className);
    // Select the moved variable on its first destination. Best-effort: reveal rejects if the
    // row isn't in the rebuilt tree, which we ignore.
    const target = targets[0]?.className;
    if (landed && target) {
      const { ivarsCanMoveDown } = await this.classRow(target);
      this.views?.klass
        .reveal(new IvarItem(target, ivarName, ivarsCanMoveDown), {
          select: true,
          focus: true,
        })
        .then(undefined, () => {});
    }
  }

  // Ask the user which hierarchy class(es) to move an ivar to. ▲ lists ancestors (immediate
  // superclass first) as a single-select; ▼ lists every descendant (top-down) as a multi-select.
  // Answers the chosen destinations, each with the dictionary that binds it, or undefined when there
  // is nowhere to move or the user cancels. Two classes in one lineage can share a name, so each row
  // names its dictionary and the answer carries it.
  private async pickInstVarMoveTargets(
    session: ActiveSession,
    item: IvarItem,
    direction: 'up' | 'down',
  ): Promise<MoveTarget[] | undefined> {
    if (direction === 'up') {
      // superclass entries are root-first; reverse so the immediate superclass leads the list.
      // Dict-scoped like the down path so a shadowed class name offers the right lineage.
      const ancestors = queries
        .getClassHierarchy(session, item.className, this.state.dictIndex)
        .filter((e) => e.kind === 'superclass')
        .reverse();
      if (ancestors.length === 0) {
        void vscode.window.showInformationMessage(
          `${item.className} has no superclass to move '${item.ivarName}' up to.`,
        );
        return undefined;
      }
      const labels = dictionaryLabels(ancestors);
      const chosen = await vscode.window.showQuickPick(
        ancestors.map((a, i) => ({
          label: a.className,
          description: [i === 0 ? 'immediate superclass' : 'ancestor', labels[i]]
            .filter(Boolean)
            .join(' · '),
          target: { className: a.className, dictIndex: a.dictIndex, dictName: a.dictName },
        })),
        {
          title: `Move '${item.ivarName}' up — choose the destination superclass`,
          placeHolder: 'Pick one ancestor class',
        },
      );
      return chosen ? [chosen.target] : undefined;
    }

    const descendants = queries.getClassDescendantNames(
      session,
      item.className,
      this.state.dictIndex,
    );
    if (descendants.length === 0) {
      void vscode.window.showInformationMessage(
        `${item.className} has no subclasses to move '${item.ivarName}' down to.`,
      );
      return undefined;
    }
    const labels = dictionaryLabels(descendants);
    const chosen = await vscode.window.showQuickPick(
      descendants.map((d, i) => ({
        label: d.className,
        description: [d.parentName ? `subclass of ${d.parentName}` : '', labels[i]]
          .filter(Boolean)
          .join(' · '),
        target: { className: d.className, dictIndex: d.dictIndex, dictName: d.dictName },
      })),
      {
        title: `Move '${item.ivarName}' down — choose destination subclass(es)`,
        placeHolder: 'Pick one or more subclasses',
        canPickMany: true,
      },
    );
    return chosen && chosen.length > 0 ? chosen.map((c) => c.target) : undefined;
  }

  // The rename-instance-variable flow, addressed by NAME rather than a tree row so
  // every entry point shares it: the Explorer's ivar-row pencil (above), the
  // source editor's Refactor… code action (renameInstVarAtCursorCommand), and the
  // Jasper Assistant (refactorForAssistant), which passes the new name agreed in its chat.
  // Answers true when the rename was APPLIED (so an editor-triggered caller knows to
  // reload the method source), false on any cancel/decline path.
  async renameInstVarNamed(
    className: string,
    ivarName: string,
    dict: number | string | undefined,
    newNameFromChat?: string,
  ): Promise<boolean> {
    const session = this.session();
    if (!session) return false;

    // The engine ships as an optional, separately-installed payload; gate through
    // the shared helper so the install-then-re-check logic lives in one place.
    if (!(await this.ensureRbSupport('Renaming an instance variable'))) return false;

    const oldName = ivarName;
    // A name the user agreed in the Assistant's chat is not asked for again; the tool has
    // already checked it.
    const entered =
      newNameFromChat ??
      (await vscode.window.showInputBox({
        title: 'Rename Instance Variable',
        prompt: `Rename '${oldName}' in ${className} (and its subclasses).`,
        value: oldName,
        valueSelection: [0, oldName.length],
        validateInput: (v) => validateNewIvarName(v, oldName),
      }));
    if (entered === undefined) return false;
    const newName = entered.trim();
    if (newName === oldName) return false;

    // The preview is addressed by token so the APPLY runs server-side: renaming an
    // instance variable reshapes the class, and a reshape starts a new class version
    // with an EMPTY method dictionary. Only the engine can copy the whole method
    // dictionary forward, so a client that replayed the staged changes itself would
    // destroy every method the change set doesn't mention.
    const token = `rivPreview_${crypto.randomBytes(8).toString('hex')}`;
    const safeClear = (): void => {
      try {
        queries.clearRenameInstVarPreview(session, token);
      } catch {
        /* best-effort — the token expires with the session anyway */
      }
    };

    let json: string;
    try {
      json = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Previewing rename of '${oldName}'…`,
          cancellable: false,
        },
        () =>
          Promise.resolve(
            queries.startRenameInstVarPreview(session, className, oldName, newName, token, dict),
          ),
      );
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Rename preview failed: ${msg}`);
      return false;
    }

    let preview: RenamePreview;
    try {
      preview = parseRenamePreview(json);
    } catch {
      const detail = json.length > 200 ? `${json.slice(0, 200)}…` : json;
      void vscode.window.showErrorMessage(`Rename preview failed: ${detail}`);
      safeClear();
      return false;
    }

    if (preview.changes.length === 0) {
      void vscode.window.showInformationMessage(
        `No references to '${oldName}' were found in ${className} or its ` +
          'subclasses; nothing to rename.',
      );
      safeClear();
      return false;
    }

    // Preview in the custom panel (all changes pre-checked, before/after diffs);
    // the user unchecks any they don't want and hits Apply.
    const ordered = orderChangesClassDefFirst(preview.changes);
    const selectedIds = await showRenameInstVarPanel(oldName, newName, ordered);
    if (!selectedIds || selectedIds.length === 0) {
      safeClear();
      return false;
    }

    // Unchecking a method means it is NOT carried onto the new class version, i.e.
    // it is deleted. That is a reasonable thing to ask for, but not a good thing to
    // discover afterwards, so confirm it explicitly.
    const dropping = deselectedLabels(ordered, selectedIds);
    if (dropping.length > 0 && !(await confirmDroppedMethods(dropping))) {
      safeClear();
      return false;
    }

    const applied = await this.applyRenameInstVar(
      session,
      token,
      deselectedIdsFrom(ordered, selectedIds),
      className,
      oldName,
      newName,
      dict,
    );
    safeClear();
    return applied;
  }

  /**
   * Record a rename that has just landed, so it can be reversed by renaming back (#434).
   *
   * Best-effort on purpose: the rename has ALREADY happened by the time we get here, so a
   * failure to write the bookkeeping must never be reported as a failed rename. The user
   * simply gets no Undo offer, which is the same place they were before this existed.
   *
   * `from` is the name in force now and `to` the one to go back to; `className` is the class
   * the reversal looks itself up on afterwards (for a class rename that is the NEW name).
   *
   * Answers whether the stone recorded it. A caller must not arm the Undo button on a `false`:
   * `armRefactoringUndo` pushes whatever the stone's CURRENT entry is, and `pushUndoEntry` drops
   * every other refactoring entry first -- so arming after a failed record lifts the PREVIOUS
   * refactoring's entry above the user's newer method edits, and Undo then reverses that one.
   *
   * `classDict` is the class's OWN dictionary, which each flow already knows. It is not the
   * tree selection: a rename started from a Hierarchy ancestor, and a rename of an INHERITED
   * instance variable at the cursor, both act on a class in a different dictionary from the one
   * selected. Recorded wrongly, the reversal looks in the wrong place and either declines or
   * reverses a same-named class, and the label names a dictionary the class does not live in --
   * which is the one thing the labels were added to prevent (#396).
   */
  private recordReverseRename(
    session: ActiveSession,
    kind: ReverseRenameKind,
    className: string,
    from: string,
    to: string,
    label: string,
    engine: string,
    classDict: number | string | undefined,
    scope?: { kind: string; dictName?: string },
  ): boolean {
    try {
      const answer = queries.recordReverseRename(
        session,
        kind,
        className,
        from,
        to,
        label,
        engine,
        scope,
        classDict,
      );
      // Logged on the way THROUGH, not only on failure: "no Undo was offered" is a silent
      // outcome, and the answer here ('ok' / 'unsupported') is the first place it can be
      // told apart from a status probe that came back empty.
      logInfo(`[undoRefactoring] recorded ${kind} reversal for ${className}: ${answer.trim()}`);
      return answer.trim() === 'ok';
    } catch (e: unknown) {
      logInfo(
        `[undoRefactoring] could not record the reverse rename: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return false;
    }
  }

  // Report a rename that left methods behind: the FULL list to the persistent "GemStone
  // GCI" channel, and a notification that names the first and offers a button onto the
  // rest. Both are built from the same `action` + result, so they cannot disagree about
  // what happened. A notification collapses newlines and truncates, so it can never be
  // the durable artifact however it is worded -- hence the channel, and hence the button
  // rather than an instruction to go find it ('Show Details', the idiom logJasperError
  // uses in extension.ts). `action` must name WHAT was renamed: the channel is durable
  // and shared, so two renames in a session otherwise leave two indistinguishable blocks.
  private reportRenameFailures(
    action: string,
    result: RenameApplyResult,
    // Whether an Undo was armed for this rename. It decides BOTH the button and the sentence
    // that names it, together, in renameFailureNotification -- a toast that names a recourse
    // and does not offer it sends the user to the Undo pane, where they reverse whatever they
    // did before the rename (#396). Omitted where nothing was armed.
    undoable = false,
  ): void {
    if (result.failed.length === 0) return; // nothing to report; the toast names failed[0]
    const block = formatRenameFailureLog(action, result.failed);
    if (block) logWarning(block);
    const { message, actions } = renameFailureNotification(action, result, undoable);
    void vscode.window.showErrorMessage(message, ...actions).then((choice) => {
      if (choice === SHOW_RENAME_DETAILS) getGciLog().show(true);
      if (choice === UNDO_RENAME) void vscode.commands.executeCommand('gemstone.undoLast');
    });
  }

  // Apply the rename SERVER-SIDE, without committing. The engine re-versions the
  // defining class and every subclass and copies all their methods onto the new
  // versions — accessing methods from their rewritten source, everything else
  // verbatim — so nothing the change set never mentioned is lost. `deselectedIds`
  // are the methods the user chose to drop; the class-definition edit is structural
  // and can never be among them. Answers true when the rename was applied.
  private async applyRenameInstVar(
    session: ActiveSession,
    token: string,
    deselectedIds: string[],
    className: string,
    oldName: string,
    newName: string,
    // The DEFINING class's dictionary, which for an inherited variable renamed at the cursor is
    // not the selected one.
    classDict: number | string | undefined,
  ): Promise<boolean> {
    let result: RenameApplyResult;
    try {
      result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Applying rename '${oldName}' → '${newName}'…`,
          cancellable: false,
        },
        () =>
          Promise.resolve(
            parseRenameApplyResult(queries.applyRenameInstVar(session, token, deselectedIds)),
          ),
      );
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Rename failed: ${msg}`);
      return false;
    }

    // The defining class and every subclass were reshaped onto new versions, so the
    // cached method environment is stale. Do a full reshape refresh keyed on the
    // DEFINING class: it re-fetches the environment and re-selects that class (not a
    // subclass) via revealClass, so the method pane shows the carried-forward methods
    // of the right class rather than re-rendering stale data. It reads the rows' details too.
    this.claimNextEditorActivation();
    // Land on the renamed variable's row on the defining class. Best-effort: reveal
    // rejects if the row isn't in the rebuilt tree, which we ignore.
    if (await this.refreshAfterClassReshape(className, classDict)) {
      const { ivarsCanMoveDown } = await this.classRow(className);
      this.views?.klass
        .reveal(new IvarItem(className, newName, ivarsCanMoveDown), {
          select: true,
          focus: true,
        })
        .then(undefined, () => {});
    }

    if (result.error !== undefined) {
      void vscode.window.showErrorMessage(`Rename failed: ${result.error}`);
      return false;
    }
    const recorded = this.recordReverseRename(
      session,
      'instVarRename',
      className,
      newName,
      oldName,
      `Rename instance variable ${oldName} to ${newName} in ${qualifiedClassName(className, dictionaryNameFor(session, classDict))}`,
      'GsRenameInstanceVariableRefactoring',
      classDict,
    );
    if (result.failed.length > 0) {
      // Arm the Undo button too -- but only when the stone actually took the record. Arming
      // regardless pushes whatever entry the stone holds, which after a failed record is the
      // PREVIOUS refactoring's, lifted above the user's newer edits.
      if (recorded) armRefactoringUndo(session);
      this.reportRenameFailures(
        `Rename instance variable '${oldName}' → '${newName}' in ${className}`,
        result,
        recorded,
      );
      return true;
    }
    notifyRefactoringApplied(
      session,
      () =>
        `Renamed '${oldName}' → '${newName}' (${result.applied} class` +
        `${result.applied === 1 ? '' : 'es'} re-versioned). ` +
        commitStateNote(session.id, 'Compiled but NOT committed — commit when ready.'),
      'toast',
    );
    return true;
  }

  // Rename this method / selector across its implementors and senders, within a
  // chosen scope, via the server-side refactoring engine (R2). The user edits the
  // selector as reorderable keyword-part rows, we preview the non-committing
  // change set (a methodRename per implementor, a methodRecompile per sender), the
  // user unchecks any change, and Apply recompiles the kept changes — deleting the
  // old-selector implementors — WITHOUT committing.
  async renameMethod(item: MethodItem): Promise<void> {
    const className = this.state.className;
    if (!className) return;
    await this.renameMethodNamed(
      className,
      item.info.selector,
      item.isMeta,
      this.state.dictIndex,
      this.state.dictName,
    );
  }

  // The rename-method flow, addressed by NAME rather than a tree row so every
  // entry point shares it: the Explorer's method-row pencil (above), the source
  // editor's Refactor… code action (renameMethodAtCursorCommand), and the Jasper
  // Assistant (refactorForAssistant), which passes the selector and scope it
  // suggests. Answers true when the rename was APPLIED, false on any cancel/decline path.
  async renameMethodNamed(
    className: string,
    selector: string,
    isMeta: boolean,
    dictIndex: number | undefined,
    dictName: string | undefined,
    suggested?: SuggestedRename,
  ): Promise<boolean> {
    const session = this.session();
    if (!session) return false;

    // Gate through the shared helper (see renameInstVarNamed) — one place for the
    // install-then-re-check logic instead of a verbatim copy per call site.
    if (!(await this.ensureRbSupport('Renaming a method'))) return false;

    const oldSelector = selector;

    // Best-effort argument names for the editor rows (display only).
    let argNames: string[];
    try {
      const src = queries.getMethodSource(session, className, isMeta, oldSelector, 0, dictIndex);
      argNames = parseArgNames(src, oldSelector);
    } catch {
      argNames = parseArgNames('', oldSelector);
    }

    const edit = await showRenameMethodEditor({
      className,
      oldSelector,
      isMeta,
      argNames,
      dictName,
      suggested,
    });
    if (!edit) return false;

    const err = validateNewParts(edit.parts, oldSelector);
    if (err) {
      void vscode.window.showErrorMessage(`Rename: ${err}`);
      return false;
    }
    const newSelector = buildSelector(edit.parts);
    const permutation = permutationFromOriginalIndices(edit.originalIndices);
    const noReorder = permutation.every((v, i) => v === i + 1);
    if (newSelector === oldSelector && noReorder) return false; // nothing to do

    // A client-generated token keys this preview's server-side state (the built
    // change set stored in SessionTemps) for paging and the eventual apply.
    const token = `rmp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const safeClear = (): void => {
      try {
        queries.clearRenameMethodPreview(session, token);
      } catch {
        /* best-effort cleanup */
      }
    };

    let start;
    try {
      // Non-blocking: shows a progress notification and keeps the UI responsive
      // while the engine builds the (possibly large) change set.
      const json = await queries.startRenameMethodPreview(
        session,
        className,
        oldSelector,
        edit.parts,
        permutation,
        edit.scope,
        token,
        PREVIEW_PAGE_BYTES,
        dictIndex,
      );
      start = parseStartPreview(json);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Rename preview failed: ${msg}`);
      safeClear();
      return false;
    }

    if (start.total === 0) {
      safeClear();
      void vscode.window.showInformationMessage(
        `No implementors or senders of '${oldSelector}' were found in the chosen scope; ` +
          'nothing to rename.',
      );
      return false;
    }

    // The preview is paginated (each page bounded to fit the GCI buffer) and the
    // apply runs server-side (skipping only the deselected ids), so an arbitrarily
    // large rename previews and applies without loading every page client-side.
    const result = await showRenameMethodPanel(oldSelector, newSelector, start, {
      loadPage: async (offset) =>
        parsePage(
          await queries.pageRenameMethodPreview(session, token, offset, PREVIEW_PAGE_BYTES),
        ),
      apply: async (deselected) =>
        parseApplyResult(
          await queries.applyRenameMethod(
            session,
            token,
            deselected,
            `Rename #${oldSelector} to #${newSelector}`,
          ),
        ),
      cleanup: safeClear,
    });
    if (!result) return false; // cancelled/closed

    // A whole-apply error (an expired preview token) answers `applied:0` with an empty
    // `failed`, so it parses cleanly. Reported before the reload below: no selector
    // changed, so there is nothing stale to refresh and nothing to abort.
    if (result.error) {
      void vscode.window.showErrorMessage(`Rename failed: ${result.error}`);
      return false;
    }

    // Selectors changed, so the current class's cached method environment is
    // stale — reload it and reopen any editor that was on the renamed selector.
    this.reloadCurrentClassMethods();
    await this.refreshRenamedSelectorEditors(oldSelector, newSelector);

    if (result.failed.length > 0) {
      this.reportRenameFailures(`Rename method '${oldSelector}' → '${newSelector}'`, result);
      return true;
    }
    notifyRefactoringApplied(
      session,
      () =>
        `Renamed '${oldSelector}' → '${newSelector}' (${result.applied} change` +
        `${result.applied === 1 ? '' : 's'}). ` +
        commitStateNote(session.id, 'Compiled but NOT committed — commit when ready.'),
      'toast',
    );
    return true;
  }

  // Change a method's signature — add, remove, or reorder parameters — across its
  // implementors and senders, within a chosen scope, via the server-side engine
  // (M5). Driven from the Explorer's method-row context menu; shares the flow with
  // the source-pane Refactor… entry (both call beginChangeSignature).
  async changeSignature(item: MethodItem): Promise<void> {
    const className = this.state.className;
    const session = this.session();
    if (!className || !session) return;
    await beginChangeSignature(
      {
        className,
        selector: item.info.selector,
        isMeta: item.isMeta,
        dictIndex: this.state.dictIndex,
        dictName: this.state.dictName,
      },
      { session, onApplied: (o, n) => this.refreshAfterSignatureChange(o, n) },
    );
  }

  // Push up to the superclass or down into the subclasses. The engine declines, with a
  // reason, a method it can't push (no superclass, no subclasses, a failed precondition).
  async pushMethod(item: MethodItem, direction: PushDirection): Promise<void> {
    await this.pushMethods([item], direction);
  }

  /** One push per side, so the selected methods share one preview and one Undo. A side that
   *  pushes nothing (its preview cancelled, or the push refused) ends it there. */
  async pushMethods(items: MethodItem[], direction: PushDirection): Promise<void> {
    // Read once: the user can browse elsewhere while the first side's preview is open.
    const { className, dictName, dictIndex } = this.state;
    if (!className) return;
    for (const isMeta of [false, true]) {
      const selectors = [
        ...new Set(items.filter((i) => i.isMeta === isMeta).map((i) => i.info.selector)),
      ];
      if (selectors.length === 0) continue;
      const pushed = await this.pushMethodsNamed(
        className,
        selectors,
        isMeta,
        direction,
        dictName,
        dictIndex,
      );
      if (!pushed) return;
    }
  }

  /** Runs the selected rows that are tests, in one run, so the results land in the Testing view. */
  async runTestMethods(items: MethodItem[]): Promise<void> {
    const { dictName, className } = this.state;
    if (dictName === undefined || className === undefined) return;
    const selectors = [
      ...new Set(
        items
          .filter((i) => this.isTestSelector(i.isMeta, i.info.selector))
          .map((i) => i.info.selector),
      ),
    ];
    if (selectors.length === 0) {
      void vscode.window.showInformationMessage('None of the selected methods is a test.');
      return;
    }
    await vscode.commands.executeCommand(
      'gemstone.runSunitMethods',
      dictName,
      className,
      selectors,
    );
  }

  /** VS Code shows a menu entry from the right-clicked row alone, so Run Test(s) learns from
   *  this key that a selection right-clicked on a non-test still holds a test. */
  syncMethodSelectionContext(selection: readonly unknown[]): void {
    const hasTest = selection.some(
      (n) => n instanceof MethodItem && this.isTestSelector(n.isMeta, n.info.selector),
    );
    void vscode.commands.executeCommand(
      'setContext',
      'gemstone.explorer.methodSelectionHasTest',
      hasTest,
    );
  }

  /** The push flow addressed by name, for the Explorer's method rows and the Jasper Assistant.
   *  After a push it shows where the methods landed (the superclass for push-up, the first
   *  recipient subclass for push-down), or, with nowhere to show, reloads the source list.
   *  False when nothing was pushed. */
  async pushMethodsNamed(
    className: string,
    selectors: string[],
    isMeta: boolean,
    direction: PushDirection,
    dictName: string | undefined,
    dictIndex: number | undefined,
  ): Promise<boolean> {
    const session = this.session();
    if (!session) return false;
    const outcome = await pushMethod({
      session,
      direction,
      sourceClass: className,
      selectors,
      isMeta,
      dict: dictIndex ?? dictName,
    });
    if (!outcome) return false;
    // The source method(s) moved away; an editor still open on the source is now stale and
    // would yank the navigator back to the source via syncToEditor, clobbering the reveal.
    // Close those (only where the source truly lost the method) BEFORE revealing.
    if (dictName !== undefined) {
      await this.closeStaleSourceMethodEditors(session, dictName, className, outcome.moved, isMeta);
    }
    if (outcome.revealClass && dictName !== undefined && dictIndex !== undefined) {
      await this.revealClass(dictName, dictIndex, outcome.revealClass, {
        revealMethod: { selector: outcome.moved[0] ?? selectors[0], isMeta },
      });
      return true;
    }
    // Nowhere to reveal: the source lost the method — reload its method list so the removed
    // row disappears.
    this.reloadCurrentClassMethods();
    return true;
  }

  // Bring the tree and any open editors up to date after a signature change: the
  // method environment is stale (selectors changed) and an editor open on a renamed
  // implementor must reopen under its new selector. Public so BOTH entry points (the
  // Explorer method row and the source-pane Refactor… command) share it.
  async refreshAfterSignatureChange(oldSelector: string, newSelector: string): Promise<void> {
    this.reloadCurrentClassMethods();
    await this.refreshRenamedSelectorEditors(oldSelector, newSelector);
  }

  // Ensure the refactoring engine is loaded, offering to install it if not.
  // Returns true when it is (now) available — re-checks rbSupportAvailable AFTER the
  // install command so a failed/declined install cleanly returns false. The single
  // gate for every rename refactoring (ivar, method, class, class-var), class history,
  // and adding an instance variable — which, unlike the others, is NOT also gated by
  // its `when` clauses, because the row hosting its "+" exists only to host it.
  private async ensureRbSupport(action: string): Promise<boolean> {
    const session = this.session();
    if (!session) return false;
    if (session.rbSupportAvailable) return true;
    const LOAD = 'Install GemStone Support…';
    const choice = await vscode.window.showInformationMessage(
      `${action} needs the GemStone refactoring engine, which isn't loaded in this stone yet.`,
      LOAD,
    );
    if (choice !== LOAD) return false;
    await vscode.commands.executeCommand('gemstone.installServerSupport');
    return this.session()?.rbSupportAvailable === true;
  }

  /**
   * Validate a proposed rename target: the name's format, and that it is not already bound IN
   * THE DICTIONARY the renamed class will be filed into.
   *
   * Scoped to that one dictionary, not the whole symbol list. Two bindings of a name in the same
   * dictionary is the case the image cannot represent and the apply would fail on. A binding in
   * a DIFFERENT dictionary is a shadow — legal in GemStone, handled throughout this engine, and
   * quite possibly what the user means — so refusing on it blocked a rename that would have
   * worked, with no way around it (#396). The shadow is warned about instead, once, before the
   * preview opens.
   *
   * Runs as the rename input's live validator, so a real collision surfaces inline while the
   * user is still typing rather than as a costlier server-side failure later.
   */
  private validateRenameTarget(
    newName: string,
    oldName: string,
    dict: number | string | undefined,
  ): string | undefined {
    const fmt = validateNewClassName(newName, oldName);
    if (fmt) return fmt;
    const session = this.session();
    if (session && queries.globalNameInUseInDictionary(session, newName, dict)) {
      return `The name ${newName} is already used in this dictionary. Choose another.`;
    }
    return undefined;
  }

  /**
   * Ask before a rename creates a shadow, and answer whether to go on.
   *
   * Renaming onto a name another dictionary already binds is allowed, but it is worth saying out
   * loud: from then on an unqualified reference to that name resolves to whichever dictionary
   * comes first on the symbol list.
   *
   * Whether that is this one is not a matter of doubt, and saying "may not be" understated it.
   * The symbol list has an order, so the warning names which class wins. When a binding sits
   * EARLIER than the destination, every unqualified reference -- the renamed class's own
   * methods, and every referencer this rename rewrites -- lands on that other class, and the
   * user should hear it in those words (#396).
   */
  private async confirmShadowingRename(
    session: ActiveSession,
    newName: string,
    oldName: string,
    dictName: string | undefined,
    dict: number | string | undefined,
  ): Promise<boolean> {
    let holders: queries.ShadowingHolder[];
    let order: string[];
    try {
      // The stone excludes the renamed class's own dictionary by IDENTITY. Dropping it here by
      // NAME dropped every dictionary called that, so a second one of the same name — holding a
      // real, clashing class — vanished with it and the rename went ahead unwarned (#396).
      holders = queries.dictionariesShadowedByRename(session, newName, oldName, dict);
      order = queries.getDictionaryNames(session);
    } catch {
      return true; // a failed probe must not block a rename
    }
    if (holders.length === 0) return true;
    const elsewhere = holders.map((h) => h.name);
    // Which of them the symbol list reaches before the destination. Compared by POSITION, since
    // two dictionaries can share a name and the answer is about order, not naming. An unknown
    // destination sorts everything ahead of it, which is the cautious reading: warn rather than
    // reassure.
    const destAt = dictName === undefined ? -1 : order.indexOf(dictName) + 1;
    const ahead = holders.filter((h) => destAt < 1 || h.position < destAt).map((h) => h.name);
    const detail =
      ahead.length > 0
        ? `Renaming to it leaves two classes called ${newName}, and ${ahead[0]} comes first on ` +
          `the symbol list. An unqualified ${newName} will then mean ${ahead[0]}'s class — ` +
          'including in the methods of the class being renamed, and in every reference this ' +
          'rename rewrites.'
        : `Renaming to it leaves two classes called ${newName}. This dictionary comes first on ` +
          `the symbol list, so an unqualified ${newName} still means this class; code that ` +
          'reaches the other one by name will now find this one instead.';
    const PROCEED = 'Rename anyway';
    const choice = await vscode.window.showWarningMessage(
      `${newName} is already defined in ${elsewhere.join(', ')}.`,
      { modal: true, detail },
      PROCEED,
    );
    return choice === PROCEED;
  }

  // Re-cascade the class panes onto a (renamed or reshaped) class so the Classes
  // and Hierarchy panes show the new name / version tag. When the class is in the
  // current dictionary, revealClass does the full reload+reveal; otherwise reload
  // what we can from the current view. Answers false when the user clicked elsewhere, or
  // switched sessions, meanwhile, so the caller leaves the selection where the user put it.
  private async refreshAfterClassReshape(
    className: string,
    // The dictionary the reshaped class lives in, when the caller knows it to be something
    // other than the tree selection — a Class History opened from a Hierarchy ancestor, whose
    // dictionary is usually not the selected one. Without it the selection is used, as before.
    //
    // Pass the 1-based SymbolList index whenever the caller has one. A dictionary NAME does not
    // identify a dictionary — two can share one — so turning an index into a name and back lands
    // on the first of them, and the Explorer shows the other dictionary's class of the same name
    // (#396). A name is accepted for the callers that only have one (a Hierarchy node the query
    // could not place), and is placed on the selection when the selection carries it, else on
    // its first match.
    inDict?: number | string,
  ): Promise<boolean> {
    const since = this.commandStart();
    const session = this.session();
    await this.reloadAfterClassReshape(className, inDict, since);
    // A caller selects a row of the reshaped class next, which must not pull the user back.
    return this.session() === session && !this.overtakes(since);
  }

  private async reloadAfterClassReshape(
    className: string,
    inDict: number | string | undefined,
    since: CommandStart,
  ): Promise<void> {
    this.onClassNamesChanged?.();
    const session = this.session();
    let { dictName, dictIndex } = this.state;
    const shown = dictIndex;
    // The user moving to another dictionary or session meanwhile is a newer choice than this.
    const stillShown = () => this.session() === session && this.state.dictIndex === shown;
    const isSelection = typeof inDict === 'number' ? inDict === dictIndex : inDict === dictName;
    if (inDict !== undefined && !isSelection) {
      let names: string[] = [];
      try {
        names = session ? await this.dictionaryNamesInTurn(session) : [];
      } catch {
        /* the symbol list could not be read; fall through to the no-row path */
      }
      const found =
        typeof inDict === 'number'
          ? inDict >= 1 && inDict <= names.length
            ? inDict
            : 0
          : names.indexOf(inDict) + 1;
      if (found === 0) {
        // Not a dictionary this tree can place, so there is no row to reveal. Refresh the panes
        // and leave the selection where the user put it.
        this.classProvider.refresh();
        this.hierarchyProvider.refresh();
        return;
      }
      dictName = names[found - 1];
      dictIndex = found;
    }
    if (!session || dictName === undefined || dictIndex === undefined) {
      this.classProvider.refresh();
      this.hierarchyProvider.refresh();
      return;
    }
    const readDict = dictIndex;
    const listing = await this.readListingAfterEdit(session, readDict, stillShown);
    if (!listing) {
      this.classProvider.refresh();
      this.hierarchyProvider.refresh();
      return;
    }
    if (listing.entries.some((e) => e.className === className)) {
      await this.revealClass(dictName, readDict, className, {
        listing: selectionOf(listing),
        since,
      });
      return;
    }
    this.commitListing(listing, readDict);
    this.loadHierarchy();
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();
  }

  // Rename this class across the image via the server-side engine (R3): a new
  // class version under the new name (bumping the class history), methods copied
  // forward, descendants re-parented, and references rewritten — WITHOUT
  // committing. The name + reference scope are chosen in a rename-method-style
  // editor (default scope: whole system); then the (paginated, non-committing)
  // change set is previewed, any optional reference unchecked, and applied.
  // Invokable from a class row OR a hierarchy-pane class node.
  async renameClass(item: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(item, 'Rename Class')) return;
    // A hierarchy node names a class that usually lives OUTSIDE the current dictionary, and it
    // carries its own. Resolving it across the whole symbol list instead would rename whichever
    // class of that name comes first, and record the undo against it (#396).
    const dictArg = item instanceof HierarchyItem ? item.dictRef : this.state.dictIndex;
    await this.renameClassNamed(item.className, dictArg);
  }

  /** Rename the class `oldName` across the image, resolving it through `dictArg`
   *  (a 1-based SymbolList index, a dictionary name, or undefined to resolve across the whole
   *  symbol list). Shared by the Explorer class-row / hierarchy pencil, the method
   *  editor's Rename… when the cursor is on a class reference, and the Jasper Assistant,
   *  which passes the name and scope it suggests for the editor to open on. */
  async renameClassNamed(
    oldName: string,
    dictArg: number | string | undefined,
    suggested?: SuggestedClassRename,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    if (!(await this.ensureRbSupport('Renaming a class'))) return;

    // Renaming a kernel/system class is hazardous (pervasive references; some
    // kernel histories are deliberately size 1) — warn before proceeding.
    let isKernel = false;
    try {
      isKernel = queries.isKernelClass(session, oldName);
    } catch {
      /* if the probe fails, don't block the rename */
    }
    if (isKernel) {
      const PROCEED = 'Rename anyway';
      const choice = await vscode.window.showWarningMessage(
        `${oldName} looks like a kernel/system class. Renaming it is risky — it is referenced ` +
          'pervasively across the image and may destabilize the stone. Continue?',
        { modal: true },
        PROCEED,
      );
      if (choice !== PROCEED) return;
    }

    // The "This dictionary" scope must follow the CLASS being renamed, not the
    // Explorer's current selection: invoked from a method editor or a hierarchy
    // node, `oldName` can live in a different dictionary than `this.state.dictName`,
    // and scoping to the selection would silently exclude the class's real
    // references. Resolve the class's own defining dictionary (via the same
    // `dictArg` used for the rename lookup); fall back to the selection only if the
    // probe fails, and to no "This dictionary" option if the class is unbound.
    let scopeDictName = this.state.dictName;
    try {
      const homeDict = queries.classDefiningDictionaryName(session, oldName, dictArg);
      scopeDictName = homeDict.length > 0 ? homeDict : undefined;
    } catch {
      /* keep the Explorer selection as a best-effort fallback */
    }

    // The class is filed back into its OWN dictionary, so that is what a collision is measured
    // against -- `scopeDictName` is where it lives, resolved above.
    const edit = await showRenameClassEditor(
      { oldName, dictName: scopeDictName, suggested },
      (newName) => this.validateRenameTarget(newName, oldName, dictArg ?? scopeDictName),
    );
    if (!edit) return;
    const { newName, scope, options } = edit;

    // Allowed, but said out loud once: the rename is about to leave two classes of this name.
    if (!(await this.confirmShadowingRename(session, newName, oldName, scopeDictName, dictArg)))
      return;

    const token = `rcp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const safeClear = (): void => {
      try {
        queries.clearRenameClassPreview(session, token);
      } catch {
        /* best-effort cleanup */
      }
    };

    let start;
    try {
      const json = await queries.startRenameClassPreview(
        session,
        oldName,
        newName,
        scope,
        options,
        token,
        PREVIEW_PAGE_BYTES,
        dictArg,
      );
      start = parseStartClassPreview(json);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Rename preview failed: ${msg}`);
      safeClear();
      return;
    }

    if (start.total === 0) {
      safeClear();
      void vscode.window.showInformationMessage(`Nothing to rename for '${oldName}'.`);
      return;
    }

    const result = await showRenameClassPanel(
      oldName,
      newName,
      start,
      {
        recompileSubclasses: options.recompileSubclasses,
        migrateInstances: options.migrateInstances,
        removeOldFromHistory: options.removeOldFromHistory,
      },
      {
        loadPage: async (offset) =>
          parseClassPage(
            await queries.pageRenameClassPreview(session, token, offset, PREVIEW_PAGE_BYTES),
          ),
        apply: async (deselected) =>
          parseClassApplyResult(await queries.applyRenameClass(session, token, deselected)),
        cleanup: safeClear,
      },
    );
    if (!result) return;

    // A whole-apply error (an expired preview token) answers `applied:0` with an empty
    // `failed`, so it parses cleanly. Reported before the re-cascade below: the class was
    // never reshaped, so there is nothing to refresh and nothing to abort.
    if (result.error) {
      void vscode.window.showErrorMessage(`Rename failed: ${result.error}`);
      return;
    }

    // The class was reshaped/rebound — re-cascade so both panes show the new name
    // and version tag.
    this.claimNextEditorActivation();
    await this.refreshAfterClassReshape(newName, dictArg);

    // The class is bound under `newName` now -- the renameFailed check below is what makes
    // that true -- so that is what the reversal looks up; it renames it back to `oldName`,
    // reusing the scope the forward rename ran in.
    //
    // Recorded BEFORE the failure report. A partial apply has still renamed the class -- some
    // method merely failed to recompile onto the new version -- and that is exactly when a way
    // back is worth most. Returning first left the only recourse an abort, which discards every
    // uncommitted change in the session rather than this one (#396).
    //
    // Unless the rename ITSELF failed. Then the class is not bound under `newName`, and a
    // reversal that renames `newName` back would reach whatever else binds that name -- in the
    // case that matters, another dictionary's class, which it would rename to `oldName` without
    // declining, because this dictionary binds no `oldName` any more (#396).
    if (result.renameFailed) {
      logInfo(
        `[undoRefactoring] the rename of ${oldName} did not land; not recording a reversal for ${newName}`,
      );
      this.reportRenameFailures(`Rename class '${oldName}' → '${newName}'`, result);
      return;
    }
    const recorded = this.recordReverseRename(
      session,
      'classRename',
      newName,
      newName,
      oldName,
      `Rename class ${qualifiedClassName(oldName, dictionaryNameFor(session, dictArg))} to ${newName}`,
      'GsRenameClassRefactoring',
      dictArg,
      { kind: scope.kind, dictName: 'dictName' in scope ? scope.dictName : undefined },
    );

    if (result.failed.length > 0) {
      // Arm the Undo button too -- but only when the stone actually took the record. Arming
      // regardless pushes whatever entry the stone holds, which after a failed record is the
      // PREVIOUS refactoring's, lifted above the user's newer edits.
      if (recorded) armRefactoringUndo(session);
      this.reportRenameFailures(`Rename class '${oldName}' → '${newName}'`, result, recorded);
      return;
    }
    const migrateNote =
      result.migratedFailures && result.migratedFailures > 0
        ? ` (${result.migratedFailures} instance(s) could not be migrated)`
        : '';
    const commitNote = (): string =>
      result.committed
        ? `Migrated and COMMITTED${migrateNote}.`
        : commitStateNote(session.id, 'Compiled but NOT committed — commit when ready.');
    notifyRefactoringApplied(
      session,
      () =>
        `Renamed class '${oldName}' → '${newName}' (${result.applied} change` +
        `${result.applied === 1 ? '' : 's'}). ${commitNote()}`,
      'toast',
    );
  }

  // V6 Insert Superclass: slide a new empty class between this class and its current
  // superclass (server-side new class versions, no commit). Reveals the new class after.
  async insertSuperclass(item: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(item, 'Insert Superclass')) return;
    const session = this.session();
    if (!session) return;
    // A hierarchy node names a class that usually lives OUTSIDE the current dictionary, and it
    // carries its own. Passing nothing let the engine take whichever class of that name the
    // symbol list reached first -- the same defect as #396, one pane over.
    const dict = item instanceof HierarchyItem ? item.dictRef : this.state.dictIndex;
    const outcome = await insertSuperclassCommand({ session, className: item.className, dict });
    if (outcome) {
      this.claimNextEditorActivation();
      await this.refreshAfterClassReshape(outcome.newClass);
    }
  }

  // V7 Extract Superclass: insert a new common superclass above this class and chosen sibling
  // classes, hoisting chosen shared members up into it (server-side, no commit). Reveals the
  // new class after.
  async extractSuperclass(item: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(item, 'Extract Superclass')) return;
    const session = this.session();
    if (!session) return;
    // The node's own dictionary, not the selection (see insertSuperclass).
    const dict = item instanceof HierarchyItem ? item.dictRef : this.state.dictIndex;
    const outcome = await extractSuperclassCommand({ session, className: item.className, dict });
    if (outcome) await this.afterNewClass(outcome.newClass);
  }

  /** After a reshape that created `newClass`: show it. */
  private async afterNewClass(newClass: string): Promise<void> {
    this.claimNextEditorActivation();
    await this.refreshAfterClassReshape(newClass);
  }

  // V8 Split Class: extract a chosen set of this class's own instance variables (and the methods
  // that use them) into a new component class, leaving the source with a lazy accessor +
  // delegating stubs (server-side, no commit). Reveals the new class after.
  async splitClass(item: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(item, 'Split Class')) return;
    const session = this.session();
    if (!session) return;
    // The node's own dictionary, not the selection (see insertSuperclass).
    const dict = item instanceof HierarchyItem ? item.dictRef : this.state.dictIndex;
    const outcome = await splitClassCommand({ session, className: item.className, dict });
    if (outcome) await this.afterNewClass(outcome.newClass);
  }

  // Rename this class variable across its defining class and every subclass — both
  // the instance and class side — via the server-side engine (R4). The apply is
  // value-preserving (the shared class-variable VALUE carries across) and
  // all-or-nothing: every reference is rewritten (no per-change deselection), so a
  // method is never left naming a removed variable. Committed only if the session auto-commits.
  async renameClassVariable(item: ClassVarItem): Promise<void> {
    await this.renameClassVarNamed(item.className, item.classVarName, this.state.dictIndex);
  }

  // The rename-class-variable flow, addressed by NAME rather than a tree row so
  // every entry point shares it: the Explorer's class-var-row pencil (above), the
  // source editor's Refactor… code action (renameClassVarAtCursorCommand), and the
  // Jasper Assistant, which passes the new name agreed in its chat.
  // Answers true when the rename was APPLIED (so an editor-triggered caller knows
  // to reload the method source), false on any cancel/decline path.
  async renameClassVarNamed(
    className: string,
    classVarName: string,
    dict: number | string | undefined,
    newNameFromChat?: string,
  ): Promise<boolean> {
    const session = this.session();
    if (!session) return false;
    if (!(await this.ensureRbSupport('Renaming a class variable'))) return false;

    const oldName = classVarName;
    // Re-select the class-variable row the rename started from. Opening the input
    // box or the preview webview moves focus off the tree, so on any cancel/no-op
    // exit we put focus back on the original row (otherwise the row is left
    // unfocused — inconsistently, since only the webview steals focus). Best-effort.
    const reselect = (): void => {
      const views = this.views;
      if (views)
        views.klass
          .reveal(new ClassVarItem(className, oldName), { select: true, focus: true })
          .then(undefined, () => {});
    };

    const entered =
      newNameFromChat ??
      (await vscode.window.showInputBox({
        title: 'Rename Class Variable',
        prompt: `Rename '${oldName}' in ${className} (and its subclasses).`,
        value: oldName,
        valueSelection: [0, oldName.length],
        validateInput: (v) => validateNewClassVarName(v, oldName),
      }));
    if (entered === undefined) {
      reselect();
      return false;
    }
    const newName = entered.trim();
    if (newName === oldName) {
      reselect();
      return false;
    }

    const token = `rcvp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const safeClear = (): void => {
      try {
        queries.clearRenameClassVarPreview(session, token);
      } catch {
        /* best-effort cleanup */
      }
    };

    let start;
    try {
      const json = await queries.startRenameClassVarPreview(
        session,
        className,
        oldName,
        newName,
        token,
        PREVIEW_PAGE_BYTES,
        dict,
      );
      start = parseStartClassVarPreview(json);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Rename preview failed: ${msg}`);
      safeClear();
      reselect();
      return false;
    }

    if (start.total === 0) {
      safeClear();
      void vscode.window.showInformationMessage(
        `No references to '${oldName}' were found in ${className} or its subclasses; ` +
          'nothing to rename.',
      );
      reselect();
      return false;
    }

    const result = await showRenameClassVarPanel(oldName, newName, start, {
      loadPage: async (offset) =>
        parseClassVarPage(
          await queries.pageRenameClassVarPreview(session, token, offset, PREVIEW_PAGE_BYTES),
        ),
      // All-or-nothing: the query ignores deselection, so we don't thread it.
      apply: async () =>
        parseClassVarApplyResult(await queries.applyRenameClassVar(session, token)),
      cleanup: safeClear,
    });
    if (!result) {
      reselect();
      return false;
    }

    // A whole-apply error (an expired preview token) answers `applied:0` with an empty
    // `failed`, so it parses cleanly. Reported before the re-cascade below: nothing was
    // renamed, so there is nothing to refresh and nothing to abort.
    if (result.error) {
      void vscode.window.showErrorMessage(`Rename failed: ${result.error}`);
      reselect();
      return false;
    }

    // The class variable and any referencing methods changed (the class name and
    // its [n] version tag do NOT — a class-variable change makes no new version).
    this.claimNextEditorActivation();
    const landed = await this.refreshAfterClassReshape(className, dict);
    // Keep the (now-renamed) class variable selected: refreshAfterClassReshape
    // re-reveals the CLASS, which would otherwise steal the selection, so re-reveal
    // the renamed class-variable row last. Best-effort — the row must be in the
    // rebuilt tree (same dictionary), else this is a no-op.
    if (landed) {
      try {
        await this.views?.klass.reveal(new ClassVarItem(className, newName), {
          select: true,
          focus: false,
        });
      } catch {
        // The renamed leaf resolves through two getParent hops (class → class-side →
        // row); if it can't be revealed, fall back to selecting the "class" side node
        // so focus at least lands near the renamed variable.
        try {
          await this.views?.klass.reveal(new VarSideItem(className, true), {
            select: true,
            focus: false,
          });
        } catch {
          /* best-effort — leave the class selected if neither row can be revealed */
        }
      }
    }

    const recorded = this.recordReverseRename(
      session,
      'classVarRename',
      className,
      newName,
      oldName,
      `Rename class variable ${oldName} to ${newName} in ${qualifiedClassName(className, dictionaryNameFor(session, dict))}`,
      'GsRenameClassVariableRefactoring',
      dict,
    );
    if (result.failed.length > 0) {
      // Arm the Undo button too -- but only when the stone actually took the record. Arming
      // regardless pushes whatever entry the stone holds, which after a failed record is the
      // PREVIOUS refactoring's, lifted above the user's newer edits.
      if (recorded) armRefactoringUndo(session);
      this.reportRenameFailures(
        `Rename class variable '${oldName}' → '${newName}' in ${className}`,
        result,
        recorded,
      );
      return true;
    }
    notifyRefactoringApplied(
      session,
      () =>
        `Renamed class variable '${oldName}' → '${newName}' (${result.applied} change` +
        `${result.applied === 1 ? '' : 's'}). ` +
        commitStateNote(session.id, 'Compiled but NOT committed — commit when ready.'),
      'toast',
    );
    return true;
  }

  // Open the (read-only, this-stone-only) class-definition history viewer for a
  // class: every version with its timestamp, the name it had then, its oop, and
  // the methods that changed. Offers a redo — restore a prior version as a new
  // version (no commit). Invokable from a class row OR a hierarchy-pane class node.
  async classHistory(item: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(item, 'Class History')) return;
    const session = this.session();
    if (!session) return;
    const className = item.className;
    if (!(await this.ensureRbSupport('Viewing class history'))) return;

    // The dictionary THIS class lives in. Threaded through every history call, the panel's
    // label, Restore, Remove, and the tree refresh each of those drives. Without it the
    // engine resolves the class name against the whole symbol list and answers the first
    // binding -- a different class when the name is shadowed, whose history is then shown and,
    // on Restore, rewritten (#396).
    //
    // A Hierarchy node carries its own dictionary and is usually NOT the selected one: an
    // ancestor generally lives elsewhere, which is why Class History on `Object` from the
    // Hierarchy pane failed outright with `not a class: Object` once the lookup became scoped.
    const historyDict =
      item instanceof HierarchyItem ? item.dictRef : (this.state.dictIndex ?? this.state.dictName);
    let versions;
    try {
      versions = parseClassHistory(queries.getClassHistory(session, className, historyDict));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Class history failed: ${msg}`);
      return;
    }
    if (versions.length === 0) {
      void vscode.window.showInformationMessage(`No definition history for ${className}.`);
      return;
    }

    // Restoring across a rename renames the class back, so the current name can
    // change between restores; track it so the follow-up history fetch, the tree
    // refresh, and a second restore all target the right (current) name.
    let currentName = className;
    // Which dictionary this history belongs to. The versions listed, and anything Restore or
    // Remove does, belong to exactly one of the classes sharing this name, and nothing else on
    // screen says which (#396).
    const dictName = this.dictionaryNameForHistory(session, historyDict);
    showClassHistoryPanel(
      className,
      versions,
      {
        restore: async (index) => {
          // A restore binds a NEW version under the class name, so it is an ordinary class
          // edit and reverts the same way -- by binding back the version that is bound now
          // (#434). Restoring across a rename also renames the class, which unbinds one name
          // and binds another, so BOTH names are recorded: the reversal rebinds the first and
          // unbinds the second. The target version's own name is what history reports for it.
          // `historyDict`, captured when the panel opened -- not the live selection. The panel
          // stays open, so re-reading the tree state here records the undo against whatever the
          // user has clicked since, while the revert itself lands on the class the panel is
          // actually showing (#396).
          const dictRef = historyDict;
          const restoredName = versions.find((v) => v.index === index)?.name;
          const names = [
            currentName,
            ...(restoredName && restoredName !== currentName ? [restoredName] : []),
          ];
          const recording =
            dictRef !== undefined
              ? beginClassEdit(
                  session,
                  names.map((className) => ({ dict: dictRef, className })),
                )
              : undefined;

          const result = parseRevertResult(
            queries.revertClassToVersion(session, currentName, index, historyDict),
          );
          // A restore with failed recompiles is half a restore; it is left for the user to abort.
          if (result.reverted && !result.failed) {
            autoCommitAfterWrite(session, 'class version revert');
          }
          const previousName = currentName;
          if (result.reverted && result.name) currentName = result.name;
          const refreshed = result.reverted
            ? parseClassHistory(queries.getClassHistory(session, currentName, historyDict))
            : versions;
          // The class was reshaped/renamed (a new version) — re-cascade so the
          // Explorer's Classes + Hierarchy panes show the restored name and version.
          if (result.reverted) await this.refreshAfterClassReshape(currentName, historyDict);
          if (result.reverted) {
            notifyUndoable(
              `Restored ${previousName} to version ${index}`,
              recording?.commit(`Restore ${previousName} to version ${index}`),
            );
          }
          return { result, versions: refreshed };
        },
        remove: async (index) => {
          const result = parseRemoveResult(
            queries.removeClassVersion(session, currentName, index, historyDict),
          );
          const refreshed = result.removed
            ? parseClassHistory(queries.getClassHistory(session, currentName, historyDict))
            : versions;
          // The version count / tag changed — refresh the tree's version tags.
          if (result.removed) await this.refreshAfterClassReshape(currentName, historyDict);
          return { result, versions: refreshed };
        },
      },
      session.id,
      { dictName },
    );
  }

  /**
   * The name of the dictionary a Class History was opened on, for the panel to show.
   *
   * `dictRef` is what the tree selection gives: a 1-based SymbolList index (the canonical form)
   * or a name. An index is turned into its dictionary's name, since that is what a reader
   * recognises. Answers undefined when the reference cannot be resolved, which leaves the panel
   * unlabelled rather than labelled wrongly.
   */
  private dictionaryNameForHistory(
    session: ActiveSession,
    dictRef: number | string | undefined,
  ): string | undefined {
    // A name given directly (a Hierarchy node's own dictionary) is already the answer. An INDEX
    // has to be resolved, and the tree's selected name is a shortcut for exactly ONE index —
    // the selected one. Using it for any index labelled a Hierarchy ancestor with the selected
    // dictionary: Class History on `Object`, which lives in Globals, opened saying UserGlobals.
    // The history itself was scoped correctly, so only the label lied, which is the worse half
    // of the bug this scoping exists to prevent — the panel's job is to say WHICH of the
    // same-named classes these versions belong to.
    if (typeof dictRef === 'string') return dictRef;
    if (dictRef === undefined) return this.state.dictName;
    if (dictRef === this.state.dictIndex) {
      return this.state.dictName ?? dictionaryNameFor(session, dictRef);
    }
    return dictionaryNameFor(session, dictRef);
  }

  // Show one method's recorded source history (context menu on a method row). The
  // history is captured in-stone as methods are edited in Jasper (the
  // JasperMethodHistory helper, installed at login; no server plugin required);
  // this only reads and, on restore, recompiles a chosen version.
  async methodHistory(node: MethodItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const className = this.state.className;
    if (className === undefined) return;
    await this.openMethodHistory(
      session,
      className,
      node.info.selector,
      node.isMeta,
      this.state.dictIndex ?? this.state.dictName,
    );
  }

  // Open (or reveal) the method-history viewer for one method. Shared by the
  // Explorer method-row command, the in-editor entry point and the Jasper Assistant,
  // which passes `tell: false` and reads what happened from the answer instead.
  async openMethodHistory(
    session: ActiveSession,
    className: string,
    selector: string,
    isMeta: boolean,
    dict: number | string | undefined,
    tell = true,
  ): Promise<MethodHistoryOutcome> {
    // One tab per method: if a viewer for this exact method is already open, reveal
    // it instead of opening a duplicate.
    const already = this.methodHistoryPanels.find(
      (e) =>
        e.sessionId === session.id &&
        e.className === className &&
        e.selector === selector &&
        e.isMeta === isMeta &&
        e.dict === dict,
    );
    if (already) {
      already.panel.reveal();
      return { revealed: true };
    }

    const label = `${className}${isMeta ? ' class' : ''}>>${selector}`;
    const problem = (message: string): MethodHistoryOutcome => {
      if (tell) void vscode.window.showErrorMessage(message);
      return { problem: message };
    };

    // Reads first and installs the helper only if the read says it is missing; see
    // readMethodHistory for why not install ahead of every open.
    let versions: MethodVersion[];
    try {
      versions = readMethodHistory(session, className, selector, isMeta, dict);
    } catch (e: unknown) {
      return problem(`Method history failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (versions.length === 0) {
      const none =
        `No recorded history for ${label} yet. History is captured in this stone as you edit ` +
        'methods in Jasper.';
      if (tell) void vscode.window.showInformationMessage(none);
      return { problem: none };
    }

    // The latest list drives index→source lookup for restore/diff; a restore
    // appends a new version, so refresh this on every restore.
    let current = versions;
    const sourceOf = (index: number): { source: string; category: string } | undefined => {
      const v = current.find((x) => x.index === index);
      return v ? { source: v.source, category: v.category } : undefined;
    };
    const currentSource = (): string => current.find((v) => v.isCurrent)?.source ?? '';

    const panel = showMethodHistoryPanel(
      label,
      versions,
      {
        restore: async (index) => {
          const v = sourceOf(index);
          if (!v) return { versions: current, error: `version [${index}] is no longer available` };
          try {
            // Recompiling routes through the ordinary compile path, which records
            // this as a new (current) version — so the restore is itself undoable.
            queries.compileMethod(
              session,
              className,
              isMeta,
              v.category,
              v.source,
              EXPLORER_METHOD_ENVIRONMENT,
              dict,
            );
          } catch (e: unknown) {
            return { versions: current, error: e instanceof Error ? e.message : String(e) };
          }
          announceMethodsChanged();
          current = parseMethodHistory(
            queries.getMethodHistory(session, className, selector, isMeta, dict),
          );
          // The installed method changed — re-render the Methods pane so its
          // session-method indicators reflect the recompiled source.
          this.methodProvider.refresh();
          return { versions: current };
        },
        diff: async (index) => {
          const v = sourceOf(index);
          if (!v) return;
          await openMethodVersionDiff(label, `[${index}]`, v.source, currentSource());
        },
      },
      session.id,
    );

    // Keep the panel live: when this method is recompiled elsewhere (the editor is
    // saved, the debugger commits an edit), re-fetch and re-render so the new
    // current version appears — the webview preserves the diff being viewed. The
    // entry is removed when the panel is closed.
    const entry: MethodHistoryPanelEntry = {
      sessionId: session.id,
      className,
      selector,
      isMeta,
      dict,
      panel,
      refresh: () => {
        try {
          current = parseMethodHistory(
            queries.getMethodHistory(session, className, selector, isMeta, dict),
          );
          refreshMethodHistoryPanel(panel, current);
        } catch {
          /* a closed/again-busy session just leaves the panel as-is */
        }
      },
    };
    this.methodHistoryPanels.push(entry);
    panel.onDidDispose(() => {
      this.methodHistoryPanels = this.methodHistoryPanels.filter((e) => e !== entry);
    });
    return { versions };
  }

  /** Open the history of a method the Jasper Assistant names, in the selected session, or bring
   *  its open panel forward. Answers why it could not, or undefined when it did. */
  async showMethodHistoryForAssistant(
    className: string,
    selector: string,
    isMeta: boolean,
    dictName?: string,
  ): Promise<string | undefined> {
    const session = this.session();
    if (!session) return 'No GemStone session is selected.';
    const outcome = await this.openMethodHistory(
      session,
      className,
      selector,
      isMeta,
      dictName,
      false,
    );
    return 'problem' in outcome ? outcome.problem : undefined;
  }

  // Open the method-history viewer for the method a gemstone:// editor URI names —
  // the in-editor entry point (title-bar button / context menu / palette). Resolves
  // the method's own session by id (falling back to the selected one). A non-method
  // URI gets a gentle note rather than silently doing nothing.
  async openMethodHistoryForUri(uri: vscode.Uri): Promise<void> {
    const parsed = parseUri(uri);
    if (parsed.kind !== 'method') {
      void vscode.window.showInformationMessage(
        'Method History is available while editing a method.',
      );
      return;
    }
    const session = this.sessionManager.getSession(parsed.sessionId) ?? this.session();
    if (!session) return;
    await this.openMethodHistory(
      session,
      parsed.className,
      parsed.selector,
      parsed.isMeta,
      parsed.dictIndex ?? parsed.dictName,
    );
  }

  // Open method-history panels, so a compile elsewhere can refresh the matching
  // one(s). Keyed by method identity; entries are removed on panel close.
  private methodHistoryPanels: MethodHistoryPanelEntry[] = [];

  // Refresh any open method-history panel for a just-(re)compiled method. When the
  // compile event carries a selector, only that method's panel is refreshed — each
  // refresh is a blocking GCI round trip, so refreshing N panels for unrelated
  // methods of the same class cost N of them to re-fetch identical data. Callers
  // that genuinely have no selector still fall back to refreshing the class's
  // panels, which is correct, just chattier.
  private refreshOpenMethodHistoryPanels(
    sessionId: number,
    className: string,
    selector?: string,
  ): void {
    for (const entry of this.methodHistoryPanels) {
      if (entry.sessionId !== sessionId || entry.className !== className) continue;
      if (selector !== undefined && entry.selector !== selector) continue;
      entry.refresh();
    }
  }

  /**
   * Refresh EVERY open method-history panel for a session, whatever class it shows.
   *
   * The per-method path above narrows by class and selector because a compile event names the one
   * method that changed. A refactoring cannot: renaming a method rewrites its senders across the
   * image, renaming an instance variable recompiles a class and its subclasses, and the toast that
   * announces it is deliberately the one place every refactoring ends — it knows the session and
   * nothing about the blast radius. So this refreshes them all, which is bounded by how many panels
   * are open (usually one) and is the only answer that cannot miss a panel.
   *
   * A panel whose method the refactoring RENAMED now names a selector the class no longer has, and
   * keeps showing every version recorded under it — the store is keyed by selector, and a rename
   * moves the method, not its history. That is the useful answer rather than a loose end: those
   * versions stay restorable, so a rename you regret can be undone from the panel that was already
   * open on it. None of them is flagged current, because nothing is installed under that selector
   * any more. Following a rename to its NEW name is a separate thing and not attempted.
   */
  refreshAllMethodHistoryPanels(sessionId: number): void {
    for (const entry of this.methodHistoryPanels) {
      if (entry.sessionId === sessionId) entry.refresh();
    }
  }

  // Method categories for one side, with the computed SESSION row on top,
  // plus any just-created (still empty) categories from the + button.
  //
  // A category with NO methods under it is not a stale row and not a pseudo-category:
  // GemStone keeps a category in the class after its last method leaves — `removeSelector:`
  // unfiles the method and nothing else — so an empty one is still in `_unifiedCategorys:`,
  // still files out with the class, and comes back from every re-read. It shows here for the
  // same reason: the row is where you remove it (the 🗑 runs `removeCategory`). That includes
  // 'as yet unclassified', which is a REAL category name GemStone files uncategorized methods
  // under, not a label this pane invents. The only computed rows are SESSION and the
  // ALL_METHODS lookup key below.
  methodCategories(isMeta: boolean, filter?: string): MethodCategoryItem[] {
    const lines = this.envLines.filter((l) => l.isMeta === isMeta);
    const real = [...new Set(lines.map((l) => l.category).filter((c) => c && c.length))];
    const fresh = [...this.newMethodCategories[isMeta ? 'meta' : 'instance']].filter(
      (c) => !real.includes(c),
    );
    let combined = [...real, ...fresh].sort(compareNames);
    if (lines.length === 0 && combined.length === 0) return [];
    const hasSession = lines.some(
      (l) => l.sessionMethodBits && Object.keys(l.sessionMethodBits).length > 0,
    );
    // With a filter set and categories visible, keep the category structure but
    // drop categories with no matching selector, and expand what remains so the
    // matches are visible without hand-expanding each folder.
    // A category survives the filter when its OWN name matches (#387) or when
    // any selector inside it matches. Name-matching first: it is a cached-parse
    // lookup plus a string compare (parseFilter re-parses only when the raw filter
    // string changes), where the selector scan can pull in the ivar-access map.
    const hasMatch = (category: string) =>
      filter === undefined ||
      this.methodCategoryMatchesFilter(category, filter) ||
      this.selectorsFor(isMeta, category).some((info) =>
        this.methodMatchesFilter(isMeta, info.selector, filter),
      );
    const expanded = filter !== undefined;
    if (filter !== undefined) combined = combined.filter(hasMatch);
    const items: MethodCategoryItem[] = [];
    // No ALL METHODS pseudo-category row (#387). It duplicated what the real
    // categories already show — for an uncategorized class it listed exactly what "as
    // yet unclassified" lists — and being first AND expanded by default it pushed the
    // real categories below the fold, so switching classes meant scrolling before any
    // category was visible. Every method is still reachable under its own category (the
    // pseudo-category's contents were only ever "selectors that have a category"), and
    // the flat/grouped toggle remains the see-everything view.
    //
    // ALL_METHODS_CATEGORY itself stays: selectorsFor() still uses it as the
    // enumerate-every-selector lookup key that reveal and the flat view depend on.
    if (hasSession && hasMatch(SESSION_METHODS_CATEGORY))
      items.push(new MethodCategoryItem(isMeta, SESSION_METHODS_CATEGORY, true, expanded));
    return items.concat(combined.map((c) => new MethodCategoryItem(isMeta, c, false, expanded)));
  }

  // Whether the Methods pane groups selectors under their categories. Off = a
  // flat list of the class's methods (the category tree level is dropped). Backed
  // by a setting so the title-bar toggle both flips the view AND persists it.
  groupMethodsByCategory(): boolean {
    return vscode.workspace
      .getConfiguration('gemstone')
      .get<boolean>('explorer.groupMethodsByCategory', true);
  }

  // All of one side's methods as flat rows (no category parent) — used when
  // category grouping is off, or when a filter is narrowing the list.
  flatMethods(isMeta: boolean, filter?: string): MethodItem[] {
    return this.selectorsFor(isMeta, ALL_METHODS_CATEGORY)
      .filter(
        (info) =>
          filter === undefined ||
          this.methodMatchesFilter(isMeta, info.selector, filter) ||
          // A category-name match keeps that category's methods here too (#387).
          // Without this, filtering 'accessing' listed the category in grouped mode and
          // then emptied the pane the moment the user turned grouping off, even though
          // the filter had not changed. Ivar-token filters are excluded for free --
          // methodCategoryMatchesFilter answers false for them.
          this.methodCategoryMatchesFilter(info.category, filter),
      )
      .map((info) => {
        const item = new MethodItem(
          isMeta,
          info,
          undefined,
          this.methodSourceUri(isMeta, info),
          this.ivarAccessMark(isMeta, info.selector, filter),
        );
        this.decorateTestRow(
          item,
          this.state.dictName,
          this.state.className ?? '',
          info.selector,
          isMeta,
        );
        return item;
      });
  }

  // Lazily load + cache the per-method instance-variable read/write map for the
  // current class. Called only when a reads:/writes:/accesses: filter is active,
  // so plain textual filters never pay for the extra round trip.
  private methodIvarAccess(): Map<string, queries.MethodInstVarAccess> {
    const session = this.session();
    const { className, dictIndex } = this.state;
    if (!session || className === undefined || dictIndex === undefined) return new Map();
    // Valid as long as the method list (envLines) hasn't been reloaded since.
    if (this.ivarAccessCache?.envLines === this.envLines) return this.ivarAccessCache.map;
    const map = new Map<string, queries.MethodInstVarAccess>();
    for (const r of queries.getMethodInstVarAccess(session, dictIndex, className, this.maxEnv())) {
      map.set(`${r.isMeta}:${r.selector}`, r);
    }
    this.ivarAccessCache = { envLines: this.envLines, map };
    return map;
  }

  // Parse cache — the same raw filter string is matched against every row, so
  // parse it once per distinct string.
  private parsedFilter?: { raw: string; filter: MethodFilter };
  private parseFilter(raw: string): MethodFilter {
    if (this.parsedFilter?.raw !== raw) this.parsedFilter = { raw, filter: parseMethodFilter(raw) };
    return this.parsedFilter.filter;
  }

  // Whether a method row passes the active filter — the selector prefix plus any
  // reads:/writes:/accesses: ivar tokens. The ivar map is only consulted (and
  // hence only loaded) when the filter actually carries an ivar token.
  methodMatchesFilter(isMeta: boolean, selector: string, raw: string): boolean {
    const filter = this.parseFilter(raw);
    if (filter.ivar.length === 0) {
      return filter.selector === undefined || filterMatches(selector, filter.selector);
    }
    const access = this.methodIvarAccess().get(`${isMeta}:${selector}`);
    return matchesMethodFilter(filter, selector, access);
  }

  // Whether a method CATEGORY's own name passes the active filter (#387).
  // The browser offers category quick-filters, so typing 'acc' in the Methods pane
  // should surface the 'accessing' category, not just selectors starting with 'acc'.
  //
  // Deliberately false for a filter carrying reads:/writes:/accesses: tokens: those
  // ask a question about a method's bytecode, which a category name cannot answer, so
  // an ivar filter keeps its current selector-only meaning rather than dragging in
  // whole categories whose NAME happens to look like the ivar.
  methodCategoryMatchesFilter(category: string, raw: string): boolean {
    const filter = this.parseFilter(raw);
    if (filter.ivar.length > 0) return false;
    return filter.selector !== undefined && filterMatches(category, filter.selector);
  }

  // The r/w/rw glyph a method row should show under an active ivar filter, or
  // undefined when the filter has no ivar token (nothing to mark).
  ivarAccessMark(isMeta: boolean, selector: string, raw?: string): 'r' | 'w' | 'rw' | undefined {
    if (raw === undefined) return undefined;
    const filter = this.parseFilter(raw);
    if (filter.ivar.length === 0) return undefined;
    const access = this.methodIvarAccess().get(`${isMeta}:${selector}`);
    return computeIvarAccessMark(filter, access);
  }

  // The instance-variable names to highlight in a method-source editor: the ivars
  // the method actually reads/writes that match an active reads:/writes:/accesses:
  // token. Empty unless a gemstone:// method source and an ivar filter line up.
  ivarsToHighlight(uri: vscode.Uri): string[] {
    if (uri.scheme !== 'gemstone') return [];
    const raw = this.filters.get(VIEW_METHODS);
    if (raw === undefined) return [];
    const filter = this.parseFilter(raw);
    if (filter.ivar.length === 0) return [];
    const method = parseMethodUri(uri);
    if (!method) return [];
    const access = this.methodIvarAccess().get(`${method.isMeta}:${method.selector}`);
    if (!access) return [];
    const patterns = filter.ivar.map((c) => c.pattern);
    return [...new Set([...access.reads, ...access.writes])].filter((n) =>
      patterns.some((p) => filterMatches(n, p)),
    );
  }

  // Highlight (or clear) the filtered ivar identifiers in one editor. When there's
  // nothing to highlight (the common case — no active ivar filter) just clear,
  // without reading the document text, so this stays off the editor-open hot path
  // (it runs on every activation, alongside the async CodeLens render).
  private applyIvarHighlight(editor?: vscode.TextEditor): void {
    if (!editor) return;
    const names = this.ivarsToHighlight(editor.document.uri);
    if (names.length === 0) {
      editor.setDecorations(ivarHighlightDecoration, []);
      return;
    }
    const ranges = ivarIdentifierRanges(editor.document.getText(), names).map(
      ([s, e]) => new vscode.Range(editor.document.positionAt(s), editor.document.positionAt(e)),
    );
    editor.setDecorations(ivarHighlightDecoration, ranges);
  }

  // Re-apply ivar highlighting across every open source editor — after opening a
  // method or changing the filter, so highlights track the active ivar filter.
  refreshIvarHighlights(): void {
    for (const editor of vscode.window.visibleTextEditors) this.applyIvarHighlight(editor);
  }

  // Highlight in whichever editor just became active (tab switch).
  highlightActiveEditor(editor?: vscode.TextEditor): void {
    this.applyIvarHighlight(editor);
  }

  // Flip the persistent group-by-category setting (from the title-bar toggle).
  // Writing the setting fires the config-change listener that calls
  // syncMethodGrouping, so the view and the saved preference stay in step.
  async setGroupMethodsByCategory(group: boolean): Promise<void> {
    await vscode.workspace
      .getConfiguration('gemstone')
      .update('explorer.groupMethodsByCategory', group, vscode.ConfigurationTarget.Global);
  }

  // Keep the `gemstone.explorer.methodsGrouped` context key (which title toggle
  // shows) in step with the setting, and re-render the pane.
  syncMethodGrouping(): void {
    void vscode.commands.executeCommand(
      'setContext',
      'gemstone.explorer.methodsGrouped',
      this.groupMethodsByCategory(),
    );
    this.methodProvider.refresh();
  }

  // Which method side the Methods pane shows — instance (default) or class. The
  // pane shows ONE side at a time; this is a per-session toggle from the title bar
  // that carries across class selections until flipped or the window reloads.
  private _showClassMethods = false;
  get showClassMethods(): boolean {
    return this._showClassMethods;
  }

  // Whether the Instance Methods and Class Methods lists are open in the Panel. Not
  // remembered across windows: they open from the Methods pane's button and close from their own.
  private _sideBySideOpen = false;
  get sideBySideOpen(): boolean {
    return this._sideBySideOpen;
  }

  // Whether the side-by-side lists group methods under their categories. Their own choice,
  // apart from the Methods pane's setting; until first chosen it follows that setting.
  private static readonly SIDE_BY_SIDE_GROUPED_KEY = 'gemstone.explorer.sideBySideGrouped';
  sideBySideGrouped(): boolean {
    return (
      this.globalState?.get<boolean>(ExplorerController.SIDE_BY_SIDE_GROUPED_KEY) ??
      this.groupMethodsByCategory()
    );
  }

  async setSideBySideGrouped(grouped: boolean): Promise<void> {
    await this.globalState?.update(ExplorerController.SIDE_BY_SIDE_GROUPED_KEY, grouped);
    await this.syncSideBySideGrouped();
    this.instanceMethodProvider.refresh();
    this.classMethodProvider.refresh();
  }

  // The context key that picks which grouping button the side-by-side title bars show.
  private async syncSideBySideGrouped(): Promise<void> {
    await vscode.commands.executeCommand(
      'setContext',
      'gemstone.explorer.sideBySideGrouped',
      this.sideBySideGrouped(),
    );
  }

  // Opening brings the views' Panel tab to the front, even when they are already open: with
  // many Panel tabs, the button is the way to find them.
  async setSideBySideOpen(open: boolean): Promise<void> {
    if (this._sideBySideOpen !== open) {
      this._sideBySideOpen = open;
      if (open) await this.syncSideBySideGrouped();
      await vscode.commands.executeCommand('setContext', 'gemstone.explorer.sideBySide', open);
      // Redraws the side-by-side lists too (see sidePanesFollowMethods).
      this.methodProvider.refresh();
    }
    if (open) {
      await Promise.resolve(vscode.commands.executeCommand(`${VIEW_INSTANCE_METHODS}.focus`)).catch(
        () => undefined,
      );
    }
  }

  // A jump made while another Panel tab covered a list highlights its row when it comes back.
  onSidePaneVisibilityChanged(side: 'instance' | 'class', visible: boolean): void {
    if (visible)
      void this.reapplyPaneHighlight(side === 'class' ? 'classMethod' : 'instanceMethod');
  }

  // The Methods pane's button: pressed while the lists are open, when it puts the methods back
  // in the Methods pane.
  async toggleSideBySide(): Promise<void> {
    await this.setSideBySideOpen(!this._sideBySideOpen);
  }

  // Where a method's row is revealed: the side-by-side list for its side while they are open,
  // else the Methods pane. `grouped` is how that list groups, which the row's id
  // depends on.
  private methodRevealTarget(isMeta: boolean): {
    view: vscode.TreeView<MethodNode> | undefined;
    grouped: boolean;
  } {
    if (this.sideBySideOpen) {
      return {
        view: isMeta ? this.views?.classMethod : this.views?.instanceMethod,
        grouped: this.sideBySideGrouped(),
      };
    }
    return { view: this.views?.method, grouped: this.groupMethodsByCategory() };
  }

  // Switch the pane to a side, re-rendering only when it actually changed. Called
  // by the title toggle and before revealing a row that lives on the other side.
  setMethodSide(isMeta: boolean): void {
    const changed = this._showClassMethods !== isMeta;
    this._showClassMethods = isMeta;
    this.syncMethodSide();
    if (changed) {
      // Keep the recorded selection side in step with the visible side so New
      // Method lands on the side you're now looking at (the old selection is on
      // the other side); its category no longer applies, so drop it too.
      this.state.selectedIsMeta = isMeta;
      this.state.selectedMethodCategory = undefined;
      this.methodProvider.refresh();
      this.syncTitles();
    }
  }

  // Mirror the active side into the `gemstone.explorer.methodSideIsClass` context
  // key that selects which title toggle (Show Class / Show Instance) is visible.
  syncMethodSide(): void {
    void vscode.commands.executeCommand(
      'setContext',
      'gemstone.explorer.methodSideIsClass',
      this.showClassMethods,
    );
  }

  // Reveal + select a method row, honoring the pane's current view state: switch
  // to the method's side, since the pane shows one side at a time. The node itself
  // is shaped by methodRowNode, which matches it to the row as rendered.
  private async revealMethodRow(
    isMeta: boolean,
    info: SelectorInfo,
    opts: { keepTreeFocus?: boolean } = {},
  ): Promise<void> {
    // The Methods pane, showing only its way back meanwhile, keeps the side it had.
    if (!this.sideBySideOpen) this.setMethodSide(isMeta);
    // Record the selection BEFORE revealing, so a reveal the pane is not visible for
    // is genuinely deferred rather than lost: reapplyPaneHighlight rebuilds this
    // highlight from state when the pane reappears, and had nothing to rebuild from
    // -- only a click in the pane wrote the selector, so a row revealed into a closed
    // or still-opening pane stayed unselected. Keeping the side in step follows
    // setMethodSide's rule that a recorded category belongs to the recorded side, so
    // a flip drops the category rather than pairing it with the wrong one.
    if (this.state.selectedIsMeta !== isMeta) {
      this.state.selectedIsMeta = isMeta;
      this.state.selectedMethodCategory = undefined;
    }
    this.state.selectedSelector = info.selector;
    const target = this.methodRevealTarget(isMeta);
    const item = this._sideBySideOpen
      ? this.sideRowNode(isMeta, info)
      : this.methodRowNode(isMeta, info, target.grouped);
    // A focus:false reveal selects AND scrolls the row into view, so an editor-driven reveal
    // never takes the tree's focus and there is nothing to hand back. Only the explicit
    // Reveal in GemStone Explorer (keepTreeFocus) takes it: being put in the pane is what the
    // user asked for, and a row in a focused tree is drawn in the active-selection colour.
    const takesFocus = opts.keepTreeFocus === true;
    const side = isMeta ? 'class' : 'instance';
    this.recordLanding({ selector: info.selector, isMeta });
    // Cascade: the Methods pane is filled from state either way, so a row
    // highlight must not re-open the pane -- least of all the passive background
    // resync, which the user did not ask for at all. Failures still log.
    await this.revealCascade(
      target.view,
      item,
      { select: true, focus: takesFocus, expand: true },
      `Explorer method reveal failed for ${side} method ${info.selector}`,
    );
    if (this._sideBySideOpen) this.showInPreview(item);
  }

  // The environments OTHER than 0 in which this class implements `selector` on this side.
  //
  // The Methods pane shows one row per selector however many environments implement it (see
  // selectorsFor), and a removal takes the environment-0 method only. So when the answer here
  // is non-empty the row the user clicked stands for more methods than the one about to go,
  // and the dialog has to say so — otherwise "removed, nothing referenced it" reads as though
  // the selector is gone from the class, when an implementation is still there.
  //
  // Read off envLines, which the method list is already built from, so this costs no query.
  // The caller passes the lines it is judging against rather than letting this read the live
  // ones: a removal captures its class and its method list up front and must judge every row
  // against that same list, not against whatever the pane holds by the time it gets there.
  private otherEnvironmentsImplementing(
    envLines: queries.EnvCategoryLine[],
    isMeta: boolean,
    selector: string,
  ): number[] {
    return [
      ...new Set(
        envLines
          .filter(
            (l) =>
              l.isMeta === isMeta &&
              l.envId !== EXPLORER_METHOD_ENVIRONMENT &&
              l.selectors.includes(selector),
          )
          .map((l) => l.envId),
      ),
    ].sort((a, b) => a - b);
  }

  // Selectors under a category (real or computed) with per-method metadata.
  /**
   * The Methods pane's row node for one selector, built the way the pane is
   * currently rendering: the category parent is dropped when grouping is off, so
   * the node's id matches the row actually on screen and `reveal` can find it.
   *
   * One shape, three callers — the reveal after a navigation, the catch-up when
   * the pane reopens, and the open-the-source path — because a node built even
   * slightly differently silently fails to match its row rather than erroring.
   */
  private methodRowNode(
    isMeta: boolean,
    info: SelectorInfo,
    grouped = this.groupMethodsByCategory(),
  ): MethodItem {
    return new MethodItem(
      isMeta,
      info,
      grouped ? info.category : undefined,
      this.methodSourceUri(isMeta, info),
    );
  }

  // A side-by-side list's row, built as that list renders it, so a reveal finds it by id.
  private sideRowNode(isMeta: boolean, info: SelectorInfo): MethodItem {
    const item = this.methodRowNode(isMeta, info, this.sideBySideGrouped());
    item.showInSideBySide(this.state.className ?? '');
    return item;
  }

  selectorsFor(isMeta: boolean, category: string): SelectorInfo[] {
    const lines = this.envLines.filter((l) => l.isMeta === isMeta);
    const realCategory: Record<string, string> = {};
    const overrideBits: Record<string, number> = {};
    const sessionBit: Record<string, number> = {};
    for (const line of lines) {
      for (const sel of line.selectors) {
        if (line.category && !realCategory[sel]) realCategory[sel] = line.category;
        if (line.methodOverrideBits?.[sel]) overrideBits[sel] |= line.methodOverrideBits[sel];
        if (line.sessionMethodBits?.[sel]) sessionBit[sel] = line.sessionMethodBits[sel];
      }
    }

    let selectors: string[];
    if (category === ALL_METHODS_CATEGORY) {
      selectors = Object.keys(realCategory);
    } else if (category === SESSION_METHODS_CATEGORY) {
      selectors = Object.keys(sessionBit);
    } else {
      selectors = [
        ...new Set(lines.filter((l) => l.category === category).flatMap((l) => l.selectors)),
      ];
    }

    return selectors.sort(compareNames).map((sel) => ({
      selector: sel,
      category: realCategory[sel] || 'as yet unclassified',
      overrideBits: overrideBits[sel] || 0,
      sessionBit: sessionBit[sel] || 0,
    }));
  }

  // The gemstone:// source URI for a method row — the SAME URI openMethod opens, so
  // a FileDecoration keyed on it (the active-editor tint) matches the row. Returns
  // undefined without a session/dictionary/class. Both the ALL METHODS copy and the
  // real-category copy of a selector share this URI (built from info.category), so
  // both rows light up together.
  methodSourceUri(isMeta: boolean, info: SelectorInfo): vscode.Uri | undefined {
    const session = this.session();
    if (
      session === undefined ||
      this.state.dictName === undefined ||
      this.state.className === undefined
    ) {
      return undefined;
    }
    return buildMethodUri({
      kind: 'method',
      sessionId: session.id,
      dictName: this.state.dictName,
      className: this.state.className,
      isMeta,
      category: info.category,
      selector: escapeSelectorSlashes(info.selector),
      environmentId: EXPLORER_METHOD_ENVIRONMENT,
      dictIndex: this.state.dictIndex,
    });
  }

  // The latest method open still reading its source.
  private methodOpening: MethodOpening | undefined;

  async openMethod(node: MethodItem, mode: OpenSourceMode = 'preview'): Promise<void> {
    const uri = this.methodSourceUri(node.isMeta, node.info);
    if (!uri) return;
    // A second open of the same method shares the read already under way.
    const earlier = this.methodOpening;
    if (earlier?.uri === uri.toString() && earlier.mode === mode) {
      if (!(await earlier.done)) throw earlier.error;
      return;
    }
    let settle!: (opened: boolean) => void;
    const opening: MethodOpening = {
      uri: uri.toString(),
      mode,
      selectorBefore: earlier ? earlier.selectorBefore : this.state.selectedSelector,
      done: new Promise((resolve) => (settle = resolve)),
      withdraw: new vscode.CancellationTokenSource(),
    };
    // A row click still waiting would load over the method's class.
    this.pendingClick = undefined;
    this.clicksMade++;
    this.withdrawWaitingClicks();
    this.methodOpening = opening;
    // VS Code reads the source through the document provider, which every method tab shares,
    // so the click waits out a run here, before the open, rather than in that read.
    const session = this.session();
    const paneId = !node.inSideBySidePane
      ? VIEW_METHODS
      : node.isMeta
        ? VIEW_CLASS_METHODS
        : VIEW_INSTANCE_METHODS;
    const waiting = clickWait(paneId, opening.withdraw.token, session);
    try {
      if (session && runHolds(session)) await queries.waitForRunToEnd(session, waiting.wait);
      waiting.done();
      await this.showMethod(node, uri, mode, opening);
      settle(true);
    } catch (e) {
      opening.error = e;
      settle(false);
      throw e;
    } finally {
      waiting.done();
      opening.withdraw.dispose();
      if (this.methodOpening === opening) this.methodOpening = undefined;
    }
  }

  private async showMethod(
    node: MethodItem,
    uri: vscode.Uri,
    mode: OpenSourceMode,
    opening: MethodOpening,
  ): Promise<void> {
    // A row click still reading would commit over this method, clearing it while its
    // editor stays open.
    this.pendingClick = undefined;
    this.state.selectedSelector = node.info.selector;
    this.syncTitles();
    // Taken now but recorded only once the source is read: a refused read opens nothing
    // to come back to.
    const recordLanding = this.landingRecorder({
      selector: node.info.selector,
      isMeta: node.isMeta,
    });
    // Marked so syncToEditor ignores this open instead of re-revealing the row under ALL
    // METHODS and stealing the selection from the category the user clicked.
    this.markSelfOpen(uri);
    let doc: vscode.TextDocument;
    try {
      doc = await vscode.workspace.openTextDocument(uri);
    } catch (e) {
      // Nothing opened (a busy session refuses the read), so take back what this open
      // claimed, unless a later open has claimed it since. Any failure counts: the error
      // crosses VS Code's file-system boundary, which loses what kind it was.
      if (this.methodOpening === opening) {
        this.selfOpenedUris.delete(selfOpenKey(uri));
        if (this.state.selectedSelector === node.info.selector) {
          this.state.selectedSelector = opening.selectorBefore;
          this.syncTitles();
        }
      }
      throw e;
    }
    // A later open that is refused goes back to this method, which did open.
    const later = this.methodOpening;
    if (later && later !== opening) later.selectorBefore = node.info.selector;
    recordLanding();
    // Assign the language BEFORE the doc enters the (reused) preview editor. A
    // gemstone doc is otherwise language-tagged asynchronously
    // (onDidOpenTextDocument → setTextDocumentLanguage) — i.e. *after* it's shown —
    // and that post-show flip re-tokenizes and re-queries CodeLens, which makes the
    // senders/implementors lens pop in and shove the source down on each new
    // method. Setting it up front keeps the doc stable when it's shown.
    //
    // Asking gemstoneDocumentLanguage rather than naming a language outright is
    // what makes this safe: it is the same rule onDidOpenTextDocument applies, so
    // the two cannot disagree and re-flip the document between them.
    const language = gemstoneDocumentLanguage(uri);
    if (doc.languageId !== language) {
      await vscode.languages.setTextDocumentLanguage(doc, language);
    }
    // Single-click opens a preview tab and a double-click promotes it to a
    // permanent one (focus stays in the tree so type-to-filter / arrow-nav keep
    // working); the 📌 action pins a real tab so methods can be compared.
    await openGemstoneDocument(doc, mode, this.placement);
    // The first time a single click is about to REPLACE a previously previewed
    // method (the exact moment a first-time user watches their method disappear),
    // explain once how to keep methods open.
    if (mode === 'preview') this.maybeHintKeepMethodsOpen(`${node.isMeta}:${node.info.selector}`);
    // Under an active ivar filter, highlight the filtered ivar in the just-opened
    // source (it may not be the active editor, so refresh all visible editors).
    this.refreshIvarHighlights();
  }

  // The key (`isMeta:selector`) of the last method opened as a preview, so we can
  // detect when a new single click is about to replace it.
  private lastPreviewedKey?: string;
  private static readonly KEEP_METHODS_HINT_KEY = 'gemstone.explorer.keepMethodsOpenHintShown';

  // A first-time user single-clicks a method, then single-clicks another and the
  // first vanishes — the preview tab is reused, and it isn't obvious the method is
  // still reachable or how to keep both open (issue #468). Fire a one-time toast at
  // exactly that moment: the second, different preview open. It names both gestures
  // that keep a method open (double-click, or the Keep Method Open button).
  private maybeHintKeepMethodsOpen(key: string): void {
    const prev = this.lastPreviewedKey;
    this.lastPreviewedKey = key;
    if (!this.globalState) return;
    const alreadyShown = !!this.globalState.get<boolean>(ExplorerController.KEEP_METHODS_HINT_KEY);
    if (!shouldHintKeepMethodsOpen(prev, key, alreadyShown)) return;
    void this.globalState.update(ExplorerController.KEEP_METHODS_HINT_KEY, true);
    void vscode.window.showInformationMessage(
      'Methods open in a single reusable preview tab, so clicking another method replaces the last. ' +
        `Double-click a method — or use its ${SYMBOLS.keepOpen.glyph} Keep Method Open button — to keep it open while you browse others.`,
      'Got it',
    );
  }

  // The nearest ancestor that also implements `selector`, or undefined. Answers the class a
  // send would reach once this implementation is gone, which is what makes removing an
  // override harmless. Best-effort: a failure here answers undefined, which only means the
  // caller falls back to the full sender scan.
  //
  // No environment is passed, so this reads environment 0 — deliberately, and not merely
  // inherited from the query's default. The pane deletes the environment-0 method
  // (EXPLORER_METHOD_ENVIRONMENT), and a send compiled in one environment resolves in that
  // environment, so environment 0 is the question being asked. The caller documents what an
  // under-report costs here: a question, never a wrong silent delete.
  private superclassImplementorOf(
    session: ActiveSession,
    dictIndex: number | undefined,
    className: string,
    selector: string,
    isMeta: boolean,
  ): string | undefined {
    try {
      const above = queries.hierarchyImplementorsOf(
        session,
        dictIndex ?? 1,
        className,
        selector,
        isMeta,
        'up',
      );
      return above[0]?.className;
    } catch {
      return undefined;
    }
  }

  // Run a reference scan over every environment, or report why it could not answer. A scan
  // that fails is NOT the same as a scan that found nothing: safe delete confirms in that
  // case rather than deleting unasked, so the reason travels with the (empty) result.
  //
  // `truncated` says the SCAN came back full, and is the only honest source for that. It has
  // to be observed here, on the raw per-environment rows, because it stops being visible
  // afterwards: callers drop references that go away with the target (a self-send, a doomed
  // subclass), so a capped scan of 500 can arrive at the dialog as 499 and no longer look
  // capped, and deduping across environments can shrink it further. Re-deriving it downstream
  // from the surviving count answers "no" for a list that really was cut off — precisely the
  // overconfident number this guard exists to avoid. It is per environment because the cap is
  // applied per query: one environment coming back full means rows were dropped, whatever the
  // others returned, and several environments summing past the cap without any one of them
  // reaching it means nothing was dropped at all.
  //
  // Each environment is its own non-blocking query, asked in turn, so the editor stays responsive
  // and the notification's Cancel works. A cancel answers undefined, which the caller takes as
  // "don't delete": it is neither "nothing found" nor a failure to confirm past. Once the editor
  // is free the Explorer can move on during the scan, so callers capture their target before it.
  private async scanReferences(
    title: string,
    scan: (
      environmentId: number,
      token: vscode.CancellationToken,
    ) => Promise<queries.MethodSearchResult[]>,
    environments: readonly number[] = allEnvironments(),
  ): Promise<ReferenceScan | undefined> {
    return await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title,
        cancellable: true,
      },
      async (progress, token) => {
        let truncated = false;
        try {
          const found = await sweepEnvironmentsAsync(
            async (env) => {
              if (environments.length > 1) progress.report({ message: `environment ${env}` });
              const rows = await scan(env, token);
              if (rows.length >= METHOD_SEARCH_RESULT_LIMIT) truncated = true;
              return rows;
            },
            token,
            environments,
          );
          if (token.isCancellationRequested) return undefined;
          return { references: dedupeMethodResults(found), truncated };
        } catch (e: unknown) {
          // A Stop from elsewhere (the busy notice, say) is the user's wish too.
          if (token.isCancellationRequested || e instanceof NbCancelledError) return undefined;
          return {
            references: [],
            scanFailed: e instanceof Error ? e.message : String(e),
            truncated: false,
          };
        }
      },
    );
  }

  // A removal waits its turn behind the one before it, and a repeat click on one waiting is
  // dropped. Its checks before the search are blocking reads, and a read the user queued while
  // browsing can hold the session when its turn comes, so it starts once that read ends (see
  // whenFreeForRemoval).
  private async removeOnceInTurn(
    key: string,
    session: ActiveSession,
    what: RemovalNotice,
    removal: () => Promise<void>,
  ): Promise<void> {
    // Per session: the same method can be removed in two sessions at once.
    await this.removalsUnderway.run(`${session.id}|${key}`, () =>
      this.removalsInTurn.run(async () => {
        // Wrapped, so that only a refusal before the removal starts reads as "not removed".
        const begun = await this.whenFreeForRemoval(session, () => ({ removal: removal() }));
        if (!begun) return;
        if (begun.started) await begun.value.removal;
        else announceNotRemoved(what);
      }),
    );
  }

  // The wait for Jasper's reads before a removal starts. While one holds the session the wait is
  // shown, with Cancel, so the click is seen to do something however long the read takes.
  // Answers undefined when the user cancels: nothing is removed, and nothing more is said.
  private async whenFreeForRemoval<T>(
    session: ActiveSession,
    start: () => T,
  ): Promise<Awaited<ReturnType<typeof whenSessionFreeOrRefused<T>>> | undefined> {
    if (!queuedReadHolds(session)) return await whenSessionFreeOrRefused(session, start);
    return await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Waiting for Jasper to finish reading from GemStone…',
        cancellable: true,
      },
      async (_progress, token) => {
        const stop = new AbortController();
        const cancelled = token.onCancellationRequested(() => stop.abort());
        try {
          return await whenSessionFreeOrRefused(session, start, stop.signal);
        } catch (e: unknown) {
          if (e instanceof NbCancelledError) return undefined;
          throw e;
        } finally {
          cancelled.dispose();
        }
      },
    );
  }

  // Where a method removal acts, taken when it is clicked: it can wait its turn behind another
  // removal, and the user can browse to another class or session meanwhile.
  private methodRemovalPlace(): MethodRemovalPlace | undefined {
    const session = this.session();
    const className = this.state.className;
    if (!session || className === undefined) return undefined;
    return { session, className, dictIndex: this.state.dictIndex, envLines: this.envLines };
  }

  // After a removal and its announcements, a read the user queued while browsing can hold the
  // session. The environment reread waits for it; refused by a run, the panes redraw from what
  // is known.
  private async reloadMethodsAfterRemoval(): Promise<void> {
    const session = this.session();
    if (!session) return this.reloadCurrentClassMethods();
    const reread = await whenSessionFreeOrRefused(session, () => this.reloadCurrentClassMethods());
    if (reread.started) return;
    this.methodProvider.refresh();
    this.hierarchyProvider.refresh();
    this.classProvider.refresh();
  }

  /** Whether the Explorer shows `className`, from `dict` when one is given (an index or a name). */
  private shows(className: string, dict: number | string | undefined): boolean {
    if (this.state.className !== className) return false;
    if (dict === undefined) return true;
    return typeof dict === 'number' ? this.state.dictIndex === dict : this.state.dictName === dict;
  }

  // The panes after a removal from `className`. A user who browsed away from it during the
  // search is not pulled back: only what the Explorer remembers of the class is dropped. Answers
  // false when the user browsed away.
  private async refreshAfterRemovalFrom(
    className: string,
    dict: number | string | undefined,
    shownBefore: boolean,
  ): Promise<boolean> {
    if (shownBefore && !this.shows(className, dict)) {
      this.forgetClassRows();
      this.classProvider.refresh();
      return false;
    }
    // Without the dictionary: given one the Explorer isn't on, it would go there.
    await this.refreshAfterClassReshape(className);
    return true;
  }

  // Remove one method from its class (the row's 🗑 button, or Remove… on a one-row
  // selection). Guarded by a sender scan: a
  // selector nothing sends goes without a question and is announced afterwards, while one
  // that still has senders raises a confirmation naming them (see safeDelete.ts). Nothing
  // is committed either way (the user commits explicitly, same as every other Explorer
  // edit). After removal the class's method set changed, so re-cascade the method panes.
  async removeMethod(node: MethodItem): Promise<void> {
    const where = this.methodRemovalPlace();
    if (!where) return;
    const { className, dictIndex } = where;
    await this.removeOnceInTurn(
      `method|${dictIndex}|${className}|${node.isMeta}|${node.info.selector}`,
      where.session,
      { kind: 'method', label: `#${node.info.selector} from ${sideOf(className, node)}` },
      () => this.removeMethodNow(node, where),
    );
  }

  private async removeMethodNow(node: MethodItem, where: MethodRemovalPlace): Promise<void> {
    const { session, className } = where;
    const selector = node.info.selector;
    const side = sideOf(className, node);

    // Kernel/system classes can't be modified in this repository, so a removal
    // there can only fail. Guard before prompting (mirrors createNewMethod's
    // canClassBeWritten check) rather than popping a modal that leads nowhere.
    if (!queries.canClassBeWritten(session, className, where.dictIndex)) {
      void vscode.window.showWarningMessage(`${className} cannot be modified in this repository.`);
      return;
    }

    const { inheritedFrom, alsoIn } = this.methodRemovalCheck(session, where, node);
    const scan = await this.survivingSenders(session, where, inheritedFrom ? [] : [node], [node]);
    if (!scan) return;
    const target: SafeDeleteTarget = {
      kind: 'method',
      label: `#${selector} from ${side}`,
      references: scan.references,
      scanFailed: scan.scanFailed,
      truncated: scan.truncated,
      // Says what actually happens to the senders, rather than the untrue "nothing
      // referenced it" the plain silent path would report.
      silentNote: inheritedFrom
        ? `senders now resolve to ${inheritedFrom} >> #${selector}`
        : undefined,
    };

    // One row in the pane can stand for the same selector in several environments, and only
    // the environment-0 one is removed. Say which are left, on the confirmation and on the
    // notification alike — a removal that silently leaves an implementation standing is the
    // kind of thing you find out about much later.
    if (alsoIn.length > 0) {
      const envList = alsoIn.map((e) => `environment ${e}`).join(', ');
      const stays = `${side} also implements #${selector} in ${envList}; only the environment ${EXPLORER_METHOD_ENVIRONMENT} method is removed.`;
      target.note = target.note ? `${target.note}\n\n${stays}` : stays;
      target.silentNote = target.silentNote
        ? `${target.silentNote}; ${side} still implements it in ${envList}`
        : `${side} still implements it in ${envList}`;
    }

    const decision = await decideSafeDelete(session.id, target);
    if (decision === 'cancelled') return;

    // deleteMethod reports failure two ways: a non-"Deleted:" status string
    // (class/selector not found) or a raised error (e.g. removeSelector: on an
    // unwritable class). Surface either — otherwise the pane just redraws with
    // the method still present and the user thinks the click didn't register.
    // Snapshot before removing: the source only exists until the removal lands, so undo
    // has to capture it here (#434). A capture that fails just means no undo.
    let recording: ReturnType<typeof beginMethodDeletion>;
    let result: string;
    try {
      const written = await whenSessionFreeOrRefused(session, () => {
        recording = beginMethodDeletion(session, {
          dict: where.dictIndex,
          className,
          isMeta: node.isMeta,
          selector,
          environmentId: 0,
        });
        return queries.deleteMethod(session, className, node.isMeta, selector, where.dictIndex);
      });
      if (!written.started) {
        announceNotRemoved(target);
        return;
      }
      result = written.value;
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Remove method failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    if (!result.startsWith('Deleted:')) {
      void vscode.window.showErrorMessage(`Remove method failed: ${result}`);
      return;
    }
    // Record either way; ANNOUNCE only where safe-delete already did. A removal the user just
    // confirmed through a modal is deliberately quiet -- they were told what would happen and do
    // not need telling again -- so the notice that does appear is the silent one, and it carries
    // Undo rather than stacking a second message on top of it (#434).
    const undoEntry = recording?.commit();
    if (decision === 'silent') notifyUndoable(silentDeleteMessage(target), undoEntry);
    announceMethodsChanged();
    await this.reloadMethodsAfterRemoval();
  }

  // What removing `node` would leave behind, gathered before anyone is asked: the inherited
  // implementation that takes over, and the other environments still implementing the
  // selector. Shared by the single-row removal and the multi-row one so both judge a method
  // the same way. The surviving senders are survivingSenders' job.
  private methodRemovalCheck(
    session: ActiveSession,
    where: RemovalTarget,
    node: MethodItem,
  ): { inheritedFrom: string | undefined; alsoIn: number[] } {
    const selector = node.info.selector;
    return {
      // An override is the common case, and for it the sender scan is both expensive and
      // beside the point: if a superclass still implements the selector, every send that
      // resolved here simply resolves there instead and nothing is left calling into a hole.
      // Asking the hierarchy first is bounded by its depth, where the sender scan is a
      // whole-image walk that, for an ordinary selector like #printOn:, would list hundreds
      // of methods that were never going to break.
      //
      // The check is deliberately one-directional: finding an implementor above skips the
      // scan, but failing to find one only means we fall through and ask, so a hierarchy
      // probe that under-reports (it reads environment 0) costs a question, never a wrong
      // silent delete.
      inheritedFrom: this.superclassImplementorOf(
        session,
        where.dictIndex,
        where.className,
        selector,
        node.isMeta,
      ),
      alsoIn: this.otherEnvironmentsImplementing(where.envLines, node.isMeta, selector),
    };
  }

  // The senders of `scanned` that survive removing `removing`: one query for all of them, under
  // one progress notification, and one image walk however many there are, plus one for each
  // optimized selector (see `sendersOf`).
  // Nothing to scan answers nothing.
  //
  // Environment 0 only. The pane removes the environment-0 method (EXPLORER_METHOD_ENVIRONMENT),
  // and a send resolves in the environment it was compiled in -- a method compiled in
  // environment 1 that sends the selector gets doesNotUnderstand rather than reaching the
  // environment-0 method -- so no sender in another environment can be broken by the removal.
  //
  // A send from a method that is itself being removed goes away with it, so a recursive
  // method, or two removed methods sending each other, leave no surviving sender.
  private async survivingSenders(
    session: ActiveSession,
    where: RemovalTarget,
    scanned: MethodItem[],
    removing: MethodItem[],
  ): Promise<ReferenceScan | undefined> {
    if (scanned.length === 0) return { references: [], truncated: false };
    // One entry per distinct selector. A selection can hold both sides of the same name --
    // Array >> #size and Array class >> #size are two rows -- but `sendersOf:` asks who sends
    // the NAME, and which side a send lands on is decided at run time, so both sides have the
    // same answer, and one entry asks it.
    const selectors = [...new Set(scanned.map((n) => n.info.selector))];
    const title =
      selectors.length === 1
        ? `Finding senders of #${selectors[0]}…`
        : `Finding senders of ${selectors.length} methods…`;
    const scan = await this.scanReferences(
      title,
      (env, token) => queries.sendersOfAsync(session, selectors, env, token),
      [EXPLORER_METHOD_ENVIRONMENT],
    );
    if (!scan) return undefined;
    const goingToo = (r: queries.MethodSearchResult) =>
      r.className === where.className &&
      removing.some((n) => n.isMeta === r.isMeta && n.info.selector === r.selector);
    return { ...scan, references: scan.references.filter((r) => !goingToo(r)) };
  }

  // Remove every selected Methods-pane row as one action. Same rule as one row: when nothing
  // sends any of them they go without a question and ONE notice says so; when anything still
  // sends one, ONE confirmation names every method and every surviving sender across all of
  // them. A send from another method in the same removal is not a survivor. They are removed
  // in order, and a row that cannot be removed does not stop the ones after it: a removal
  // usually fails because the method is already gone (another session took it, or the row is
  // stale), which is a fact about that row alone, and a raised error is carried past the same
  // way. Stopping abandoned removals that would have succeeded. Whatever failed is named afterwards, in one message with what did go, and one
  // Undo restores what went. A selection of one is the single-row removal, wording and all.
  async removeMethods(nodes: MethodItem[]): Promise<void> {
    const seen = new Set<string>();
    const rows = nodes.filter((n) => {
      const key = `${n.isMeta}|${n.info.selector}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (rows.length === 0) return;
    if (rows.length === 1) return await this.removeMethod(rows[0]);
    const where = this.methodRemovalPlace();
    if (!where) return;
    const { className, dictIndex } = where;
    const selection = [...seen].sort().join(',');
    await this.removeOnceInTurn(
      `methods|${dictIndex}|${className}|${selection}`,
      where.session,
      { kind: `${rows.length} methods`, label: `from ${methodsBySide(className, rows)}` },
      () => this.removeMethodRows(rows, where),
    );
  }

  // `where` was taken at the click, and every row is judged against it: the user can move the
  // pane while the removal waits its turn and while it searches.
  private async removeMethodRows(rows: MethodItem[], where: MethodRemovalPlace): Promise<void> {
    const { session, className, dictIndex } = where;
    if (!queries.canClassBeWritten(session, className, dictIndex)) {
      void vscode.window.showWarningMessage(`${className} cannot be modified in this repository.`);
      return;
    }

    const checks = rows.map((node) => ({ node, ...this.methodRemovalCheck(session, where, node) }));
    // An override skips the sender scan (see methodRemovalCheck), so it was never searched
    // for senders. "Nothing referenced ..." is a claim about a search, so it names only the
    // methods a scan actually ran for: "them" when that is all of them, the methods named by
    // side when it is some, and nothing at all when none were scanned -- otherwise the notice
    // would deny an override had senders in the same breath as saying where they now resolve.
    // By side, because a selection can hold the same selector on both sides of a class, and a
    // bare list of selectors would name it twice with nothing to tell the two apart.
    const scanned = checks.filter((c) => c.inheritedFrom === undefined).map((c) => c.node);
    const scan = await this.survivingSenders(session, where, scanned, rows);
    if (!scan) return;

    const notes: string[] = [];
    const silentNotes: string[] = [];
    for (const { node, inheritedFrom, alsoIn } of checks) {
      const selector = node.info.selector;
      if (inheritedFrom) {
        const resolve = `senders of #${selector} now resolve to ${inheritedFrom} >> #${selector}`;
        notes.push(`${resolve[0].toUpperCase()}${resolve.slice(1)}.`);
        silentNotes.push(resolve);
      }
      if (alsoIn.length > 0) {
        const envList = alsoIn.map((e) => `environment ${e}`).join(', ');
        notes.push(
          `${sideOf(className, node)} also implements #${selector} in ${envList}; only the environment ${EXPLORER_METHOD_ENVIRONMENT} method is removed.`,
        );
        silentNotes.push(`${sideOf(className, node)} still implements #${selector} in ${envList}`);
      }
    }

    const unreferenced =
      scanned.length === 0
        ? []
        : [
            `nothing referenced ${scanned.length === rows.length ? 'them' : methodsBySide(className, scanned)}`,
          ];
    const target: SafeDeleteTarget = {
      kind: `${rows.length} methods`,
      label: `from ${methodsBySide(className, rows)}`,
      references: scan.references,
      scanFailed: scan.scanFailed,
      truncated: scan.truncated,
      note: notes.length > 0 ? notes.join('\n\n') : undefined,
      silentNote: [...unreferenced, ...silentNotes].join('; ') || undefined,
    };
    const decision = await decideSafeDelete(session.id, target);
    if (decision === 'cancelled') return;

    // Captured after the answer, so a refused removal costs no round trip, and before any
    // removal, since the source only exists until the removal lands.
    const slots = rows.map((n) => ({
      dict: dictIndex,
      className,
      isMeta: n.isMeta,
      selector: n.info.selector,
      environmentId: 0,
    }));
    let recording: ReturnType<typeof beginMethodDeletions>;
    const removed: typeof slots = [];
    const failures: string[] = [];
    const written = await whenSessionFreeOrRefused(session, () => {
      recording = beginMethodDeletions(session, slots, className);
      runWithAutoCommitDeferredSync(
        session,
        'method remove',
        () => {
          for (const [i, node] of rows.entries()) {
            let result: string;
            try {
              result = queries.deleteMethod(
                session,
                className,
                node.isMeta,
                node.info.selector,
                dictIndex,
              );
            } catch (e) {
              result = e instanceof Error ? e.message : String(e);
            }
            if (!result.startsWith('Deleted:')) {
              failures.push(`#${node.info.selector} from ${sideOf(className, node)}: ${result}`);
              continue;
            }
            removed.push(slots[i]);
          }
        },
        () => failures.length === 0,
      );
    });
    if (!written.started) {
      announceNotRemoved(target);
      return;
    }
    const undoEntry = recording?.commit(removed);
    if (failures.length > 0) {
      const done = removed.map((sl) => `#${sl.selector}`);
      notifyUndoableFailure(
        `Remove methods — not removed: ${failures.join('; ')}. ` +
          `Removed: ${done.length > 0 ? done.join(', ') : 'none'}.` +
          (done.length > 0 ? heldBackNote(session.id) : ''),
        undoEntry,
      );
    } else if (decision === 'silent') notifyUndoable(silentDeleteMessage(target), undoEntry);
    if (removed.length > 0) announceMethodsChanged();
    await this.reloadMethodsAfterRemoval();
  }

  // ── Find Class ────────────────────────────────────────────────────────────

  // Show a type-to-filter list of every class (the same UX as the old System
  // Browser "Find Class…"), then cascade the new panes to the chosen class:
  // select its dictionary and class-category, reveal the class row, and open its
  // definition. An explicit `name` arg (programmatic callers) skips the picker.
  //
  // `dictName` narrows a named lookup to one dictionary, for a caller that has
  // already resolved which dictionary owns the class it means — the Inspector's
  // Browse Class and the debugger's Browse both do. Without it a class name
  // shadowed across dictionaries resolves to whichever entry comes first, which
  // can be the wrong class of the same name.
  //
  // A dictionary holding no class of that name is still fallen back on rather
  // than refused — landing on the class beats landing on nothing, and the
  // dictionary may simply be stale — but the fallback SAYS SO, naming the
  // dictionary it landed in instead. Both callers resolve the dictionary from
  // the live stone a call earlier, so a miss is as likely a disagreement as
  // staleness, and the fallback lands on precisely the wrong-class-of-the-same-
  // name this parameter exists to prevent: silently, on the class the user is
  // least equipped to notice is wrong. Only a name in NO dictionary is refused.
  //
  // `method` lands on one of the class's methods rather than on the class: its
  // row is selected and its source opened. That's what Browse from a debugger
  // frame wants — the method that is actually running.
  async findClass(
    name?: string,
    sessionId?: number,
    dictName?: string,
    method?: { selector: string; isMeta: boolean },
  ): Promise<void> {
    // Resolve rather than require a pre-selected session: if one session is
    // logged in it's chosen automatically (a bare getSelectedSession() no-ops).
    // An explicit sessionId (GemStone Search) pins the reveal to the result's own session.
    const session = await this.resolveSessionFor(sessionId);
    if (!session) return;

    const entries = await this.classesToFind(session, name?.trim(), dictName);
    // The lookup yields, so the user may have switched sessions meanwhile.
    if (!entries || this.session() !== session) return;

    let chosen: queries.ClassNameEntry | undefined;
    if (name && name.trim()) {
      const trimmed = name.trim();
      const lower = trimmed.toLowerCase();
      const matchIn = (pool: queries.ClassNameEntry[]) =>
        pool.find((e) => e.className === trimmed) ??
        pool.find((e) => e.className.toLowerCase() === lower);
      // The named dictionary first, and ONLY it: a pool that falls back to every
      // class whenever the dictionary contributes none conflates "no such
      // dictionary" with "not in that dictionary", and the second is the case
      // that happens — a dictionary full of classes that doesn't hold this one.
      chosen = dictName
        ? matchIn(entries.filter((e) => e.dictName === dictName))
        : matchIn(entries);
      if (!chosen && dictName) {
        chosen = matchIn(entries);
        if (chosen) {
          void vscode.window.showWarningMessage(
            `No class "${trimmed}" in ${dictName}; showing the one in ${chosen.dictName} instead — ` +
              'it may not be the one you meant.',
          );
        }
      }
      if (!chosen) {
        void vscode.window.showWarningMessage(`No class matching "${trimmed}".`);
        return;
      }
    } else {
      // Live-filtered picker over all classes; description = dictionary name.
      const picked = await vscode.window.showQuickPick(
        entries.map((e) => ({ label: e.className, description: e.dictName, entry: e })),
        { placeHolder: 'Type to find a class…', matchOnDescription: true },
      );
      if (!picked) return;
      chosen = picked.entry;
    }
    // A class was resolved, so this jump is going to land: show the Explorer
    // before cascading, and wait for it to have rendered. Not earlier — a name
    // that matches nothing warns and returns, and stealing the sidebar to show
    // the user nothing is worse than leaving it where it was. The wait matters
    // as much here as in revealDocument: without it every reveal in the cascade
    // is skipped, and the Browse is left to reapplyPaneHighlight's catch-up once
    // the panes appear, instead of landing with the jump.
    await this.showExplorerAndWait();
    await this.revealClass(chosen.dictName, chosen.dictIndex, chosen.className, {
      revealMethod: method,
    });
    if (!method) return;
    // revealClass leaves state untouched when its queries fail (it warns itself);
    // reading the method list then would read the PREVIOUS class's selectors.
    if (this.state.className !== chosen.className) return;
    if (!(await this.openRevealedMethodSource(method.isMeta, method.selector))) {
      void vscode.window.showWarningMessage(
        `${chosen.className} does not implement ${method.isMeta ? 'class method ' : ''}#${method.selector}.`,
      );
    }
  }

  // The classes Find Class chooses among. A name is usually exact (Browse, a GemStone Search
  // result), so that class alone is asked for; every class name is read only for the picker, a
  // case-insensitive match, or an exact name missing from the dictionary asked for. Undefined
  // when a read didn't finish; that has already been reported.
  private async classesToFind(
    session: ActiveSession,
    name: string | undefined,
    dictName: string | undefined,
  ): Promise<queries.ClassNameEntry[] | undefined> {
    if (name) {
      let exact: queries.ClassNameEntry[];
      try {
        exact = await queries.getClassNameEntriesForAsync(session, name);
      } catch (e) {
        if (queries.isQuietEnding(e)) return undefined;
        // A failed exact lookup falls back to the full list, which reports its own failure.
        exact = [];
      }
      if (exact.some((e) => !dictName || e.dictName === dictName)) return exact;
    }
    return await loadAllClassNames(session);
  }

  /** Reveal+select a method row by class + selector, resolving the class across the whole symbol
   *  list. Used after an UNDO that restored a method (#434): putting a method back and leaving the
   *  Explorer pointed elsewhere makes the user hunt for what just happened. Best-effort — an
   *  unresolvable class or selector simply leaves the panes as they are.
   *
   *  `dict` is the recorded slot's dictionary — a 1-based symbol-list index when the recording site
   *  knew one, the dictionary's NAME when it did not — and it matters because a class name is not
   *  unique in a session. Undo a save on `Account>>#balance` in dictionary 4 and, with `Account`
   *  also bound in dictionary 1, first-match would cascade the panes to the class where nothing
   *  happened while the method that came back sits elsewhere. The same hazard
   *  `closeEditorsForRemovedMethods` guards with `sameDictionary`. First match is the fallback,
   *  for a caller that has no dictionary or one that resolves to nothing on the live list. */
  async revealMethodByName(
    className: string,
    selector: string,
    isMeta: boolean,
    dict?: number | string,
  ): Promise<void> {
    const session = this.session();
    if (!session) return;
    let named: queries.ClassNameEntry[];
    try {
      named = await queries.getClassNameEntriesForAsync(session, className);
    } catch {
      return;
    }
    // The lookup yields, so the user may have switched sessions meanwhile.
    if (named.length === 0 || this.session() !== session) return;
    const inDict =
      dict === undefined
        ? undefined
        : named.find((e) =>
            typeof dict === 'number' ? e.dictIndex === dict : e.dictName === dict,
          );
    const chosen = inDict ?? named[0];
    await this.revealClass(chosen.dictName, chosen.dictIndex, chosen.className, {
      revealMethod: { selector, isMeta },
    });
  }

  /** Open a refactoring the Jasper Assistant asked for, as the Explorer's own command opens it,
   *  with the assistant's choices filled in. Settles when the user has applied or left it. */
  async refactorForAssistant(r: AssistantRefactoring): Promise<void> {
    const { className, dictName, dictIndex } = r.target;
    switch (r.kind) {
      case 'renameMethod': {
        await this.renameMethodNamed(className, r.selector, r.isMeta, dictIndex, dictName, {
          parts: selectorParts(r.newSelector),
          scope: r.scope,
          note: suggestionNote(r.scope, r.why, 'name'),
        });
        return;
      }
      case 'renameInstVar':
        await this.renameInstVarNamed(className, r.name, dictIndex, r.newName);
        return;
      case 'renameClassVar':
        await this.renameClassVarNamed(className, r.name, dictIndex, r.newName);
        return;
      case 'addInstVar':
        await this.addInstVarNamed(className, dictIndex, {
          name: r.name,
          accessors: r.accessors,
        });
        return;
      case 'removeInstVar':
        await this.removeInstVarNamed(className, r.name, dictIndex, true);
        return;
      case 'extractSuperclass': {
        const session = this.session();
        if (!session) return;
        const outcome = await extractSuperclassCommand(
          { session, className, dict: dictIndex },
          { newName: r.newName, siblings: r.siblings, hoist: r.hoist },
        );
        if (outcome) await this.afterNewClass(outcome.newClass);
        return;
      }
      case 'splitClass': {
        const session = this.session();
        if (!session) return;
        const outcome = await splitClassCommand(
          { session, className, dict: dictIndex },
          { newName: r.newName, instVars: r.instVars },
        );
        if (outcome) await this.afterNewClass(outcome.newClass);
        return;
      }
      case 'renameClass':
        await this.renameClassNamed(className, dictIndex, {
          newName: r.newName,
          scope: r.scope,
          note: suggestionNote(r.scope, r.why, 'name'),
        });
        return;
      case 'changeSignature': {
        const session = this.session();
        if (!session) return;
        await beginChangeSignature(
          { className, selector: r.selector, isMeta: r.isMeta, dictIndex, dictName },
          { session, onApplied: (o, n) => this.refreshAfterSignatureChange(o, n) },
          { rows: r.rows, scope: r.scope, note: suggestionNote(r.scope, r.why, 'signature') },
        );
        return;
      }
      case 'pushMethods':
        await this.pushMethodsNamed(
          className,
          r.selectors,
          r.isMeta,
          r.direction,
          dictName,
          dictIndex,
        );
        return;
      case 'moveInstVar':
        await this.moveInstVarTo(className, r.name, r.direction, r.destinations, dictIndex);
        return;
      case 'moveMethods': {
        const session = this.session();
        if (!session) return;
        const payloads = r.selectors.map((selector) => ({
          selector,
          isMeta: r.isMeta,
          category: '',
          className,
          dictName,
          dictIndex,
        }));
        const flipSide =
          r.destination.className === className && r.destination.dictIndex === dictIndex;
        await this.runMoveToClass(
          session,
          payloads,
          r.destination.className,
          r.destination.dictName,
          r.destination.dictIndex,
          flipSide,
        );
        return;
      }
    }
  }

  /** Take the user to a class the Jasper Assistant names (typically one it just created): expand
   *  the Dictionaries, Class Categories, Classes and Methods panes, land on the class in its own
   *  category, and open its definition. Answers an error message, or undefined on success.
   *
   *  The deliberate exception to the cascade rule (revealCascade): the user asked the assistant to
   *  show them the class, so opening the panes is the point, as in revealCategoryByPath. */
  async showClassForAssistant(className: string, dictName?: string): Promise<string | undefined> {
    const session = this.session();
    if (!session) return 'No GemStone session is selected.';
    let named: queries.ClassNameEntry[];
    try {
      named = (await queries.getClassNameEntriesForAsync(session, className)).filter(
        (e) => !dictName || e.dictName === dictName,
      );
    } catch (e) {
      // Busy or stopped: say so as an answer, as for a class that isn't there.
      if (queries.isQuietEnding(e)) return messageOf(e);
      throw e;
    }
    if (this.session() !== session) return 'The selected GemStone session changed.';
    if (named.length === 0) {
      return dictName ? `No class ${className} in ${dictName}.` : `No class named ${className}.`;
    }
    const chosen = named[0];
    await this.showExplorerAndWait();
    for (const viewId of [VIEW_DICTS, VIEW_CATEGORIES, VIEW_CLASSES, VIEW_METHODS]) {
      try {
        await vscode.commands.executeCommand(`${viewId}.focus`);
      } catch {
        /* a host without that view: reveal what can be revealed */
      }
    }
    await this.revealClass(chosen.dictName, chosen.dictIndex, chosen.className, {
      selectOwnCategory: true,
    });
    if (this.state.className !== chosen.className) {
      return `Could not open ${className}; see the warning in Jasper.`;
    }
    await this.openDefinitionFor(chosen.className, chosen.dictName, chosen.dictIndex, true);
    return undefined;
  }

  // Reveal+select a dictionary row by name in the Dictionaries pane (used by GemStone
  // Search). Resolves the 1-based symbol-list index from the live list, cascades
  // the panes to that dictionary, and highlights its row. Warns on an unknown name.
  async revealDictionaryByName(name: string, sessionId?: number): Promise<void> {
    const since = this.commandStart();
    const session = await this.resolveSessionFor(sessionId);
    if (!session) return;
    let item: DictItem | undefined;
    const outcome = await this.selectDictChosen(
      (names) => {
        const idx = names.indexOf(name);
        return (item = idx < 0 ? undefined : new DictItem(name, idx + 1));
      },
      { since },
    );
    if (outcome === 'missing')
      void vscode.window.showWarningMessage(`No dictionary matching "${name}".`);
    if (outcome !== 'selected' || !item) return;
    // Deliberately NOT a cascade (revealCascade): asking GemStone Search to take
    // you to a dictionary is asking to see it, so this one opens its pane, exactly
    // as the category jump below does.
    try {
      await this.views?.dict.reveal(item, { select: true, focus: true });
    } catch (e) {
      // No longer swallowed silently: log it so a future failure is diagnosable from the GCI log
      // (mirrors the category-reveal path below).
      logWarning(
        `GemStone Search dictionary reveal failed for ${name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // Reveal+select a class-category node by path in the Categories pane (used by GemStone Search). Selects
  // the home dictionary first (so its categories load + the classes pane filters to the category),
  // then selects and reveals the category node itself.
  async revealCategoryByPath(
    dictName: string,
    categoryPath: string,
    sessionId?: number,
    // The dictionary's SymbolList position when the caller has it (a GemStone Search result
    // does): two dictionaries can share a name, and the name alone finds the first (#396).
    dictIndex?: number,
  ): Promise<void> {
    const since = this.commandStart();
    const session = await this.resolveSessionFor(sessionId);
    if (!session) return;
    let item: DictItem | undefined;
    const outcome = await this.selectDictChosen(
      (names) => {
        const idx = resolveDictionaryIndex(names, dictName, dictIndex);
        return (item = idx <= 0 ? undefined : new DictItem(dictName, idx));
      },
      { since },
    );
    if (outcome === 'missing')
      void vscode.window.showWarningMessage(`No dictionary matching "${dictName}".`);
    if (outcome !== 'selected' || !item) return;

    // Check the category actually exists in this dictionary's loaded forest BEFORE mutating the
    // category/classes panes. The selection above has just loaded classCategoryEntries, so
    // allCategoryPaths() is valid here. Note the dictionary selection above has ALREADY been applied
    // and is meant to stick — landing on the home dictionary is still useful. Doing the check first
    // means a missing category leaves only the category/classes panes untouched instead of scrolling
    // them to a node that isn't there — the jump would otherwise silently appear to do nothing (the
    // reported "strange spot").
    if (
      !this.allCategoryPaths().some((p) => p === categoryPath || p.startsWith(`${categoryPath}-`))
    ) {
      void vscode.window.showWarningMessage(
        `Category "${categoryPath}" was not found in ${dictName}.`,
      );
      return;
    }

    const segment = categoryPath.split('-').pop() ?? categoryPath;
    const catItem = new ClassCategoryItem(segment, categoryPath, false);
    this.selectClassCategory(catItem);

    // Surface the Class Categories view FIRST. When it lives in a collapsed/hidden sidebar,
    // TreeView.reveal() can no-op — which is exactly how a GemStone Search category jump looked like it landed
    // nowhere (a flat dictionary reveal is less sensitive, so dictionary jumps still worked). Focusing
    // the view makes the subsequent nested reveal land on the real node.
    // This is the deliberate exception to the cascade rule (revealCascade), not the
    // house pattern: asking Search to take you to a category is asking to see it,
    // so opening the pane is the whole point rather than a side effect.
    try {
      await vscode.commands.executeCommand('gemstoneExplorerCategories.focus');
    } catch {
      /* the view id may be absent in some hosts — fall through to the best-effort reveal */
    }
    try {
      await this.views?.dict.reveal(item, { select: true });
      await this.views?.category.reveal(catItem, { select: true, focus: true, expand: true });
    } catch (e) {
      // No longer swallowed silently: log it so a future failure is diagnosable from the GCI log.
      logWarning(
        `GemStone Search category reveal failed for ${dictName}/${categoryPath}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // ── Go Back / Go Forward ────────────────────────────────────────────────────

  // Repaint the Actions & Navigation pane and re-gate the Back/Forward buttons whenever the
  // chain or the cursor moves. Also called once at registration to seed both.
  syncNavigationState(): void {
    const mode = this.trailLabelMode();
    const here = this.history.shown();
    const hereKey = here && landingKey(here);
    // The Undo button names the change it would reverse, which is why the pane took over
    // from the status-bar item: a contributed menu entry's title is fixed text, but this
    // tooltip is written per state. The chord is spelled out because the button is no longer
    // beside a label that could carry it.
    const undoEntry = peekUndoEntry(this.session()?.id);
    this.navigation?.setState({
      back: this.history.canGoBack(),
      forward: this.history.canGoForward(),
      clear: !this.history.isEmpty(),
      undo: undoEntry !== undefined,
      undoLabel: undoEntry
        ? `${undoVerb(undoEntry)}: ${undoEntry.label} (Ctrl+K U)`
        : 'Nothing to undo yet (Ctrl+K U)',
      mode,
      location: here && landingPath(here),
      // The trail lists methods only. A dictionary, class category or class you
      // clicked through is still in the chain — Recent Locations shows all of it —
      // but it belongs in the pinned line above, not in a row of its own, or
      // flipping between two dictionaries would fill the trail with them.
      //
      // A row's index is its position in the CHAIN, which is what a click on it
      // names; the coarse landings the filter drops leave gaps in those indices.
      trail: this.history
        .entries()
        .map((landing, index) => ({ landing, index }))
        .filter(({ landing }) => isMethodLanding(landing))
        .map(({ landing, index }) => ({
          index,
          label: landingLabel(landing, mode),
          context: landingContext(landing, mode),
          current: landingKey(landing) === hereKey,
        })),
    });
    // Back and Forward are deliberately NOT gated by a context key. They are bound
    // to VS Code's own Go Back / Go Forward keys wherever the Explorer or a
    // gemstone:// editor has focus, and a disabled command swallows its keystroke
    // instead of letting the default binding through — which would make those keys
    // dead the moment the GemStone trail ran out. They stay enabled and hand the
    // press on (see the history's passThrough). The pane's own arrows still dim at
    // the ends of the chain, which is what says the GemStone trail stops here.
    void vscode.commands.executeCommand(
      'setContext',
      'gemstone.hasNavigationHistory',
      !this.history.isEmpty(),
    );
  }

  /**
   * How the trail names its rows. Persisted as a setting rather than session
   * state, so a preference about how a list reads survives a reload — and can be
   * found in Settings, not only on the button.
   */
  trailLabelMode(): TrailLabelMode {
    return vscode.workspace
      .getConfiguration('gemstone')
      .get<boolean>('explorer.navigationSelectorsOnly', false)
      ? 'selectors'
      : 'full';
  }

  /** Write the label-mode setting; the config listener redraws the pane. */
  async setTrailLabelMode(mode: TrailLabelMode): Promise<void> {
    await vscode.workspace
      .getConfiguration('gemstone')
      .update(
        'explorer.navigationSelectorsOnly',
        mode === 'selectors',
        vscode.ConfigurationTarget.Global,
      );
  }

  setNavigationView(view: NavigationViewProvider): void {
    this.navigation = view;
    this.syncNavigationState();
  }

  /**
   * The WHOLE chain as a quick pick, newest first — every dictionary, class
   * category, class and method the Explorer has landed on, not just the methods
   * the pane's trail lists. This is the one place the coarser landings are
   * reachable, so each row spells its coordinate out in full rather than leaning
   * on a context column the way the narrow pane does.
   */
  async showHistory(): Promise<void> {
    const visited = this.history.entries();
    if (visited.length === 0) {
      void vscode.window.showInformationMessage(
        'No GemStone Explorer locations visited yet in this session.',
      );
      return;
    }
    const here = this.history.shown();
    const hereKey = here && landingKey(here);
    // Oldest first in the chain, newest first in the picker. One row per place, so
    // it can hold no repeats.
    const items = visited
      .map((landing, index) => ({
        label: landingLabel(landing),
        description:
          landingKey(landing) === hereKey
            ? `${landingPath(landing)} — current`
            : landingPath(landing),
        index,
      }))
      .reverse();
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Recent locations in the GemStone Explorer',
    });
    if (picked) await this.history.goToIndex(picked.index);
  }

  /**
   * Forget the selected session's trail. Other sessions keep theirs — the chains
   * are per session — and a logout clears its own without anyone pressing this.
   */
  clearHistory(): void {
    if (this.history.isEmpty()) return;
    this.history.clear();
  }

  /**
   * Note where the panes have just landed, so Go Back can return here.
   *
   * The coordinate is read off `state`; the method half is passed in, because the
   * reveal/open paths know the selector before `state` does (and `state` only ever
   * holds the last method *opened*, not the row revealed). Repeats, and the coarser
   * intermediate landings of a cascade, are dropped by the history itself.
   *
   * Landings reached because an EDITOR gained focus — VS Code's own Back/Forward,
   * a click on a tab — are flagged, so the history can recognise the native
   * history walking the chain we are on and move the cursor with it instead of
   * appending a duplicate entry.
   */
  private recordLanding(method?: { selector: string; isMeta: boolean }): void {
    this.landingRecorder(method)();
  }

  // Takes the landing the panes are on now, and answers a way to record it later. The
  // later record is skipped once the panes have left that class: the trail must follow
  // the panes.
  private landingRecorder(method?: { selector: string; isMeta: boolean }): () => void {
    const session = this.session();
    const { dictName, dictIndex, classCategory, className } = this.state;
    // Until the panes have a dictionary index there is no dictionary landed on to record.
    if (!session || dictName === undefined || dictIndex === undefined) return () => {};
    const landing = {
      sessionId: session.id,
      dictName,
      dictIndex,
      classCategory,
      className,
      selector: method?.selector,
      isMeta: method?.isMeta,
    };
    const options = { fromEditor: this.syncingToEditor };
    return () => {
      const now = this.state;
      const stillHere =
        this.session()?.id === session.id &&
        now.dictIndex === dictIndex &&
        now.classCategory === classCategory &&
        now.className === className;
      if (stillHere) this.history.record(landing, options);
    };
  }

  /**
   * Put the panes back on a recorded landing, recomputing it against the live
   * stone rather than trusting the coordinate: the recorded dictionary index is kept
   * only while the dictionary there still has the recorded name, and is otherwise
   * re-resolved from the name (a commit elsewhere can shift every index); the class
   * and selector have to still be there.
   *
   * Answers false when the landing no longer resolves, which drops it from the
   * chain so a second press tries the one before it. A landing whose class is
   * still there but whose method is gone still moves the panes to that class —
   * better than refusing to move at all — reports the method missing, and answers
   * with that class as the coordinate it reached, so the chain records the place
   * the panes are on rather than the method that has gone.
   */
  private async goToLanding(
    landing: ExplorerLanding,
  ): Promise<boolean | ExplorerLanding | 'refused'> {
    const session = this.session();
    if (!session || session.id !== landing.sessionId) {
      // Deliberately does NOT reconnect or switch sessions behind the user's back.
      void vscode.window.showInformationMessage(
        `Skipping ${landingLabel(landing)} — it was visited in a GemStone session that is no longer selected.`,
      );
      return false;
    }
    // The history has already made this the newest jump; take back the rest.
    this.clicksMade++;
    this.pendingClick = undefined;
    this.methodOpening?.withdraw.cancel();
    this.withdrawWaitingLanding();
    const waiting = clickWait(NAVIGATION_VIEW_ID, this.landingWithdraw.token, session);
    try {
      // The jump's first read, of the dictionary names, blocks, so nothing must take the
      // session between the check and it; a read waiting beside this one can, as the run
      // ends, so look again.
      while (runHolds(session))
        await queries.waitForRunToEnd(session, waiting.wait, { untilFree: true });
    } catch {
      return 'refused';
    } finally {
      waiting.done();
    }
    // The user may have switched sessions while it waited.
    if (this.session()?.id !== landing.sessionId) return 'refused';
    this.jumpsLanding++;
    try {
      return await this.landOn(landing, session);
    } finally {
      this.jumpsLanding--;
    }
  }

  // The rest of goToLanding, once nothing holds the session.
  private async landOn(
    landing: ExplorerLanding,
    session: ActiveSession,
  ): Promise<boolean | ExplorerLanding | 'refused'> {
    let dictIndex: number;
    try {
      dictIndex = resolveDictionaryIndex(
        queries.getDictionaryNames(session),
        landing.dictName,
        landing.dictIndex,
      );
    } catch (e) {
      // Not proof the place is gone, so the entry stays; a busy session gave its own notice.
      if (!queries.isBusyRefusal(e))
        void vscode.window.showWarningMessage(
          `Couldn't go to ${landingLabel(landing)}: ${e instanceof Error ? e.message : String(e)}`,
        );
      return 'refused';
    }
    if (dictIndex <= 0) {
      void vscode.window.showWarningMessage(
        `Skipping ${landingLabel(landing)} — dictionary ${landing.dictName} is no longer in the symbol list.`,
      );
      return false;
    }

    if (landing.className === undefined) {
      // Not proof the place is gone, so the entry stays.
      const item = new DictItem(landing.dictName, dictIndex);
      if (!(await this.selectDict(item, { withdraw: this.landingWithdraw.token })))
        return 'refused';
      // Highlight only -- the panes are already correct from state, and Go
      // Back/Forward is not a request to be shown a pane. Cascade, so a closed
      // pane stays closed; see revealCascade.
      await this.revealCascade(this.views?.dict, new DictItem(landing.dictName, dictIndex));
      if (landing.classCategory !== undefined) {
        const path = landing.classCategory;
        const segment = path.split('-').pop() ?? path;
        const item = new ClassCategoryItem(segment, path, false);
        this.selectClassCategory(item);
        await this.revealCascade(this.views?.category, item, { select: true, expand: true });
      }
      return true;
    }

    const revealMethod =
      landing.selector !== undefined
        ? { selector: landing.selector, isMeta: landing.isMeta === true }
        : undefined;
    const revealed = await this.revealClass(landing.dictName, dictIndex, landing.className, {
      revealMethod,
      withdraw: this.landingWithdraw.token,
    });
    if (revealed === 'refused') return 'refused';
    // revealClass leaves state untouched when its queries fail (it warns itself).
    if (this.state.className !== landing.className) return false;
    if (!revealMethod) return true;

    // revealClass has already selected the row; reopen the source too, since a
    // method landing is a method the user was reading. An open taken back by a later click,
    // or refused, still leaves the panes on the entry's class, so the jump has landed.
    let implemented = true;
    // openFromExplorer stays quiet for a busy session or a later click, and logs anything else.
    const opened = await this.openFromExplorer(
      this.openRevealedMethodSource(revealMethod.isMeta, revealMethod.selector).then((found) => {
        implemented = found;
      }),
    );
    if (!opened) return true;
    if (!implemented) {
      void vscode.window.showWarningMessage(
        `${landing.className} no longer implements ${revealMethod.isMeta ? 'class method ' : ''}${revealMethod.selector}.`,
      );
      // The panes are on the class — revealClass got that far — so answer with the
      // class landing rather than false, which would prune this entry and rewind
      // the cursor off the very place we just moved to.
      const { selector: _selector, isMeta: _isMeta, ...reached } = landing;
      return reached;
    }
    return true;
  }

  // Open the source of the method row `revealClass` has just selected. Answers
  // false when the loaded class doesn't implement that selector on that side, so
  // each caller can word its own "no longer there" message.
  private async openRevealedMethodSource(isMeta: boolean, selector: string): Promise<boolean> {
    const info = this.selectorsFor(isMeta, ALL_METHODS_CATEGORY).find(
      (i) => i.selector === selector,
    );
    if (!info) return false;
    await this.openMethod(this.methodRowNode(isMeta, info));
    return true;
  }

  // Set the cascade state to a specific class and reveal it across the panes.
  // Never opens the class-definition editor — that's an explicit action now (the
  // class-row button / menu). `opts.revealMethod` reveals+selects a method row.
  private async revealClass(
    dictName: string,
    dictIndex: number,
    className: string,
    opts: RevealOptions = {},
  ): Promise<'refused' | undefined> {
    const session = this.session();
    if (!session) return;

    // Fetch first, commit second: if a query fails (e.g. the class can't be
    // resolved in that dictionary), warn and leave the current state intact
    // rather than half-updating it — a half-update was breaking later syncs.
    // Answers 'refused' when the session was busy, or the user switched sessions while the
    // dictionary was read, which says nothing about whether the class is still there.
    //
    // Read as a Hierarchy-pane click reads, without blocking VS Code, waiting out a run.
    const since = opts.since ?? this.commandStart();
    const sameSession = () => this.session() === session;
    const applies = () => sameSession() && !this.overtakes(since);
    const startedWith = this.pendingClick;
    const target = { dictName, dictIndex, className };
    let reveal: { committed: Promise<void> } | 'refused' | undefined;
    try {
      reveal = await this.inReadOrderWaiting(
        VIEW_CLASSES,
        opts.withdraw ?? this.sessionWithdraw.token,
        async (wait) => {
          const selection = await this.readRevealSelection(target, applies, wait, opts.listing);
          if (!selection || !applies()) return 'refused';
          // In turn, so a read queued behind this one reads the panes it leaves. The commit is
          // done before commitReveal's first await, and takes off what it reads.
          const committed = this.commitForCommand(startedWith, () =>
            this.commitReveal(target, selection, opts),
          );
          return { committed };
        },
      );
    } catch (e) {
      if (!sameSession() || e instanceof NbCancelledError) return 'refused';
      void vscode.window.showWarningMessage(
        `Couldn't open ${className}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return queries.isBusyRefusal(e) ? 'refused' : undefined;
    }
    if (reveal === 'refused') return 'refused';
    await reveal?.committed;
  }

  // Puts the panes on a class whose reads are done, and highlights it across them.
  private async commitReveal(
    { dictName, dictIndex, className }: RevealTarget,
    { entries, metadata, envLines, hierarchy }: DictSelection & ClassSelection,
    opts: RevealOptions = {},
  ): Promise<void> {
    // Captured BEFORE the dictionary is switched below: whether to keep the user's category
    // depends on where they were, not where they are going.
    const previousDictIndex = this.state.dictIndex;
    const previousCategory = this.state.classCategory;

    // A row click still reading would commit over this jump.
    this.pendingClick = undefined;
    this.state.dictName = dictName;
    this.state.dictIndex = dictIndex;
    this.classCategoryEntries = entries;
    this.commitClassRowMetadata(metadata, dictIndex);
    const catEntry = this.classCategoryEntries.find((e) => e.className === className);
    // Do NOT pin the pane to the revealed class's OWN category. That filters the Classes pane down
    // to that category -- often a single class -- so the rest of the dictionary looks like it
    // vanished. Reported after a class rename: the renamed class was revealed correctly and every
    // other class in the dictionary disappeared behind its category. The one exception is a class
    // just created from the New Class template (`selectOwnCategory`): there the user picked the
    // category themselves, and expects to see the class filed in it.
    //
    // Keep the category the user had ALREADY chosen when the class really is in it, so a deliberate
    // filter is not yanked away underneath them; otherwise clear it, so the class is revealed in the
    // dictionary's full class list. A different dictionary means the old selection does not apply.
    const keepCategory =
      previousDictIndex === dictIndex &&
      previousCategory !== undefined &&
      catEntry?.category === previousCategory;
    if (opts.selectOwnCategory && catEntry?.category) {
      this.state.classCategory = catEntry.category;
    } else {
      this.state.classCategory = keepCategory ? previousCategory : undefined;
    }
    this.state.className = className;
    this.state.selectedSelector = undefined;
    this.state.selectedIsMeta = undefined;
    this.state.selectedMethodCategory = undefined;
    this.newMethodCategories.instance.clear();
    this.newMethodCategories.meta.clear();
    this.pendingNewMethod = undefined;
    this.envLines = envLines;
    this.commitHierarchy(hierarchy, className, dictIndex);
    this.clearFilters(VIEW_CATEGORIES, VIEW_CLASSES, VIEW_METHODS);
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();
    void this.revealHierarchySelf();
    this.syncTitles();
    // Record the class landing now; when a method is being revealed too, its own
    // record (in revealMethodRow) refines this entry rather than adding a second.
    this.recordLanding();

    // The panes are already correct from state, so these three are pure highlight
    // niceties -- and a nicety is exactly what must not cost the user their layout.
    // Cascade reveals: skipped while their pane is closed, caught up when it opens.
    await this.revealCascade(this.views?.dict, new DictItem(dictName, dictIndex));
    if (this.state.classCategory) {
      const path = this.state.classCategory;
      const segment = path.split('-').pop() ?? path;
      await this.revealCascade(this.views?.category, new ClassCategoryItem(segment, path, false), {
        select: true,
        expand: true,
      });
    }
    // Taking focus is part of the same nicety: a hierarchy click that pulled the
    // keyboard into the Classes tree stopped the arrow keys walking the hierarchy
    // the user was reading. Only the class landing (no method to reveal) asks for it.
    const focusClass = opts.revealMethod === undefined;
    await this.revealCascade(this.views?.klass, new ClassItem(className), {
      select: true,
      focus: focusClass,
    });

    if (opts.revealMethod) {
      // Select the method under its own category node (expanding as needed), not
      // the ALL METHODS node. The ALL_METHODS_CATEGORY lookup just enumerates all
      // selectors; each info carries its real category.
      const info = this.selectorsFor(opts.revealMethod.isMeta, ALL_METHODS_CATEGORY).find(
        (i) => i.selector === opts.revealMethod!.selector,
      );
      if (info) {
        await this.revealMethodRow(opts.revealMethod.isMeta, info, {
          keepTreeFocus: opts.keepTreeFocus,
        });
        this.syncTitles();
      }
    }
  }

  // ── Editor → navigator sync ─────────────────────────────────────────────────

  // Set for the duration of syncToEditor, so the landings its reveals record know
  // they came from an editor rather than a click in the panes (see recordLanding).
  private syncingToEditor = false;

  // When a gemstone:// method/definition editor gains focus, cascade the panels
  // to its location (without reopening the editor). Ignores non-gemstone tabs,
  // template (new-*) URIs, and editors from a different session.
  //
  // The body is a separate method purely so the flag above is raised and lowered
  // in one place, whichever of the many early returns the sync takes.
  async syncToEditor(uri: vscode.Uri, opts: { keepTreeFocus?: boolean } = {}): Promise<void> {
    this.syncingToEditor = true;
    try {
      await this.syncPanesToEditor(uri, opts);
    } finally {
      this.syncingToEditor = false;
    }
  }

  private async syncPanesToEditor(
    uri: vscode.Uri,
    opts: { keepTreeFocus?: boolean } = {},
  ): Promise<void> {
    if (uri.scheme !== 'gemstone') return;
    // We opened this editor ourselves from a tree click — the tree selection is
    // already correct, so don't bounce it (e.g. onto the ALL METHODS node).
    // delete() consumes just this URI's mark, leaving any other in-flight self-open
    // to still match its own event.
    if (this.selfOpenedUris.delete(selfOpenKey(uri))) {
      return;
    }
    // Nobody claimed this open and it lands on a test item's document: it is a
    // click on a row in the Testing view, whose navigation is its own.
    const attributed = this.attributedOpens.delete(uri.toString());
    if (!attributed && this.sunit?.isTestItemUri(uri)) {
      return;
    }
    // A deliberate reveal has just placed the tree and a panel then closed, surfacing whatever
    // tab was beside it. That is not a navigation, so it must not move the Explorer off the
    // class the user just refactored. One shot: spent here whether or not it was this URI.
    //
    // Spent, but not obeyed, for an open somebody CLAIMED -- Reveal in GemStone Explorer, or
    // GemStone Search. Those exist to move the tree, and a stray claim swallowing one meant the
    // command did nothing at all.
    if (this.revealClaim) {
      clearTimeout(this.revealClaim);
      this.revealClaim = undefined;
      if (!attributed) return;
    }
    const session = this.session();
    if (!session || String(session.id) !== uri.authority) return;

    // Only a saved method or a class definition drives the navigator; a comment
    // or a new-* template (and anything unparseable) is left alone.
    let parsed: ParsedUri;
    try {
      parsed = parseUri(uri);
    } catch {
      return;
    }
    if (parsed.kind !== 'method' && parsed.kind !== 'definition') return;
    // Going to another tab is going somewhere else, so a jump still waiting gives way.
    this.takeBackWaitingJump();
    const { dictName, className } = parsed;

    const revealMethod =
      parsed.kind === 'method' ? { selector: parsed.selector, isMeta: parsed.isMeta } : undefined;

    // Already showing this class: just (re)reveal the method row / refresh title. A tab that
    // carries its dictionary's position is compared by position too: two dictionaries can share
    // a name, and each can bind a class of this one (#396).
    if (
      this.state.className === className &&
      this.state.dictName === dictName &&
      (parsed.dictIndex === undefined || parsed.dictIndex === this.state.dictIndex)
    ) {
      if (revealMethod) {
        // Revealed even when the Methods pane already has this selector selected: selected is
        // not visible. Reloading the method list rebuilds the tree and sends the pane back to
        // the top with the selection intact, and the user can scroll it away by hand, so a
        // tab focus is exactly when the row may be off screen. The click that opened this
        // editor -- the case that must NOT scroll the pane under the user -- was consumed by
        // the self-open check above.
        const info = this.selectorsFor(revealMethod.isMeta, ALL_METHODS_CATEGORY).find(
          (i) => i.selector === revealMethod.selector,
        );
        if (info) {
          if (attributed) this.clearMethodsFilterHiding(revealMethod.isMeta, info.selector);
          await this.revealMethodRow(revealMethod.isMeta, info, {
            keepTreeFocus: opts.keepTreeFocus,
          });
          this.syncTitles();
        }
      }
      return;
    }

    const dictIndex = resolveDictionaryIndex(
      queries.getDictionaryNames(session),
      dictName,
      parsed.dictIndex,
    );
    if (dictIndex <= 0) return;
    await this.revealClass(dictName, dictIndex, className, {
      revealMethod,
      keepTreeFocus: opts.keepTreeFocus,
    });
  }

  // ── New (+) actions ─────────────────────────────────────────────────────────

  async newDictionary(): Promise<void> {
    const session = this.session();
    if (!session) return;
    const name = (
      await vscode.window.showInputBox({
        prompt: 'New dictionary name',
        placeHolder: 'e.g. MyProject',
      })
    )?.trim();
    if (!name) return;
    const since = this.commandStart();
    queries.addDictionary(session, name);
    this.dictProvider.refresh();
    this.onSymbolListChanged?.(session.id);
    // Recorded after the fact: there is nothing to capture before a dictionary exists, and
    // the position it landed at is only knowable afterwards (#434).
    notifyUndoable(`Added dictionary ${name}`, recordDictionaryAdd(session, name));
    // Select the new dictionary so its (empty) categories/classes cascade, and
    // highlight its row.
    let item: DictItem | undefined;
    const outcome = await this.selectDictChosen(
      (names) => {
        const idx = names.indexOf(name);
        return (item = idx < 0 ? undefined : new DictItem(name, idx + 1));
      },
      { since },
    );
    if (outcome === 'selected' && item) {
      try {
        await this.views?.dict.reveal(item, { select: true, focus: true });
      } catch {
        /* ignore */
      }
    }
  }

  async removeDictionary(node: DictItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const confirmed = await vscode.window.showWarningMessage(
      `Remove dictionary "${node.dictName}" from the symbol list?`,
      {
        modal: true,
        detail:
          'Removes it from this session’s symbol list. Classes it holds are not deleted. ' +
          beforeChangeCommitNote(session.id, 'Nothing is committed until you commit the session.'),
      },
      'Remove',
    );
    if (confirmed !== 'Remove') return;
    // Stash the dictionary and its POSITION before unlisting it: `symbolList remove:` does
    // not destroy it, so the same object can go back with every class it holds -- but only
    // while something still references it, and only at its old index (#434).
    const recording = beginDictionaryRemoval(session, node.dictName);
    try {
      queries.removeDictionary(session, node.dictIndex);
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Could not remove "${node.dictName}": ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    // Indices have shifted and the selection may be gone; rebuild from scratch and
    // auto-select a default dictionary.
    this.reset();
    this.onSymbolListChanged?.(session.id);
    notifyUndoable(`Removed dictionary ${node.dictName}`, recording?.commit());
  }

  // Rename a dictionary on the symbol list. A SymbolDictionary's name is a
  // self-referential entry it holds by identity, so the rename is a reflective
  // swap (see queries/renameDictionary): its symbol-list index does not change and
  // classes it holds are untouched. Source that names the dictionary literally is
  // NOT rewritten, so the confirmation calls that out. Committed only if the session auto-commits.
  async renameDictionary(node: DictItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const oldName = node.dictName;
    const entered = await vscode.window.showInputBox({
      title: 'Rename Dictionary',
      prompt: `Rename dictionary "${oldName}" on the symbol list.`,
      value: oldName,
      valueSelection: [0, oldName.length],
      validateInput: (v) => {
        const t = v.trim();
        if (t.length === 0) return 'Enter a dictionary name.';
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(t)) {
          return 'A dictionary name must be a Smalltalk identifier (a letter followed by letters, digits, or underscores).';
        }
        return undefined;
      },
    });
    if (entered === undefined) return;
    const newName = entered.trim();
    if (newName === oldName) return;

    const confirmed = await vscode.window.showWarningMessage(
      `Rename dictionary "${oldName}" to "${newName}"?`,
      {
        modal: true,
        detail:
          `Renames it on this session’s symbol list. Source that names the dictionary literally ` +
          `(e.g. "objectNamed: #${oldName}") is NOT rewritten. Classes it holds are unaffected. ` +
          beforeChangeCommitNote(session.id, 'Nothing is committed until you commit the session.'),
      },
      'Rename',
    );
    if (confirmed !== 'Rename') return;

    const recording = beginDictionaryRename(session, oldName);

    let result: string;
    try {
      result = queries.renameDictionary(session, node.dictIndex, newName);
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Could not rename "${oldName}": ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    if (result !== 'ok') {
      // Server-side refusal (system dictionary, name collision, not found).
      void vscode.window.showErrorMessage(`Could not rename "${oldName}": ${result}`);
      return;
    }
    // Open editor tabs for classes in this dictionary still embed the OLD name in
    // their URIs; close the clean ones and warn about unsaved ones (MED-1).
    await this.closeStaleTabsForRenamedDictionary(session, oldName);
    // The dictionary keeps its symbol-list position, so its index is unchanged. Redraw
    // the pane; if the user was browsing this dictionary, keep their class/method
    // selection (LOW-5) by updating its name in state and refreshing-retaining rather
    // than selectDict (which resets it). Reveal the renamed row WITHOUT re-selecting
    // it — a select would fire selectDict and clear the retained selection.
    this.dictProvider.refresh();
    if (this.state.dictIndex === node.dictIndex) {
      this.state.dictName = newName;
      await this.refreshRetainingSelection();
    }
    try {
      await this.views?.dict.reveal(new DictItem(newName, node.dictIndex), { select: false });
    } catch {
      /* ignore */
    }
    this.onSymbolListChanged?.(session.id);
    notifyUndoable(`Renamed dictionary ${oldName} → ${newName}`, recording?.commit(newName));
  }

  // Rename a class category within the selected dictionary. Every class filed
  // under the category -- exactly, or in its dash-segmented subtree -- is
  // reassigned server-side via Class>>category: (see queries/renameClassCategory);
  // nothing is recompiled or committed. A still-empty category that exists only in
  // the client "fresh" overlay is carried across the rename in the overlay.
  async renameClassCategory(item: ClassCategoryItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    if (this.state.dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a dictionary first.');
      return;
    }
    const dictIndex = this.state.dictIndex;
    const oldPath = item.fullPath;
    // Rename only this single node of the dash-segmented category tree, never the
    // whole path: prompt with the last segment and rebuild the full path from the
    // unchanged parent. Dashes are rejected so a rename can't graft on new subtree
    // levels (or a trailing '-' empty category) -- it changes exactly one node, and
    // the subtree beneath it moves with it (handled by renameClassCategory).
    const oldSegment = item.segment;
    const parentPath =
      oldPath.length > oldSegment.length
        ? oldPath.slice(0, oldPath.length - oldSegment.length - 1)
        : '';
    // Pre-3.7 stones can't compile a doit whose source carries a non-ASCII (wide)
    // string literal -- the category name is interpolated as a literal, so a wide
    // name crashes the 3.6.x compiler (`ComStrmSetCursor`, error 1001). 3.7+ handles
    // UTF-8 source (same boundary as server UTF-8 file-in), so only guard below it,
    // turning that crash into a clear message. The existing name is guarded here (the
    // user can't edit it); the new name is also guarded live in validateInput.
    const blockNonAscii = !supportsServerUtf8FileIn(session.stoneVersion);
    // Iterate by code point (surrogate-safe) so astral chars are detected too.
    const hasNonAscii = (s: string): boolean =>
      [...s].some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f);
    if (blockNonAscii && hasNonAscii(oldPath)) {
      void vscode.window.showErrorMessage(
        `Cannot rename category '${oldPath}': non-ASCII category names aren't supported on GemStone ${session.stoneVersion}. Upgrade to 3.7 or later.`,
      );
      return;
    }
    const entered = await vscode.window.showInputBox({
      title: 'Rename Class Category',
      prompt: parentPath
        ? `Rename category node '${oldSegment}' under '${parentPath}' and everything beneath it. ${beforeChangeCommitNote(session.id, 'Not committed automatically.')}`
        : `Rename category node '${oldSegment}' and everything beneath it. ${beforeChangeCommitNote(session.id, 'Not committed automatically.')}`,
      value: oldSegment,
      valueSelection: [0, oldSegment.length],
      validateInput: (v) => {
        const t = v.trim();
        if (t.length === 0) return 'Enter a category name.';
        if (t.includes('-')) return "Enter a single category node (no '-').";
        if (blockNonAscii && hasNonAscii(t))
          return `Non-ASCII names aren't supported on GemStone ${session.stoneVersion} (needs 3.7+).`;
        return undefined;
      },
    });
    if (entered === undefined) return;
    const newSegment = entered.trim();
    if (newSegment === oldSegment) return;
    const newPath = parentPath ? `${parentPath}-${newSegment}` : newSegment;

    const inSubtree = (c: string): boolean => c === oldPath || c.startsWith(`${oldPath}-`);
    // Always run the query rather than gating on the cached classCategoryEntries: the
    // cache can be stale — another session may have filed a class into this category
    // since the last refresh — and the query answers `renamed: 0` harmlessly when
    // nothing matches (MED-3). Remember what the client *believed* was there so a
    // zero count can be flagged as a likely stale view instead of silent success.
    const clientExpectedClasses = this.classCategoryEntries.some((e) => inSubtree(e.category));
    // Snapshot what every class in this dictionary is filed under, and diff after (#434). Per
    // CLASS rather than per category name: this rename moves a whole dash-segmented subtree,
    // MERGES into a category that already exists, and skips any class it cannot write -- so
    // only the diff knows which classes actually moved, and only their own former labels put
    // them back without dragging along the ones that were already there.
    const recording = beginClassCategoryEdit(session, dictIndex);
    let result: string;
    try {
      result = queries.renameClassCategory(session, dictIndex, oldPath, newPath);
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Rename class category failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    // Success is exactly `renamed: <n>` (optionally ` skipped: <m>`). Anything else —
    // 'Dictionary not found', or an unrecognised payload — is a failure and must not
    // fall through to the success message (MED-2).
    const renamedMatch = /^renamed: (\d+)(?: skipped: (\d+))?$/.exec(result);
    if (!renamedMatch) {
      void vscode.window.showErrorMessage(`Rename class category failed: ${result}`);
      return;
    }
    const renamedCount = parseInt(renamedMatch[1], 10);
    const skippedCount = renamedMatch[2] ? parseInt(renamedMatch[2], 10) : 0;
    // Warn (instead of reporting success) when the server moved nothing though the
    // client thought the category had classes — a stale view (MED-2/MED-3) — or when
    // some classes were skipped because their category couldn't be read (LOW-2).
    let warned = false;
    if (renamedCount === 0 && clientExpectedClasses) {
      warned = true;
      void vscode.window.showWarningMessage(
        `No classes were moved for category '${oldPath}' — the view may have been out of date. Refreshed.`,
      );
    } else if (skippedCount > 0) {
      warned = true;
      void vscode.window.showWarningMessage(
        `Renamed '${oldPath}' → '${newPath}', but ${skippedCount} class${skippedCount === 1 ? '' : 'es'} could not be read and ${skippedCount === 1 ? 'was' : 'were'} left unchanged.`,
      );
    }

    // Carry empty overlay categories in the subtree across, preserving the suffix.
    for (const c of [...this.newClassCategories]) {
      if (inSubtree(c)) {
        this.newClassCategories.delete(c);
        this.newClassCategories.add(newPath + c.slice(oldPath.length));
      }
    }
    if (this.state.classCategory !== undefined && inSubtree(this.state.classCategory)) {
      this.state.classCategory = newPath + this.state.classCategory.slice(oldPath.length);
    }

    // Class categories changed, so refetch the dictionary's class/category data
    // and redraw, then reveal the renamed category.
    this.classCategoryEntries = queries.getClassesWithCategory(session, dictIndex);
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();
    const segment = newPath.split('-').pop() ?? newPath;
    try {
      await this.views?.category.reveal(new ClassCategoryItem(segment, newPath, false), {
        select: true,
        expand: true,
      });
    } catch {
      /* ignore */
    }
    // Recorded either way; the notice carries Undo only where there was one to show. A warned
    // rename already has the user's attention on a warning, so it is not given a second notice.
    const undoEntry = recording?.commit(`Rename class category ${oldPath} to ${newPath}`);
    if (!warned) {
      notifyUndoable(`Renamed class category ${oldPath} → ${newPath}`, undoEntry);
    }
  }

  /** The class a class-level command should act on: an explicit row, else the selection.
   *  Answers undefined (having said so) when there is nothing to act on. */
  private async targetClass(
    session: ActiveSession,
    item?: ClassItem | HierarchyItem,
  ): Promise<{ className: string; dictName: string; dictIndex: number } | undefined> {
    let className: string | undefined;
    let dictName: string | undefined;
    let dictIndex: number | undefined;
    if (item instanceof ClassItem) {
      className = item.className;
      dictName = this.state.dictName;
      dictIndex = this.state.dictIndex;
    } else if (item instanceof HierarchyItem) {
      className = item.className;
      const resolved = await this.locateClassFor(
        session,
        item.className,
        item.dictName,
        item.dictIndex,
      );
      if (resolved === null) return undefined;
      dictName = resolved?.dictName;
      dictIndex = resolved?.dictIndex;
    } else if (this.state.className !== undefined) {
      className = this.state.className;
      dictName = this.state.dictName;
      dictIndex = this.state.dictIndex;
    }
    if (className === undefined || dictName === undefined || dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return undefined;
    }
    return { className, dictName, dictIndex };
  }

  /**
   * Put the Class Categories pane back in step after something refiled classes — an undo, in
   * practice. The undo path calls this through an internal command (#434).
   *
   * Refetching alone is not enough: moving a class to a category SELECTS that category, so after
   * undoing the move the pane is still filtered to one the class has just left, and the class
   * comes back invisible. With a class named, follow it to whatever it is filed under now; with
   * none — a rename that refiled many, where following one would be arbitrary — just drop a
   * filter that no longer holds the selected class.
   */
  async classCategoriesChanged(className?: string): Promise<void> {
    const session = this.session();
    const dictIndex = this.state.dictIndex;
    if (!session || dictIndex === undefined) return;
    try {
      this.classCategoryEntries = queries.getClassesWithCategory(session, dictIndex);
    } catch {
      // Keep stale entries rather than blanking the pane out from under the user.
      return;
    }

    const follow = className ?? this.state.className;
    const category = follow === undefined ? undefined : this.categoryOfClass(follow);
    if (className !== undefined && category !== undefined) {
      const segment = category.split('-').pop() ?? category;
      const catItem = new ClassCategoryItem(segment, category, false);
      // The selection is what fixes the problem — the pane was filtered to a
      // category the class has just left, which hid it. The reveal on top is only
      // the row highlight, so it is a cascade: an undo pressed from somewhere else
      // must not spring this pane open. reapplyPaneHighlight catches it up from
      // state when the user does open it.
      this.selectClassCategory(catItem);
      await this.revealCascade(this.views?.category, catItem, { select: true, expand: true });
    } else if (
      this.state.classCategory !== undefined &&
      !(category !== undefined && categoryContains(this.state.classCategory, category))
    ) {
      // The selected filter no longer holds the selected class, so it would hide it.
      this.state.classCategory = undefined;
    }
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.syncTitles();
  }

  /**
   * Move a class to another dictionary. Rebinds the same class object -- `removeKey:` from one
   * dictionary, `at:put:` into the other -- so nothing is re-versioned and no method moves; only
   * which dictionary resolves the name changes. Recorded as an ordinary class edit over both
   * names, so Undo puts it back (#434). Committed only if the session auto-commits.
   */
  async moveClassToDictionary(item?: ClassItem | HierarchyItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const target = await this.targetClass(session, item);
    if (!target) return;
    const { className, dictIndex } = target;

    if (!queries.canClassBeWritten(session, className, dictIndex)) {
      void vscode.window.showWarningMessage(
        `${className} is not writable in this repository — it cannot be moved.`,
      );
      return;
    }

    const choices = queries
      .getDictionaryNames(session)
      .map((name, i) => ({ label: name, index: i + 1 }))
      .filter((c) => c.index !== dictIndex);
    if (choices.length === 0) {
      void vscode.window.showWarningMessage('There is no other dictionary on the symbol list.');
      return;
    }
    const picked = await vscode.window.showQuickPick(choices, {
      title: 'Move Class to Dictionary',
      placeHolder: `Move ${className} to which dictionary?`,
    });
    if (!picked) return;

    let outcome: ClassMoveOutcome;
    try {
      outcome = moveClassUndoably(session, dictIndex, picked.index, className, picked.label);
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Move class failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    if (!outcome.moved) {
      void vscode.window.showErrorMessage(`Move class failed: ${outcome.refusal}`);
      return;
    }

    // Follow the class: it is no longer in the dictionary the panes are showing, so revealing it
    // in its new one switches the Dictionaries pane, refetches that dictionary's class categories
    // and class list, and re-cascades the Hierarchy and Methods panes. Leaving the panes where
    // they were would show a dictionary that no longer holds the class the user is looking at.
    await this.revealClass(picked.label, picked.index, className);
    // Anything caching a class corpus keys it by dictionary, so its entry for the OLD dictionary
    // now points somewhere the class will not resolve. Dropping it beats keeping a row that
    // fails to open; the class comes back under its new dictionary on the next resync.
    this.onClassRemoved?.(session.id, className);
    notifyUndoable(`Moved ${className} to ${picked.label}`, outcome.entry);
  }

  /** Select the class category the user just named, after its class was revealed. `revealClass`
   *  by default does NOT pin the pane to a revealed class's own category -- doing that after a
   *  rename made the rest of the dictionary look like it had vanished -- but this is not an
   *  incidental reveal: the user chose this category by name, so highlighting it is the answer to
   *  what they asked for. The class stays selected, since it is inside the category selected. */
  private async selectNamedCategory(category: string): Promise<void> {
    const segment = category.split('-').pop() ?? category;
    const catItem = new ClassCategoryItem(segment, category, false);
    this.selectClassCategory(catItem);
    this.categoryProvider.refresh();
    try {
      await this.views?.category.reveal(catItem, { select: true, expand: true });
    } catch {
      /* a category row that is not in the rebuilt tree just leaves the pane as it is */
    }
  }

  /** Show a class the Jasper Assistant's proposal just moved: in the dictionary it is in now,
   *  and under `category` when the move filed it there, as the Explorer's own moves leave it. */
  async revealMovedClass(className: string, dictName: string, category?: string): Promise<void> {
    const session = this.session();
    if (!session) return;
    const dictIndex = queries.getDictionaryNames(session).indexOf(dictName) + 1;
    if (dictIndex === 0) return;
    await this.revealClass(dictName, dictIndex, className);
    if (category !== undefined) await this.selectNamedCategory(category);
  }

  /**
   * File a class under a different class category. A category is a LABEL on the class
   * (`Class>>category:`), so nothing is recompiled and no binding moves. Recorded per class,
   * sharing the shape a class-category rename uses (#434). Committed only if the session
   * auto-commits.
   */
  async moveClassToCategory(item?: ClassItem | HierarchyItem): Promise<void> {
    const session = this.session();
    if (!session) return;
    const target = await this.targetClass(session, item);
    if (!target) return;
    const { className, dictName, dictIndex } = target;

    // The dictionary's real categories, plus any still-empty one the "+" button made — filing a
    // class into one of those is exactly what makes it real.
    const real = this.classCategoryEntries.map((e) => e.category).filter((c) => c.length > 0);
    const choices = [...new Set([...real, ...this.newClassCategories])].sort((a, b) =>
      a.localeCompare(b),
    );
    if (choices.length === 0) {
      void vscode.window.showWarningMessage('This dictionary has no class categories yet.');
      return;
    }
    const picked = await vscode.window.showQuickPick(choices, {
      title: 'Move Class to Category',
      placeHolder: `File ${className} under which category?`,
    });
    if (!picked) return;

    const recording = beginClassCategoryEdit(session, dictIndex);

    let result: string;
    try {
      result = queries.recategorizeClass(session, className, picked, dictIndex);
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(
        `Move to category failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    // recategorizeClass reports a class it cannot resolve or write by RETURNING a status string.
    if (!result.startsWith('Recategorized:')) {
      void vscode.window.showErrorMessage(`Move to category failed: ${result}`);
      return;
    }

    // The class is still in this dictionary but under a different label, so the Class Categories
    // pane has a new row (or has lost one) and the Classes pane may be filtered to the category
    // the class just left. Revealing it refetches the categories and drops a filter that would
    // now hide it.
    await this.revealClass(dictName, dictIndex, className);

    await this.selectNamedCategory(picked);

    notifyUndoable(
      `Filed ${className} under '${picked}'`,
      recording?.commit(`Move class ${className} to category ${picked}`),
    );
  }

  // Remove a class from its dictionary. `item` comes from the inline trash on a
  // Classes-pane or Hierarchy-pane row; falls back to the selected class. The delete
  // is dict-scoped (a shadowed name deletes the one the user sees). If the class has
  // subclasses it's all-or-none: confirm removing the whole subtree, or cancel.
  // A leaf class nothing references goes without a confirmation and is announced instead
  // (see safeDelete.ts); references from inside the doomed subtree don't count, since they
  // go with it. Committed only if the session auto-commits; otherwise the user commits it.
  async removeClass(item?: ClassItem | HierarchyItem): Promise<void> {
    const session = this.session();
    if (!session) {
      void vscode.window.showWarningMessage('No active GemStone session.');
      return;
    }

    const picked = await this.targetClass(session, item);
    if (!picked) return;
    await this.removeOnceInTurn(
      `class|${picked.dictIndex}|${picked.className}`,
      session,
      { kind: 'class', label: `${picked.className} from ${picked.dictName}` },
      () => this.removeClassPicked(session, picked),
    );
  }

  private async removeClassPicked(
    session: ActiveSession,
    { className, dictName, dictIndex }: { className: string; dictName: string; dictIndex: number },
  ): Promise<void> {
    // Kernel/system classes can't be modified in this repository — guard before prompting.
    if (!queries.canClassBeWritten(session, className, dictIndex)) {
      void vscode.window.showWarningMessage(`${className} cannot be modified in this repository.`);
      return;
    }

    // The transitive subtree, resolved dict-scoped so a shadowed root walks its OWN
    // lineage; each descendant carries the dictionary that binds it BY OBJECT IDENTITY
    // (not by name), so a subclass whose name is shadowed in another dictionary still
    // resolves to its own class, never a same-named one elsewhere.
    const descendants = queries.getClassDescendantNames(session, className, dictIndex);

    // Resolve and vet the whole subtree BEFORE prompting, so the all-or-none promise
    // holds: if any member can't be located in a dictionary or can't be written, abort
    // deleting nothing rather than half-removing the subtree. The root is already
    // writable-checked above.
    const targets: { className: string; dictName: string; dictIndex: number }[] = [
      { className, dictName, dictIndex },
    ];
    const blockers: string[] = [];
    for (const d of descendants) {
      if (d.dictIndex <= 0) {
        blockers.push(`${d.className} (not found in any dictionary)`);
      } else if (!queries.canClassBeWritten(session, d.className, d.dictIndex)) {
        blockers.push(`${d.className} (not writable)`);
      } else {
        targets.push({ className: d.className, dictName: d.dictName, dictIndex: d.dictIndex });
      }
    }
    if (blockers.length > 0) {
      void vscode.window.showErrorMessage(
        `Cannot remove ${className} and its subclasses (all-or-none) — blocked by: ${blockers.join('; ')}.`,
      );
      return;
    }

    // A method that references the class from INSIDE the doomed subtree goes away with it
    // (Doomed class >> new naming Doomed, a subclass's own method), so it is no reason to
    // ask. What is left is the references that will still be there afterwards.
    //
    // A doomed class is identified by name AND home dictionary, never by name alone. The
    // scan deliberately resolves its target through the dictionary by object identity so a
    // same-named class elsewhere does not collide; excluding on the bare name puts that
    // collision straight back, because an unrelated class that merely SHARES a name with
    // something in the subtree would have its real, surviving reference thrown away — and
    // the delete would then go through silently as "nothing references it". Over-matching
    // here is the one failure this guard cannot afford, so the key carries the dictionary.
    //
    // The two sides derive a home dictionary by slightly different rules (the descendant
    // walk takes the first dictionary binding the class object; a result row takes the
    // first that binds it under its own name, skipping alias entries), so an aliased class
    // can fail to match. That costs a confirmation that was not strictly needed, which is
    // the direction to err in: asking too often is a nuisance, not a lost reference.
    const doomedKey = (className: string, dictName: string) => `${className}|${dictName}`;
    const doomed = new Set(targets.map((t) => doomedKey(t.className, t.dictName)));
    const scan = await this.scanReferences(`Finding references to ${className}…`, (env, token) =>
      queries.referencesToClassInDictAsync(session, className, dictIndex, env, token),
    );
    if (!scan) return;
    const target: SafeDeleteTarget = {
      kind: 'class',
      label: `${className} from ${dictName}`,
      references: scan.references.filter((r) => !doomed.has(doomedKey(r.className, r.dictName))),
      scanFailed: scan.scanFailed,
      truncated: scan.truncated,
      // Subclasses always earn a confirmation: removing the subtree takes classes the user
      // did not click on, whether or not anything outside references them.
      blockers: descendants.map((d) => d.className),
      blockerLead: `Subclass${descendants.length === 1 ? '' : 'es'} removed with it (all or none)`,
      note: beforeChangeCommitNote(
        session.id,
        'Nothing is committed until you commit the session.',
      ),
      // Name what the button REMOVES, never "all". The Classes pane allows a multi-row
      // selection, so "Remove All" beside a dialog titled after ONE class read as "remove
      // every row I have selected" — and then only that one class and its subtree went.
      // The inline trash is a row control: VS Code hands it its own row and nothing else,
      // so the subtree under that single class is the whole of what this can remove.
      confirmLabel:
        descendants.length > 0
          ? `Remove With Subclass${descendants.length === 1 ? '' : 'es'}`
          : undefined,
    };

    const decision = await decideSafeDelete(session.id, target);
    if (decision === 'cancelled') return;

    // Snapshot the whole subtree before removing any of it, and stash each class version in
    // the stone -- `deleteClass` only unbinds the name, so the very same version can go back
    // exactly as it was, but only while something still holds it (#434). One entry for the
    // subtree: putting half of it back is not a reversal of what the user asked for.
    let recording: ReturnType<typeof beginClassDeletion>;
    const failures: string[] = [];
    const removed: string[] = [];
    const written = await whenSessionFreeOrRefused(session, () => {
      recording = beginClassDeletion(
        session,
        targets.map((t) => ({ dict: t.dictIndex, className: t.className })),
      );
      runWithAutoCommitDeferredSync(
        session,
        'class remove',
        () => {
          for (const t of targets) {
            try {
              const result = queries.deleteClass(session, t.dictIndex, t.className);
              if (result.startsWith('Deleted class:')) removed.push(t.className);
              else failures.push(`${t.className}: ${result}`);
            } catch (e: unknown) {
              failures.push(`${t.className}: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
        },
        () => failures.length === 0,
      );
    });
    if (!written.started) {
      announceNotRemoved(target);
      return;
    }

    // Let go of the selection when it is a class that went, the root or a subclass, by name and
    // dictionary: the user can select one while the search runs. An Explorer switched to another
    // session meanwhile shows none of them, so its selection and class list are left alone.
    const stillShown = this.session() === session;
    const removedTargets = targets.filter((t) => removed.includes(t.className));
    if (
      stillShown &&
      removedTargets.some(
        (t) => t.className === this.state.className && t.dictIndex === this.state.dictIndex,
      )
    ) {
      this.state.className = undefined;
      this.envLines = [];
      this.hierChain = [];
      this.hierSubs = [];
    }
    // Views that cache a class corpus can't see this deletion — it is uncommitted, so nothing else
    // announces it, and until now a removed class stayed listed (and clickable) in an open GemStone
    // Search until the next commit/abort resync. Notify the ones that ACTUALLY went, so a partial
    // failure doesn't drop a class that is still there.
    for (const name of removed) this.onClassRemoved?.(session.id, name);
    if (removed.length > 0) announceMethodsChanged();

    const undoEntry = removed.length > 0 ? recording?.commit() : undefined;

    // After Undo and the announcements, which a failed reload must not cost: a read the user
    // queued while browsing can hold the session by now.
    const shownDict = this.state.dictIndex;
    if (stillShown && shownDict !== undefined) {
      const listing = await this.reloadShownListing(session);
      if (!listing && this.session() === session && this.state.dictIndex === shownDict)
        this.classCategoryEntries = this.classCategoryEntries.filter(
          (e) =>
            !removedTargets.some((t) => t.className === e.className && t.dictIndex === shownDict),
        );
    }
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.hierarchyProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();

    if (failures.length > 0) {
      void vscode.window.showErrorMessage(
        `Remove class had errors — ${failures.join('; ')}.` +
          (removed.length > 0 ? heldBackNote(session.id) : ''),
      );
    } else if (decision === 'silent') {
      // Nothing was asked, so the status bar alone is too quiet for a whole class going away —
      // and since this is the one notice for the deletion, it carries Undo (#434).
      notifyUndoable(silentDeleteMessage(target), undoEntry);
    } else if (targets.length > 1) {
      const n = targets.length - 1;
      void vscode.window.setStatusBarMessage(
        `Removed ${className} and ${n} subclass${n === 1 ? '' : 'es'}`,
        4000,
      );
    } else {
      void vscode.window.setStatusBarMessage(`Removed class ${className}`, 4000);
    }
  }

  async newClassCategory(): Promise<void> {
    if (this.state.dictName === undefined) {
      void vscode.window.showWarningMessage('Select a dictionary first.');
      return;
    }
    const name = (
      await vscode.window.showInputBox({
        prompt: 'New class category name',
        placeHolder: 'e.g. Model',
      })
    )?.trim();
    if (!name) return;
    // Class categories in GemStone exist only implicitly (a class names one), so
    // hold the new name locally until a class is filed into it, then select it.
    this.newClassCategories.add(name);
    this.state.classCategory = name;
    this.state.className = undefined;
    this.envLines = [];
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    this.methodProvider.refresh();
    this.syncTitles();
    const segment = name.split('-').pop() ?? name;
    try {
      await this.views?.category.reveal(new ClassCategoryItem(segment, name, false), {
        select: true,
        expand: true,
      });
    } catch {
      /* ignore */
    }
  }

  newClass(): void {
    const session = this.session();
    if (!session || this.state.dictName === undefined) {
      void vscode.window.showWarningMessage('Select a dictionary first.');
      return;
    }
    const uri = buildNewClassUri(session.id, this.state.dictName, this.state.classCategory);
    void vscode.commands.executeCommand('gemstone.openDocument', uri);
  }

  // Add a (still-empty) method category to the given side. The instance and
  // class "+" buttons pass their side explicitly, so it never depends on the
  // last-touched selection. Recorded for Undo, which takes the row back out again --
  // see removeOverlayMethodCategory (#434).
  async newMethodCategory(isMeta: boolean): Promise<void> {
    if (this.state.className === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    const name = (
      await vscode.window.showInputBox({
        prompt: `New ${isMeta ? 'Class' : 'Instance'} Method Category`,
        placeHolder: 'e.g. accessing',
      })
    )?.trim();
    if (!name) return;
    const session = this.session();
    this.newMethodCategories[isMeta ? 'meta' : 'instance'].add(name);
    this.recordMethodContext(isMeta, name);
    // With grouping off the pane renders selectors only, so there is no category
    // row for the reveal below to land on: it rejected, the rejection was
    // swallowed, and creating a category looked like it had done nothing at all.
    // (It had not — the name went into the fresh overlay and turning grouping back
    // on showed it.) Switching the pane to grouped is what makes the thing just
    // created visible and ready to file a method into, which is the point of
    // creating it. Note this writes the user's global preference, deliberately:
    // they asked for a category, and a category only exists in a grouped pane.
    //
    // And it says so. A user who deliberately turned grouping off is owed an
    // account of why their pane now looks different and stays that way — a
    // preference that changes itself with no signal is indistinguishable from a
    // bug, and Global is the right target despite the blast radius (Workspace
    // would silently shadow their own setting, and has nothing to write to when
    // no folder is open, which is how Jasper is often used).
    // While the side-by-side lists are open they are where the category is seen, and they
    // group on their own toggle.
    if (this._sideBySideOpen) {
      if (!this.sideBySideGrouped()) {
        await this.setSideBySideGrouped(true);
        void vscode.window.showInformationMessage(
          `Grouping the side-by-side methods by category was turned on so the new "${name}" category is visible. ` +
            'Turn it back off with "Don\'t Group Side-by-Side Methods by Category" in their title bars.',
        );
      }
    } else if (!this.groupMethodsByCategory()) {
      await this.setGroupMethodsByCategory(true);
      void vscode.window.showInformationMessage(
        `Grouping methods by category was turned on so the new "${name}" category is visible. ` +
          'Turn it back off with "Don\'t Group Methods by Category" in the Methods pane title bar.',
      );
    }
    this.methodProvider.refresh();
    this.syncTitles();
    // Select the new category, so the user sees where it was made.
    this.methodRevealTarget(isMeta)
      .view?.reveal(new MethodCategoryItem(isMeta, name, false), {
        select: true,
        focus: true,
        expand: true,
      })
      .then(undefined, () => {});

    // The row appears in the pane and stays there, so it has to be as undoable as anything
    // else that appears and stays -- even though nothing has reached the stone yet (#434).
    if (session === undefined) return;
    notifyUndoable(
      `Created category '${name}'`,
      beginMethodCategoryAdd(session, {
        dict: this.state.dictIndex,
        className: this.state.className,
        isMeta,
      }).commit(name),
    );
  }

  // Rename a real (non-computed) method category via the row's pencil. Jasper puts a
  // category on the server only once a method is filed into it -- by a compile or by a
  // drop -- so a still-empty one lives solely in the client-side "fresh" overlay
  // (`_unifiedCategorys:`, which drives this pane, never lists an empty category). So a
  // populated category is renamed server-side via the base `renameCategory:to:` protocol
  // (mirroring the System Browser; not committed automatically), while an empty one is
  // renamed purely in the overlay -- calling the server would raise
  // classErrMethCatNotFound.
  //
  // Both are recorded for Undo, and neither says which it was: to the user it is one action
  // (#434). See renameOverlayMethodCategory for the reversal of the overlay half.
  async renameMethodCategory(item: MethodCategoryItem): Promise<void> {
    const session = this.session();
    if (!session || item.computed) return;
    if (this.state.className === undefined || this.state.dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    const className = this.state.className;
    const dictIndex = this.state.dictIndex;
    const oldCategory = item.category;

    const entered = await vscode.window.showInputBox({
      title: 'Rename Method Category',
      prompt: `Rename '${oldCategory}' on the ${item.isMeta ? 'class' : 'instance'} side of ${className}.`,
      value: oldCategory,
      valueSelection: [0, oldCategory.length],
      validateInput: (v) => (v.trim().length === 0 ? 'Enter a category name.' : undefined),
    });
    if (entered === undefined) return;
    const newCategory = entered.trim();
    if (newCategory === oldCategory) return;

    const hasServerMethods = this.envLines.some(
      (l) => l.isMeta === item.isMeta && l.category === oldCategory,
    );
    // Recorded either way (#434). A still-empty category is renamed in the overlay rather
    // than on the stone, but the user renamed something and it stayed renamed -- which side
    // of the wire that happened on is Jasper's business, not theirs, so it gets the same
    // Undo. `reverseMethodCategoryEdit` works out which rename to run from the live state.
    const recording = beginMethodCategoryRename(
      session,
      { dict: dictIndex, className, isMeta: item.isMeta },
      oldCategory,
    );
    if (hasServerMethods) {
      try {
        queries.renameCategory(
          session,
          className,
          item.isMeta,
          oldCategory,
          newCategory,
          dictIndex,
        );
      } catch (e) {
        void vscode.window.showErrorMessage(
          `Rename category failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
    }

    // Carry a just-created (still-empty) category across the rename so it keeps
    // showing, and keep the recorded selection pointing at the renamed row.
    const freshSet = this.newMethodCategories[item.isMeta ? 'meta' : 'instance'];
    if (freshSet.delete(oldCategory)) freshSet.add(newCategory);
    if (
      this.state.selectedIsMeta === item.isMeta &&
      this.state.selectedMethodCategory === oldCategory
    ) {
      this.state.selectedMethodCategory = newCategory;
    }
    // A server rename changed the class's methods, so refetch; an overlay-only
    // rename just needs the tree redrawn.
    if (hasServerMethods) {
      this.reloadIfCurrent(className, dictIndex);
    } else {
      this.methodProvider.refresh();
      this.syncTitles();
    }
    this.methodRevealTarget(item.isMeta)
      .view?.reveal(new MethodCategoryItem(item.isMeta, newCategory, false), {
        select: true,
        focus: true,
      })
      .then(undefined, () => {});

    notifyUndoable(
      `Renamed category '${oldCategory}' to '${newCategory}'`,
      recording.commit(newCategory),
    );
  }

  /**
   * Rename a still-empty method category back, in the overlay that is the only place it
   * exists. The undo path calls this through an internal command (#434).
   *
   * Answers what happened rather than a bare boolean, so the undo can tell "the pane has
   * moved on" from "that name is taken" and say which. The overlay is discarded whenever the
   * browsed class changes, so an entry can easily outlive the category it describes; that is
   * `not-listed`, not a failure.
   */
  renameOverlayMethodCategory(
    slot: { className: string; isMeta: boolean; dict?: number | string },
    from: string,
    to: string,
  ): OverlayRenameOutcome {
    // The overlay belongs to the class the pane is showing; anything else is a different
    // (empty) set that happens to share names. A slot that names a dictionary has to agree
    // on that too, but one recorded WITHOUT a dictIndex constrains only the class rather
    // than matching nothing at all: the "+" button records whatever dictIndex the pane held,
    // and unlike the pencil it does not require one, so a category created while no
    // dictionary was selected would otherwise be impossible to undo.
    if (
      this.state.className !== slot.className ||
      (slot.dict !== undefined && this.state.dictIndex !== slot.dict)
    ) {
      logInfo(
        `[undo] overlay reversal skipped: the pane is on ` +
          `${this.state.className ?? '(no class)'}@${this.state.dictIndex ?? '(no dict)'}, ` +
          `the entry names ${slot.className}@${slot.dict ?? '(no dict)'}`,
      );
      return 'not-listed';
    }
    const freshSet = this.newMethodCategories[slot.isMeta ? 'meta' : 'instance'];
    if (!freshSet.has(from)) {
      logInfo(`[undo] overlay rename: '${from}' is not in the pane's fresh set`);
      return 'not-listed';
    }
    // A name taken by another fresh category, or by a real one, is a collision either way:
    // the pane would show two rows with one name.
    const real = this.envLines.filter((l) => l.isMeta === slot.isMeta).map((l) => l.category);
    if (freshSet.has(to) || real.includes(to)) return 'collision';

    freshSet.delete(from);
    freshSet.add(to);
    if (this.state.selectedIsMeta === slot.isMeta && this.state.selectedMethodCategory === from) {
      this.state.selectedMethodCategory = to;
    }
    this.methodProvider.refresh();
    this.syncTitles();
    this.methodRevealTarget(slot.isMeta)
      .view?.reveal(new MethodCategoryItem(slot.isMeta, to, false), { select: true, focus: false })
      .then(undefined, () => {});
    return 'ok';
  }

  /**
   * Take a still-empty method category back out of the overlay — the reversal of creating
   * one. The undo path calls this through an internal command (#434).
   *
   * Only ever reaches a category that is STILL empty: one the stone has by now is removed
   * server-side instead, and only when it holds nothing, since GemStone's `removeCategory:`
   * takes the methods in a category with it.
   */
  removeOverlayMethodCategory(
    slot: { className: string; isMeta: boolean; dict?: number | string },
    name: string,
  ): OverlayRenameOutcome {
    // Matched the same way as the rename above, and for the same reason.
    if (
      this.state.className !== slot.className ||
      (slot.dict !== undefined && this.state.dictIndex !== slot.dict)
    ) {
      logInfo(
        `[undo] overlay reversal skipped: the pane is on ` +
          `${this.state.className ?? '(no class)'}@${this.state.dictIndex ?? '(no dict)'}, ` +
          `the entry names ${slot.className}@${slot.dict ?? '(no dict)'}`,
      );
      return 'not-listed';
    }
    const freshSet = this.newMethodCategories[slot.isMeta ? 'meta' : 'instance'];
    if (!freshSet.has(name)) {
      logInfo(`[undo] overlay remove: '${name}' is not in the pane's fresh set`);
      return 'not-listed';
    }

    freshSet.delete(name);
    // The pane is about to stop listing it, so a selection pointing at it would name a row
    // that is not there.
    if (this.state.selectedIsMeta === slot.isMeta && this.state.selectedMethodCategory === name) {
      this.state.selectedMethodCategory = undefined;
    }
    this.methodProvider.refresh();
    this.syncTitles();
    return 'ok';
  }

  // Remove a real (non-computed) method category via the row's trash can, so a
  // category left behind by a rename, a file-in, or a move that emptied it can be
  // cleared out. Committed only if the session auto-commits, like the Explorer's other edits.
  //
  // A category that still holds methods is REFUSED, naming the count. GemStone's own
  // `Behavior>>removeCategory:` removes the category and every method filed under it,
  // and tidying a stray category away should never be the thing that deletes code;
  // recategorize or delete the methods first. The refusal is enforced server-side too
  // (see the query), so a method filed in from elsewhere between the click and the
  // remove can't be caught by it.
  //
  // A still-empty category the user just created lives only in the client-side
  // overlay, never on the server, so that one is removed from the overlay alone —
  // calling the server would answer 'no-category' (the mirror of the rename split).
  async removeMethodCategory(item: MethodCategoryItem): Promise<void> {
    const session = this.session();
    if (!session || item.computed) return;
    if (this.state.className === undefined || this.state.dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    const className = this.state.className;
    const dictIndex = this.state.dictIndex;
    const category = item.category;
    const sideLines = this.envLines.filter(
      (l) => l.isMeta === item.isMeta && l.category === category,
    );
    // Every environment's copy of the category counts: a method in a non-zero
    // environment is still a method that would be deleted along with it.
    const methodCount = sideLines.reduce((n, l) => n + l.selectors.length, 0);
    if (methodCount > 0) {
      void vscode.window.showWarningMessage(
        `'${category}' still holds ${methodCount} method${methodCount === 1 ? '' : 's'} — ` +
          stillHoldsAdvice(methodCount),
      );
      return;
    }

    // An empty category is on the server iff the method list reported it at all.
    const existsOnServer = sideLines.length > 0;
    if (existsOnServer) {
      let result: RemoveCategoryResult;
      try {
        result = parseRemoveCategoryResult(
          queries.removeCategory(
            session,
            className,
            item.isMeta,
            category,
            dictIndex,
            // The same environment range the pane's own count above swept, so the
            // server-side guard can't be narrower than the client-side one it backstops.
            this.maxEnv(),
          ),
        );
      } catch (e) {
        void vscode.window.showErrorMessage(
          `Remove category failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
      if (!result.removed) {
        void vscode.window.showWarningMessage(refusalMessage(result, className, category));
        // The pane is out of date in every one of these cases — a method appeared,
        // the category is already gone, the class moved — so refetch rather than
        // leaving the stale row.
        this.reloadIfCurrent(className, dictIndex);
        return;
      }
    }

    // Drop a just-created (still-empty) category from the overlay too, so an
    // overlay-only removal actually takes the row away and a server-side one can't
    // leave a ghost behind.
    this.newMethodCategories[item.isMeta ? 'meta' : 'instance'].delete(category);
    if (
      this.state.selectedIsMeta === item.isMeta &&
      this.state.selectedMethodCategory === category
    ) {
      this.state.selectedMethodCategory = undefined;
    }
    // A server removal changed the class's categories, so refetch; an overlay-only
    // one just needs the tree redrawn.
    if (existsOnServer) {
      this.reloadIfCurrent(className, dictIndex);
    } else {
      this.methodProvider.refresh();
      this.syncTitles();
    }
  }

  // ── File out ────────────────────────────────────────────────────────────────
  //
  // Every Explorer level the issue asks for writes a Topaz `.gs` file, the same
  // artifact Jadeite's "File Out …" menu items produce, to a directory the user
  // picks on their OWN machine (#539). The pieces are shared: one header per file
  // (see fileTransfer/fileOut.ts), then one or more bodies from the file-out queries.
  //
  // Each command asks for the destination first and only then runs the queries, so
  // cancelling the dialog costs no round trips — filing out a dictionary is a single
  // large query, but a class category is one query per class.

  /** The session these commands act in, or a warning when nothing is connected. */
  private fileOutSession(): ActiveSession | undefined {
    const session = this.session();
    if (!session) void vscode.window.showWarningMessage('Connect to a GemStone session first.');
    return session;
  }

  /** saveFileOut with this window's globalState attached, so every file-out shares
   *  one remembered destination directory. */
  private runFileOut(options: Omit<Parameters<typeof saveFileOut>[0], 'store'>): Promise<unknown> {
    return saveFileOut({ ...options, store: this.globalState });
  }

  async showGlobals(node: DictItem): Promise<void> {
    const session = this.fileOutSession();
    if (!session) return;
    try {
      await GlobalsBrowser.showOrUpdate(session, node.dictName, node.dictIndex);
    } catch (e) {
      // A busy session has already been told so; a second message would only repeat it.
      if (queries.isBusyRefusal(e) || e instanceof NbCancelledError) return;
      const msg = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Could not read the globals of ${node.dictName}: ${msg}`);
    }
  }

  /** The object an Explorer row stands for, in the Explorer's session; undefined for a row
   *  that stands for none (and has said why) or when nothing is connected. */
  inspectTargetFor(node: unknown): { session: ActiveSession; target: InspectTarget } | undefined {
    const session = this.fileOutSession();
    if (!session) return undefined;
    if (node instanceof DictItem) {
      return { session, target: dictionaryInspectTarget(node.dictName, node.dictIndex) };
    }
    if (node instanceof ClassItem || node instanceof HierarchyItem) {
      if (declineIfUnbound(node, 'Inspect')) return undefined;
      const dict = node instanceof HierarchyItem ? node.dictRef : this.state.dictIndex;
      const dictName = node instanceof HierarchyItem ? node.dictName : this.state.dictName;
      if (dict === undefined || dictName === undefined) return undefined;
      return { session, target: classInspectTarget(node.className, dict, dictName) };
    }
    if (node instanceof MethodItem) {
      const { className, dictIndex, dictName } = this.state;
      if (className === undefined || dictIndex === undefined || dictName === undefined) {
        return undefined;
      }
      return {
        session,
        target: methodInspectTarget(
          className,
          dictIndex,
          dictName,
          node.isMeta,
          node.info.selector,
        ),
      };
    }
    return undefined;
  }

  /** File out every class in a dictionary — definitions, comments and methods, in
   *  superclass-first order (the organizer's own ordering), behind a preamble that
   *  recreates the dictionary itself on a stone that lacks it. */
  async fileOutDictionary(node: DictItem): Promise<void> {
    const session = this.fileOutSession();
    if (!session) return;
    await this.runFileOut({
      title: `File Out ${node.dictName}`,
      defaultFileName: fileOutFileName(node.dictName),
      label: node.dictName,
      build: () =>
        composeFileOut(queries.fileOutHeader(session), [
          queries.fileOutDictionary(session, node.dictIndex),
        ]),
    });
  }

  /**
   * File out the classes of one class category — and of its sub-categories, matching
   * what the Classes pane shows for that row.
   *
   * Ordered superclass-first through the dictionary's file-out order, so a subclass
   * never precedes a superclass that shares the category. A superclass in the same
   * dictionary but a DIFFERENT category is not pulled in: the row names a category,
   * and silently exporting classes the user did not select would be a surprise. Such
   * a file needs its superclasses filed in first, exactly as a Jadeite package
   * file-out does.
   */
  async fileOutClassCategory(node: ClassCategoryItem): Promise<void> {
    const session = this.fileOutSession();
    if (!session) return;
    const dictIndex = this.state.dictIndex;
    if (dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a dictionary first.');
      return;
    }
    const inCategory = new Set(
      this.classCategoryEntries
        .filter((e) => categoryMatches(e.category, node.fullPath))
        .map((e) => e.className),
    );
    if (inCategory.size === 0) {
      void vscode.window.showWarningMessage(`"${node.fullPath}" has no classes to file out.`);
      return;
    }
    await this.runFileOut({
      title: `File Out ${node.fullPath}`,
      defaultFileName: fileOutFileName(node.fullPath),
      label: node.fullPath,
      build: () => {
        const ordered = queries
          .getDictionaryClassFileOutOrder(session, dictIndex)
          .filter((name) => inCategory.has(name));
        // The order query answers nothing at all for a dictionary that no longer
        // resolves — a `state.dictIndex` gone stale because the dictionary was removed
        // in another session, or a tree not yet refreshed — and answers a short list
        // when only some of the pane's classes are still there. Either way the filter
        // above quietly drops what it can't order, so without this the user is told
        // "Filed out Animals" over a file that is header-only or missing classes.
        // Raise instead, naming them, exactly as classFileOutBody does for one class.
        if (ordered.length !== inCategory.size) {
          const missing = [...inCategory].filter((name) => !ordered.includes(name)).sort();
          throw new Error(
            `Could not file out ${missing.length === 1 ? 'class' : 'classes'} ` +
              `${missing.join(', ')} — no longer in this dictionary. Refresh and try again.`,
          );
        }
        return composeFileOut(
          queries.fileOutHeader(session),
          ordered.map((name) => this.classFileOutBody(session, name, dictIndex)),
        );
      },
    });
  }

  /** File out one class — its definition, comment and every method. Reached from the
   *  Classes pane and from the Class Hierarchy pane, which carries its own dictionary
   *  (a superclass usually lives somewhere else). */
  async fileOutClass(node: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(node, 'File Out')) return;
    const session = this.fileOutSession();
    if (!session) return;
    const dict = node instanceof HierarchyItem ? node.dictRef : this.state.dictIndex;
    await this.runFileOut({
      title: `File Out ${node.className}`,
      defaultFileName: fileOutFileName(node.className),
      label: node.className,
      build: () =>
        composeFileOut(queries.fileOutHeader(session), [
          this.classFileOutBody(session, node.className, dict),
        ]),
    });
  }

  /**
   * File out one class as TONEL — Rowan's one-class-per-file format — for putting
   * base code in git (issue #616).
   *
   * Hidden on a stone without the Rowan machinery; the runtime guard covers the
   * command-palette route, which ignores the menu's `when` clause.
   *
   * The file carries the class definition, its comment and every method a Jasper
   * user can see, including the ones Rowan would file into another package's
   * `.extension.st`. See `queries/tonel/fileOutClassTonel.ts`.
   */
  async fileOutClassAsTonel(node: ClassItem | HierarchyItem): Promise<void> {
    if (declineIfUnbound(node, 'File Out as Tonel')) return;
    const session = this.fileOutSession();
    if (!session) return;
    if (!requireTonelAvailable(session)) return;
    const dict = node instanceof HierarchyItem ? node.dictRef : this.state.dictIndex;
    await this.runFileOut({
      title: `File Out ${node.className} (.st)`,
      defaultFileName: `${sanitizeFileNameStem(node.className)}.class.st`,
      label: `${node.className} (Tonel)`,
      filters: TONEL_FILE_OUT_FILTERS,
      build: () => {
        const tonel = queries.fileOutClassTonel(session, node.className, dict);
        if (isTonelFileOutError(tonel)) throw new Error(tonel);
        return tonel;
      },
    });
  }

  /** One class's file-out body, turning `fileOutClass`'s not-found sentinel into a
   *  raise — the caller is writing a file, and a `.gs` whose whole contents are
   *  "Class not found: X" is worse than a reported failure. */
  private classFileOutBody(
    session: ActiveSession,
    className: string,
    dict?: number | string,
  ): string {
    const source = queries.fileOutClass(session, className, dict);
    if (isClassNotFound(source)) throw new Error(source);
    return source;
  }

  /** File out every method in one method category (protocol) of the selected class. */
  async fileOutMethodCategory(node: MethodCategoryItem): Promise<void> {
    const session = this.fileOutSession();
    if (!session) return;
    const { className, dictIndex } = this.state;
    if (className === undefined || dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    // The computed ALL METHODS / SESSION METHODS rows are not categories the image
    // knows, so `fileOutCategory:` has nothing to look up. The menu keeps this
    // command off those rows; the guard covers the palette route.
    if (node.computed) {
      void vscode.window.showWarningMessage('That row is not a method category.');
      return;
    }
    const label = `${className} ${node.isMeta ? 'class' : 'instance'} ${SYMBOLS.menuPath.glyph} ${node.category}`;
    await this.runFileOut({
      title: `File Out ${node.category}`,
      defaultFileName: fileOutFileName(`${className}-${node.category}`),
      label,
      build: () =>
        composeFileOut(queries.fileOutHeader(session), [
          queries.fileOutMethodCategory(session, className, node.isMeta, node.category, dictIndex),
        ]),
    });
  }

  /**
   * File out the selected method rows — the Methods pane is multi-select, so this
   * takes a list, and Jadeite's equivalent files out the whole selection into one
   * file too.
   *
   * Methods only: no class definition goes into the file, so it reads back into a
   * stone that already has the class. That is the point of a method-level file-out —
   * shipping one fix without redefining the class (which would drop every method it
   * has, see the class-redefinition behaviour).
   */
  async fileOutMethods(nodes: MethodItem[]): Promise<void> {
    const session = this.fileOutSession();
    if (!session) return;
    if (nodes.length === 0) return;
    const { className, dictIndex } = this.state;
    if (className === undefined || dictIndex === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    const single = nodes.length === 1 ? nodes[0] : undefined;
    const label = single
      ? `${className}>>${single.info.selector}`
      : `${nodes.length} methods of ${className}`;
    await this.runFileOut({
      title: single ? `File Out ${single.info.selector}` : `File Out ${nodes.length} Methods`,
      defaultFileName: fileOutFileName(
        single ? `${className}-${single.info.selector}` : `${className}-methods`,
      ),
      label,
      build: () =>
        composeFileOut(
          queries.fileOutHeader(session),
          nodes.map((n) =>
            queries.fileOutMethod(session, className, n.isMeta, n.info.selector, dictIndex),
          ),
        ),
    });
  }

  // ── File in ─────────────────────────────────────────────────────────────────

  /**
   * Read a Topaz file back in — the return trip for the File Out entries above.
   *
   * Offered from the Dictionaries pane's toolbar and from a dictionary row, because
   * that is where the user just filed out from; the alternative was hunting for the
   * button on a session row in another view, or knowing the palette wording (#539).
   *
   * Session-scoped, not row-scoped, however it was reached: a file names its own
   * dictionaries, so filing in from the Animals row does not put anything in Animals.
   * Hence the row entry sitting in a group of its own below "File Out Dictionary…"
   * rather than beside it. The Explorer is already showing exactly one session, so
   * that is the one it files into and there is no "which session?" prompt — and with
   * nothing connected the target is undefined, which asks, as any other write does.
   */
  async fileIn(): Promise<void> {
    await fileInCommand(this.sessionManager, this.globalState, this.session());
  }

  // New Method, invoked from a category row → files into THAT category (including
  // a still-empty one, which the compile then creates on the server, so overlay
  // categories become real once they hold a method — a drop does the same, see
  // dragMoveToCategory). With no argument (palette)
  // it infers side/category from the current Methods-pane selection.
  async newMethod(target?: MethodCategoryItem): Promise<void> {
    if (target instanceof MethodCategoryItem) {
      // Computed ALL/SESSION rows aren't real categories → default category.
      await this.createNewMethod(
        target.isMeta,
        target.computed ? 'as yet unclassified' : target.category,
      );
      return;
    }
    if (this.state.className === undefined) {
      // The controller lost its className (e.g. a category click) but a class row
      // may still be highlighted — adopt it so "New Method" acts on what the user
      // sees selected (this also reloads its methods and hierarchy).
      const fromTree = this.selectedClassInTree();
      if (fromTree && !this.unlessBusy(() => this.selectClass(fromTree))) return;
    }
    if (this.state.className === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    // Honor the last-touched side, else default to the side the Methods pane is
    // currently showing (the instance/class title toggle) — a new method lands on
    // the side you're looking at.
    const isMeta = this.state.selectedIsMeta ?? this.showClassMethods;
    await this.createNewMethod(isMeta, this.categoryForNewMethod(isMeta));
  }

  // The category a new method on `isMeta` should file into: the one the Methods pane
  // has selected, whether that selection is a category row or a method inside it
  // (`recordMethodContext` stores both the same way). Only when the selection is on
  // the OTHER side — or there is none — does it fall back to the default; a category
  // is per-side, so an instance-side selection says nothing about a class-side method.
  //
  // Every new-method entry point asks this one question, so "New Method", "New
  // Instance Method" and "New Class Method" all read the same selection and file the
  // same place; they used to disagree, with the side-specific two always defaulting
  // (issue #532).
  private categoryForNewMethod(isMeta: boolean): string {
    return this.state.selectedIsMeta === isMeta && this.state.selectedMethodCategory
      ? this.state.selectedMethodCategory
      : 'as yet unclassified';
  }

  // "New Instance Method" / "New Class Method" pin the side; the category still comes
  // from the Methods-pane selection when it is on that side, and is the default one
  // otherwise (which then appears in the tree once the method is compiled).
  async newInstanceMethod(): Promise<void> {
    await this.createNewMethod(false, this.categoryForNewMethod(false));
  }

  async newClassMethod(): Promise<void> {
    await this.createNewMethod(true, this.categoryForNewMethod(true));
  }

  // VS Code gives extensions no access to the pane's own find box, so the class-scoped search
  // happens in GemStone Search, seeded with the class and the side the pane is showing.
  async searchClassMethods(isMeta = this.showClassMethods): Promise<void> {
    const className = this.state.className ?? this.selectedClassInTree()?.className;
    if (className === undefined) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    await vscode.commands.executeCommand('gemstone.search', classScopeSeed(className, isMeta));
  }

  // Open a blank method template for the given side + category. The method only
  // exists once the user saves (compile), so remember what to select and let the
  // post-compile refresh reveal it (see maybeRevealNewMethod).
  private async createNewMethod(isMeta: boolean, category: string): Promise<void> {
    const session = this.session();
    if (
      !session ||
      this.state.dictName === undefined ||
      this.state.className === undefined ||
      this.state.dictIndex === undefined
    ) {
      void vscode.window.showWarningMessage('Select a class first.');
      return;
    }
    // A new-method template editor is always writable (there's no existing
    // method to permission-check), so guard restricted classes here — otherwise
    // a save into e.g. a system/kernel class silently no-ops server-side.
    let writable = true;
    try {
      writable = queries.canClassBeWritten(session, this.state.className, this.state.dictIndex);
    } catch {
      /* session busy — let the compile itself report any failure */
    }
    if (!writable) {
      void vscode.window.showWarningMessage(
        `${this.state.className} is not writable in this repository — cannot add a method.`,
      );
      return;
    }
    // Snapshot the side's current selectors so the post-compile refresh can spot
    // the newly-added one and select it (the selector isn't known until save).
    this.pendingNewMethod = {
      className: this.state.className,
      dictIndex: this.state.dictIndex,
      isMeta,
      before: new Set(this.selectorsFor(isMeta, ALL_METHODS_CATEGORY).map((i) => i.selector)),
    };
    const uri = buildNewMethodUri(
      session.id,
      this.state.dictName,
      this.state.className,
      isMeta,
      category,
      0,
      this.state.dictIndex,
    );
    const doc = await vscode.workspace.openTextDocument(uri);
    // A preview tab, like a single-click navigation open: the next preview
    // replaces it, and it counts as the navigation editor (remembered below) so
    // "open to the side" doesn't mistake its group for the side group.
    await vscode.window.showTextDocument(doc, {
      viewColumn: vscode.ViewColumn.Active,
      preview: true,
    });
    this.placement.remember(uri);
  }

  // After a method compiles on the class we're showing, select a just-created
  // method (from the New Method "+") under its own category — so a brand-new
  // category shows the method selected. The focus sync for the method's new editor
  // reveals the same row (methodRowNode places it under its own category too).
  private maybeRevealNewMethod(): void {
    const pending = this.pendingNewMethod;
    if (
      !pending ||
      pending.className !== this.state.className ||
      pending.dictIndex !== this.state.dictIndex
    ) {
      return;
    }
    const added = this.selectorsFor(pending.isMeta, ALL_METHODS_CATEGORY).find(
      (i) => !pending.before.has(i.selector),
    );
    if (!added) return;
    this.pendingNewMethod = undefined;
    void this.revealMethodRow(pending.isMeta, added);
  }

  // ── Drag & drop ─────────────────────────────────────────────────────────────
  // Drag a method onto another category (move) or onto a class (copy). Both the
  // source method and any class drop-target live in the currently-shown
  // dictionary, so state.dictIndex scopes every lookup.

  // The method rows currently being dragged. VS Code does NOT carry a custom
  // DataTransferItem's content across DIFFERENT trees (methods → classes): the item
  // arrives with an empty string. So the DataTransfer is used only as a SIGNAL that a
  // method drag is in flight, and the actual payload is stashed here — both tree
  // drag/drop controllers share this one ExplorerController, so an in-memory hand-off
  // is reliable where serialization is not.
  private pendingMethodDrag: MethodDragPayload[] = [];

  setPendingMethodDrag(payloads: MethodDragPayload[]): void {
    this.pendingMethodDrag = payloads;
  }

  // Read AND clear the pending drag (a drag lands on exactly one drop target).
  takePendingMethodDrag(): MethodDragPayload[] {
    const p = this.pendingMethodDrag;
    this.pendingMethodDrag = [];
    return p;
  }

  // The class rows currently being dragged, stashed for the same reason the method
  // ones are: a DataTransferItem's content doesn't survive the trip between two
  // different trees, so the mime type is only the signal and this is the payload.
  private pendingClassDrag: ClassDragPayload[] = [];

  // The payload for dragging class rows out of the Classes pane. Only real class rows
  // travel — an ivar/classvar child of an expanded class is not a class.
  classDragPayloads(items: readonly ClassNode[]): ClassDragPayload[] {
    if (this.state.dictIndex === undefined) return [];
    const dictIndex = this.state.dictIndex;
    return items
      .filter((i): i is ClassItem => i instanceof ClassItem)
      .map((i) => ({
        className: i.className,
        category: this.categoryOfClass(i.className),
        dictIndex,
      }));
  }

  setPendingClassDrag(payloads: ClassDragPayload[]): void {
    this.pendingClassDrag = payloads;
  }

  takePendingClassDrag(): ClassDragPayload[] {
    const p = this.pendingClassDrag;
    this.pendingClassDrag = [];
    return p;
  }

  // Drop class rows on a Class Categories row → file each of them into that category
  // (`Class>>category:`, uncommitted like every other explorer write). This is the
  // drag counterpart of the browser's "Move Class to Category" pick list: the same
  // move, done where the user can already see both ends of it.
  async dragClassesToCategory(payloads: ClassDragPayload[], category: string): Promise<void> {
    const session = this.session();
    if (!session) return;
    const toMove = payloads.filter((p) => p.category !== category);
    if (toMove.length === 0) return;

    const moved: string[] = [];
    const failures: string[] = [];
    await runWithAutoCommitDeferred(
      session,
      'class drag',
      () => {
        for (const p of toMove) {
          try {
            // recategorizeClass reports a soft failure by RETURNING it ('Class not found:
            // …', 'Not a class: …'), so the answer has to be read, not just awaited.
            const result = queries.recategorizeClass(session, p.className, category, p.dictIndex);
            if (result.startsWith('Recategorized:')) moved.push(p.className);
            else failures.push(`${p.className}: ${result}`);
          } catch (e: unknown) {
            failures.push(`${p.className}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      },
      () => failures.length === 0,
    );

    if (moved.length > 0) {
      // The category now holds a class, so it exists on the server and no longer needs
      // the client-side overlay that kept an empty one visible.
      this.newClassCategories.delete(category);
      if (this.state.dictIndex !== undefined) {
        this.classCategoryEntries = queries.getClassesWithCategory(session, this.state.dictIndex);
      }
      this.categoryProvider.refresh();
      this.classProvider.refresh();
      this.syncTitles();
      // A class definition carries its category as a line of source, so an editor open
      // on one of these classes is now showing a category the class no longer has —
      // and saving that buffer would file the class straight back (the definition save
      // path applies its category line via recategorizeClass). Tell the file system the
      // documents changed so any open tab re-reads.
      for (const p of toMove.filter((m) => moved.includes(m.className))) {
        this.notifyClassDefinitionChanged(session.id, p.className, p.dictIndex);
      }
    }

    if (failures.length > 0) {
      void vscode.window.showErrorMessage(
        `Move to class category failed — ${failures.join('; ')}.` +
          (moved.length > 0 ? ` Moved: ${moved.join(', ')}.${heldBackNote(session.id)}` : ''),
      );
    } else if (moved.length > 0) {
      void vscode.window.showInformationMessage(
        moved.length === 1
          ? `Moved ${moved[0]} to class category '${category}'.`
          : `Moved ${moved.length} classes to class category '${category}'.`,
      );
    }
  }

  dragPayload(item: MethodItem): MethodDragPayload | undefined {
    if (
      this.state.className === undefined ||
      this.state.dictName === undefined ||
      this.state.dictIndex === undefined
    ) {
      return undefined;
    }
    return {
      selector: item.info.selector,
      isMeta: item.isMeta,
      category: item.info.category,
      className: this.state.className,
      dictName: this.state.dictName,
      dictIndex: this.state.dictIndex,
    };
  }

  // Drop on a method category → recategorize each dragged method there.
  //
  // The target can be a still-empty category from the "+" button, which lives only in the
  // client overlay: `recategorizeMethod` creates it on the stone when it is missing, so a
  // drop makes an overlay category real exactly as compiling a method into it does. Without
  // that, the move answered classErrMethCatNotFound over a row the pane was showing.
  async dragMoveToCategory(payloads: MethodDragPayload[], category: string): Promise<void> {
    const session = this.session();
    if (!session) return;
    const toMove = payloads.filter((p) => p.category !== category);
    if (toMove.length === 0) return;

    // Snapshot the slots before moving: a method slot's captured state carries its CATEGORY
    // as well as its source, so the ordinary method-edit reversal puts the category back
    // (#434). One entry for the whole drop -- the user dragged once.
    const slots = toMove.map((p) => ({
      dict: p.dictIndex,
      className: p.className,
      isMeta: p.isMeta,
      selector: p.selector,
      environmentId: 0,
    }));
    const recording = beginMethodEdit(session, slots);

    // A refusal is reported and the rest still move. The commit waits for a drop that landed
    // whole, so a half-moved selection stays out of the repository.
    const moved: typeof slots = [];
    const failures: (MethodDragPayload & { reason: string })[] = [];
    await runWithAutoCommitDeferred(
      session,
      'method drag',
      () => {
        for (const [i, p] of toMove.entries()) {
          try {
            queries.recategorizeMethod(
              session,
              p.className,
              p.isMeta,
              p.selector,
              category,
              p.dictIndex,
            );
            moved.push(slots[i]);
          } catch (e: unknown) {
            failures.push({
              ...p,
              reason: readableStoneReason(e instanceof Error ? e.message : String(e)),
            });
          }
        }
      },
      () => failures.length === 0,
    );
    if (moved.length > 0) this.reloadIfCurrent(moved[0].className, moved[0].dict);

    const label =
      moved.length === 1
        ? `Move ${slotLabel(moved[0])} to '${category}'`
        : `Move ${moved.length} methods to '${category}'`;
    const after = recording && moved.length > 0 ? readMethodSlotState(session, moved) : undefined;
    const entry = after && recording ? recording.commit(label, after, moved) : undefined;

    if (failures.length > 0) {
      notifyUndoableFailure(
        methodDropReport({
          verb: 'move',
          from: toMove[0].className,
          to: `'${category}'`,
          done: moved,
          failed: failures,
        }) + (moved.length > 0 ? heldBackNote(session.id) : ''),
        entry,
      );
      return;
    }
    const message =
      toMove.length === 1
        ? `Moved #${toMove[0].selector} to '${category}'.`
        : `Moved ${toMove.length} methods to '${category}'.`;
    notifyUndoable(message, entry);
  }

  /** Announce that `className`'s definition source changed in the stone. Best-effort: a
   *  name the URI builder rejects (one carrying a '/') throws rather than losing the whole
   *  operation over a document that may not even be open. */
  private notifyClassDefinitionChanged(
    sessionId: number,
    className: string,
    dictIndex: number,
  ): void {
    if (!this.notifyDocumentChanged || this.state.dictName === undefined) return;
    try {
      this.notifyDocumentChanged(
        buildClassDefinitionUri(sessionId, this.state.dictName, className, dictIndex),
      );
    } catch {
      /* an unrepresentable name has no URI to refresh */
    }
  }

  // Drop on a class → ask whether to MOVE (relocate, remove from source, with a
  // preview) or COPY (duplicate into the target, immediate). VS Code's tree drag/drop
  // API exposes no modifier-key state, so a plain-vs-shift distinction is impossible;
  // this QuickPick is the copy/move choice a modifier would otherwise carry.
  async dragToClass(payloads: MethodDragPayload[], targetClass: string): Promise<void> {
    const fresh = payloads.filter((p) => p.className !== targetClass);
    if (fresh.length === 0) return;
    const n = fresh.length;
    const noun = n === 1 ? `#${fresh[0].selector}` : `${n} methods`;
    const MOVE = `Move here (remove from source)`;
    const COPY = `Copy here (keep original)`;
    const choice = await vscode.window.showQuickPick([MOVE, COPY], {
      title: `Drop ${noun} onto ${targetClass}`,
      placeHolder: `Move or copy ${noun} to ${targetClass}?`,
    });
    if (choice === MOVE) await this.dragMoveToClass(fresh, targetClass);
    else if (choice === COPY) await this.dragCopyToClass(fresh, targetClass);
  }

  // Relocate the dragged methods into targetClass through the move-method refactoring
  // (preview → apply, no commit). Grouped by source side so an instance→instance and a
  // class→class move each run on their own side.
  async dragMoveToClass(payloads: MethodDragPayload[], targetClass: string): Promise<void> {
    const session = this.session();
    if (!session) return;
    // The drop target is a class row in the CURRENTLY-shown dictionary.
    await this.runMoveToClass(
      session,
      payloads.filter((p) => p.className !== targetClass),
      targetClass,
      this.state.dictName,
      this.state.dictIndex,
      false,
    );
  }

  // Run the move for the selected rows, grouped by source side (so a mixed
  // instance/class selection each moves on its own side), then reveal the first moved
  // method in its NEW class so the result is visible (otherwise a move looks like
  // "nothing happened"). `flipSide` moves to the OTHER side of the SAME class.
  private async runMoveToClass(
    session: ActiveSession,
    payloads: MethodDragPayload[],
    targetClass: string,
    targetDictName: string | undefined,
    targetDictIndex: number | undefined,
    flipSide: boolean,
  ): Promise<void> {
    if (payloads.length === 0) return;
    let reveal: { selector: string; isMeta: boolean } | undefined;
    // No deferred region here: each engine call opens its own preview panel, a webview, and
    // a region across those would hold back every save made while they are up. A mixed
    // selection is two approved applies, so it commits twice.
    for (const isMeta of [false, true]) {
      const group = payloads.filter((p) => p.isMeta === isMeta);
      if (group.length === 0) continue;
      const outcome = await moveMethod({
        session,
        sourceClass: group[0].className,
        selectors: group.map((p) => p.selector),
        isMeta,
        targetName: flipSide ? group[0].className : targetClass,
        toMeta: flipSide ? !isMeta : isMeta,
        dict: group[0].dictIndex,
        // A side flip stays in the source's own dictionary; a drop lands in the dictionary
        // whose row the user dropped onto. Either way the target is named, never guessed
        // from the symbol list -- a shadowed class name would send the method to a
        // stranger's class and delete it from the source (#396).
        targetDict: flipSide ? group[0].dictIndex : targetDictIndex,
      });
      if (outcome && outcome.moved.length > 0 && !reveal) {
        reveal = { selector: outcome.moved[0], isMeta: outcome.toMeta };
      }
      // The move preview panel has resolved and is disposing itself, which surfaces the tab
      // beside it. Claimed HERE, before the reveal below is awaited, so the claim exists by the
      // time that activation arrives -- otherwise the follow drags the Explorer onto that tab's
      // dictionary, and a move into another dictionary lands the user back in the one they
      // dragged FROM (#396). This path reveals through revealClass rather than
      // refreshAfterClassReshape, which is why it needs its own claim.
      if (outcome) this.claimNextEditorActivation();
    }
    if (reveal && targetDictName !== undefined && targetDictIndex !== undefined) {
      await this.revealClass(targetDictName, targetDictIndex, targetClass, {
        revealMethod: reveal,
      });
    }
  }

  // Drop on a class → copy each dragged method into it (preserving source + category).
  async dragCopyToClass(payloads: MethodDragPayload[], targetClass: string): Promise<void> {
    const session = this.session();
    if (!session) return;
    const toCopy = payloads.filter((p) => p.className !== targetClass);
    if (toCopy.length === 0) return;
    // The query answers a refusal it can see (a method or class not found) as a sentence rather
    // than raising, so the answer is read. A refusal is reported and the rest are still copied;
    // the commit waits for a drop that landed whole.
    const copied: MethodDragPayload[] = [];
    const failures: (MethodDragPayload & { reason: string })[] = [];
    await runWithAutoCommitDeferred(
      session,
      'method copy',
      () => {
        for (const p of toCopy) {
          let result: string;
          try {
            result = queries.copyMethodToClass(
              session,
              p.className,
              targetClass,
              p.isMeta,
              p.selector,
              0,
              p.dictIndex,
            );
          } catch (e: unknown) {
            result = e instanceof Error ? e.message : String(e);
          }
          if (result.startsWith('Copied:')) copied.push(p);
          else failures.push({ ...p, reason: readableStoneReason(result) });
        }
      },
      () => failures.length === 0,
    );
    if (copied.length > 0) this.reloadIfCurrent(targetClass, copied[0].dictIndex);

    if (failures.length > 0) {
      void vscode.window.showErrorMessage(
        methodDropReport({
          verb: 'copy',
          from: toCopy[0].className,
          to: targetClass,
          done: copied,
          failed: failures,
        }) + (copied.length > 0 ? heldBackNote(session.id) : ''),
      );
      return;
    }
    void vscode.window.showInformationMessage(
      toCopy.length === 1
        ? `Copied #${toCopy[0].selector} to ${targetClass}.`
        : `Copied ${toCopy.length} methods to ${targetClass}.`,
    );
  }

  // Right-click "Move Method to Class…": pick a target from ALL classes in the image
  // (not just the visible ones — the point of Move is to relocate anywhere, including
  // classes outside the Explorer's current dictionary/category), then move + reveal.
  async moveMethodsToClassPrompt(items: MethodItem[]): Promise<void> {
    const session = this.session();
    if (!session) return;
    const payloads = this.dragPayloads(items);
    if (payloads.length === 0) return;
    const source = payloads[0].className;
    const sourceDict = payloads[0].dictIndex;

    const entries = await loadAllClassNames(session);
    if (!entries) return;
    // Drop only the source class's OWN entry (a same-named class in another dictionary
    // is a legitimate, distinct target), then sort alphabetically (class name, then
    // dictionary). The picker itself prefix-filters as the user types (see
    // pickClassByPrefix) so the list reads sensibly rather than fuzzy-substring.
    const sorted = entries
      .filter((e) => !(e.className === source && e.dictIndex === sourceDict))
      .sort(
        (a, b) => a.className.localeCompare(b.className) || a.dictName.localeCompare(b.dictName),
      );
    const target = await pickClassByPrefix(
      sorted,
      `Move ${payloads.length === 1 ? `#${payloads[0].selector}` : `${payloads.length} methods`} from ${source} to…`,
    );
    if (!target) return;
    await this.runMoveToClass(
      session,
      payloads,
      target.className,
      target.dictName,
      target.dictIndex,
      false,
    );
  }

  // Right-click "Move to Class/Instance Side": relocate the selected method rows to
  // the OTHER side of their own class (instance↔class), then reveal them there.
  async moveMethodsToOtherSide(items: MethodItem[]): Promise<void> {
    const session = this.session();
    if (!session) return;
    const payloads = this.dragPayloads(items);
    if (payloads.length === 0) return;
    await this.runMoveToClass(
      session,
      payloads,
      payloads[0].className,
      this.state.dictName,
      this.state.dictIndex,
      true,
    );
  }

  // Map selected method rows to drag payloads (skipping non-method nodes).
  dragPayloads(items: readonly MethodNode[]): MethodDragPayload[] {
    const out: MethodDragPayload[] = [];
    for (const item of items) {
      if (item instanceof MethodItem) {
        const p = this.dragPayload(item);
        if (p) out.push(p);
      }
    }
    return out;
  }

  // Reload the method list when the class just mutated is the one on screen.
  private reloadIfCurrent(className: string, dictIndex: number): void {
    const session = this.session();
    if (!session || this.state.className !== className || this.state.dictIndex !== dictIndex)
      return;
    this.envLines = queries.getClassEnvironments(session, dictIndex, className, this.maxEnv());
    this.methodProvider.refresh();
    this.syncTitles();
  }

  // ── Indicator actions (▲ / ▼ / senders / implementors) ──────────────────────

  private sessionId(): number | undefined {
    return this.session()?.id;
  }

  implementorsOf(selector: string): void {
    const sessionId = this.sessionId();
    if (sessionId === undefined) return;
    void vscode.commands.executeCommand('gemstone.implementorsOfSelector', { selector, sessionId });
  }

  sendersOf(selector: string): void {
    const sessionId = this.sessionId();
    if (sessionId === undefined) return;
    void vscode.commands.executeCommand('gemstone.sendersOfSelector', { selector, sessionId });
  }

  // ▲ arrow: implementations of this selector up the superclass chain.
  // ▼ arrow: overrides of this selector down in the subclasses.
  private hierarchy(selector: string, isMeta: boolean, direction: 'up' | 'down'): void {
    const sessionId = this.sessionId();
    if (
      sessionId === undefined ||
      this.state.className === undefined ||
      this.state.dictIndex === undefined
    ) {
      return;
    }
    void vscode.commands.executeCommand('gemstone.hierarchyImplementorsOf', {
      selector,
      className: this.state.className,
      dictIndex: this.state.dictIndex,
      isMeta,
      direction,
      sessionId,
    });
  }

  superImplementors(selector: string, isMeta: boolean): void {
    this.hierarchy(selector, isMeta, 'up');
  }

  subOverrides(selector: string, isMeta: boolean): void {
    this.hierarchy(selector, isMeta, 'down');
  }

  // ── External-compile refresh ────────────────────────────────────────────────
  // The gemstone:// file-system provider fires events after a method or class is
  // compiled (Save). When it's the class we're showing, reload so the new method
  // / class appears in the panels without a manual refresh.

  onExternalMethodCompiled(sessionId: number, className: string, selector?: string): void {
    // Refresh any open method-history viewer for this method first — independent of
    // what the explorer currently has selected (the panel outlives the selection).
    // The compile event carries the selector when the URI had one, so only the panel
    // for the method that actually changed re-fetches.
    this.refreshOpenMethodHistoryPanels(sessionId, className, selector);
    // An expanded method shows its source again as compiled.
    this.forgetSourceReads();

    const session = this.session();
    const dictIndex = this.state.dictIndex;
    if (
      !session ||
      session.id !== sessionId ||
      this.state.className !== className ||
      dictIndex === undefined
    ) {
      return;
    }
    // Read in turn rather than at once: the save has just started its class sync, and a read
    // that ran at once was refused while the sync held the session, leaving the method out
    // of the panes. A newer save's read takes this one back.
    this.compileReload = renewed(this.compileReload);
    const withdraw = this.compileReload.token;
    const paneId = this._sideBySideOpen ? VIEW_INSTANCE_METHODS : VIEW_METHODS;
    void this.inReadOrderWaiting(paneId, withdraw, async (wait) => {
      const envLines = await queries.getClassEnvironmentsAsync(
        session,
        dictIndex,
        className,
        this.maxEnv(),
        wait,
      );
      if (
        withdraw.isCancellationRequested ||
        this.session() !== session ||
        this.state.className !== className ||
        this.state.dictIndex !== dictIndex
      )
        return;
      this.envLines = envLines;
      this.methodProvider.refresh();
      this.syncTitles();
      this.maybeRevealNewMethod();
    }).catch((e: unknown) => {
      if (!(e instanceof NbCancelledError))
        logWarning(`Explorer reload after a method save failed: ${messageOf(e)}`);
    });
  }

  private compileReload = new vscode.CancellationTokenSource();

  /**
   * A class comment was saved, so that class's row may have gained or lost its
   * 📖 button. Flip the one entry and redraw; `ClassProvider.getChildren`
   * rebuilds every `ClassItem` from scratch, so the redraw is enough once the
   * commented set says the right thing.
   *
   * Reassigns through the `classCategoryEntries` accessor rather than mutating
   * the entry in place, because the setter is what derives `commentedClasses` —
   * an in-place mutation would redraw a row whose set still said "uncommented",
   * which is exactly the failure the accessor exists to prevent. A local flip
   * also avoids re-running `getClassesWithCategory` over the whole dictionary
   * (769 classes in Globals) on every comment save.
   *
   * No-ops unless the save was in the session and dictionary the panes are
   * showing, the way onExternalClassCompiled guards itself: a class the current
   * entries don't list has no row to flip.
   */
  onClassCommentSaved(
    sessionId: number,
    dictName: string,
    className: string,
    hasComment: boolean,
  ): void {
    const session = this.session();
    if (!session || session.id !== sessionId || this.state.dictName !== dictName) return;
    const entries = this.classCategoryEntries;
    const entry = entries.find((e) => e.className === className);
    if (!entry || entry.hasComment === hasComment) return;
    this.classCategoryEntries = entries.map((e) =>
      e.className === className ? { ...e, hasComment } : e,
    );
    this.classProvider.refresh();
  }

  async onExternalClassCompiled(
    sessionId: number,
    className: string,
    dictName?: string,
    // The compiled definition's SymbolList position, when its editor tab carried one.
    dictIndex?: number,
    // Saved from the New Class template: select the class's own category, so the new class
    // shows up where the user filed it.
    fromNewClassTemplate = false,
  ): Promise<void> {
    const since = this.commandStart();
    const session = this.session();
    const shownDict = this.state.dictIndex;
    if (!session || session.id !== sessionId || shownDict === undefined) return;
    const listing = await this.reloadShownListing(session);
    if (this.session() !== session || this.state.dictIndex !== shownDict) return;
    this.categoryProvider.refresh();
    this.classProvider.refresh();
    // If the compiled class lives in the current dictionary, select it so the
    // freshly-created class is highlighted and its methods load. A class of the same NAME in
    // the current dictionary is not enough when the definition says it was compiled in
    // another one: two dictionaries can each bind a class of that name (#396). A New Class
    // save carries no position, only the dictionary's name, so that is what it is checked by.
    const compiledInCurrentDict =
      dictIndex !== undefined
        ? dictIndex === this.state.dictIndex
        : dictName === undefined || dictName === this.state.dictName;
    if (
      compiledInCurrentDict &&
      this.classCategoryEntries.some((e) => e.className === className) &&
      this.state.dictName !== undefined
    ) {
      void this.revealClass(this.state.dictName, shownDict, className, {
        since,
        selectOwnCategory: fromNewClassTemplate,
        listing: listing && selectionOf(listing),
      });
      return;
    }
    // Otherwise the class was created in a dictionary other than the selected one
    // — e.g. a new class whose `inDictionary:` names a different dictionary. Jump
    // the explorer to where the class actually lives so it's revealed there,
    // rather than leaving the panes on a dictionary that doesn't contain it.
    const shown = { dictIndex: this.state.dictIndex, className: this.state.className };
    void this.resolveClassDictAsync(session, className, dictName, dictIndex)
      .catch(() => undefined)
      .then((resolved) => {
        // The lookup yields, so the user may have switched sessions, or clicked elsewhere, meanwhile.
        if (this.session() !== session) return;
        if (this.state.dictIndex !== shown.dictIndex || this.state.className !== shown.className) {
          return;
        }
        if (resolved) {
          void this.revealClass(resolved.dictName, resolved.dictIndex, className, {
            since,
            selectOwnCategory: fromNewClassTemplate,
          });
        } else {
          this.syncTitles();
        }
      });
  }
}

// ── Providers ─────────────────────────────────────────────────────────────────

abstract class RefreshableProvider<T> implements vscode.TreeDataProvider<T> {
  protected _onDidChangeTreeData = new vscode.EventEmitter<T | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  // With an element, only that row and what is under it are asked for again.
  refresh(element?: T): void {
    this._onDidChangeTreeData.fire(element);
  }
  abstract getChildren(element?: T): T[] | Promise<T[]>;
  getTreeItem(element: T): vscode.TreeItem {
    return element as unknown as vscode.TreeItem;
  }
}

// Lead a pane's root rows with a filter chip when a filter is active, so every
// filterable pane shows (and can clear) its filter the same way (see
// FilterChipItem / MethodProvider). Panes render the chip identically because the
// chip carries its own view id.
function withFilterChip<T>(
  viewId: string,
  ctl: ExplorerController,
  rows: T[],
): (T | FilterChipItem)[] {
  const filter = ctl.getFilter(viewId);
  return filter === undefined ? rows : [new FilterChipItem(viewId, filter), ...rows];
}

class DictProvider extends RefreshableProvider<DictItem | FilterChipItem> {
  constructor(private readonly ctl: ExplorerController) {
    super();
  }
  // Flat list — every row is a root. getParent is required for TreeView.reveal.
  getParent(): DictItem | undefined {
    return undefined;
  }
  getChildren(element?: DictItem | FilterChipItem): (DictItem | FilterChipItem)[] {
    if (element) return [];
    const names = this.ctl.dictionaryNamesToShow();
    if (!names) return [];
    const rows = names
      .map((name, i) => new DictItem(name, i + 1))
      .filter((d) => filterMatches(d.dictName, this.ctl.getFilter(VIEW_DICTS)));
    return withFilterChip(VIEW_DICTS, this.ctl, rows);
  }
}

class CategoryProvider extends RefreshableProvider<ClassCategoryItem | FilterChipItem> {
  constructor(private readonly ctl: ExplorerController) {
    super();
  }
  getParent(element: ClassCategoryItem | FilterChipItem): ClassCategoryItem | undefined {
    if (element instanceof FilterChipItem) return undefined;
    return this.ctl.categoryParent(element.fullPath);
  }
  getChildren(
    element?: ClassCategoryItem | FilterChipItem,
  ): (ClassCategoryItem | FilterChipItem)[] {
    if (this.ctl.state.dictName === undefined || element instanceof FilterChipItem) return [];
    if (!element) {
      // While filtering, drop the tree and list matching full category paths flat.
      const rows = this.ctl.categoryFilterActive()
        ? this.ctl.filteredCategoryPaths().map((p) => new ClassCategoryItem(p, p, false))
        : this.ctl
            .categoryChildren(undefined)
            .map((n) => new ClassCategoryItem(n.segment, n.fullPath, n.hasChildren));
      return withFilterChip(VIEW_CATEGORIES, this.ctl, rows);
    }
    return this.ctl
      .categoryChildren(element.fullPath)
      .map((n) => new ClassCategoryItem(n.segment, n.fullPath, n.hasChildren));
  }
}

class ClassProvider extends RefreshableProvider<ClassNode | FilterChipItem> {
  constructor(private readonly ctl: ExplorerController) {
    super();
  }
  getParent(element: ClassNode | FilterChipItem): ClassNode | undefined {
    if (element instanceof IvarItem) return new VarSideItem(element.className, false);
    if (element instanceof ClassVarItem) return new VarSideItem(element.className, true);
    if (element instanceof VarSideItem) return new ClassItem(element.className);
    return undefined;
  }
  async getChildren(element?: ClassNode | FilterChipItem): Promise<(ClassNode | FilterChipItem)[]> {
    if (this.ctl.state.dictName === undefined || element instanceof FilterChipItem) return [];
    if (!element) {
      const rows = this.ctl.classNames().map((n) => {
        const item = new ClassItem(
          n,
          this.ctl.classHasDefinedVars(n),
          this.ctl.classVersion(n),
          this.ctl.classHasComment(n),
        );
        this.ctl.decorateTestRow(item, this.ctl.state.dictName, n);
        return item;
      });
      return withFilterChip(VIEW_CLASSES, this.ctl, rows);
    }
    // A class with variables of either kind expands to BOTH the "instance variables"
    // and "class variables" side nodes (like the Methods pane's sides), the empty one
    // as an empty state that still hosts its inline "+" (#499). A class with none has
    // no chevron and so is never asked for children.
    if (element instanceof ClassItem) {
      const row = await this.ctl.classRow(element.className);
      return variableSides(row.instVarNames, row.classVarNames).map(
        (side) => new VarSideItem(element.className, side.isMeta, side.names.length === 0),
      );
    }
    // A side node expands to its variable rows (each with an inline rename pencil).
    if (element instanceof VarSideItem) {
      const row = await this.ctl.classRow(element.className);
      return element.isMeta
        ? row.classVarNames.map((cv) => new ClassVarItem(element.className, cv))
        : row.instVarNames.map((iv) => new IvarItem(element.className, iv, row.ivarsCanMoveDown));
    }
    return [];
  }
}

class HierarchyProvider extends RefreshableProvider<HierarchyItem> {
  constructor(private readonly ctl: ExplorerController) {
    super();
  }
  getParent(element: HierarchyItem): HierarchyItem | undefined {
    return this.ctl.hierarchyParent(element);
  }
  getChildren(element?: HierarchyItem): HierarchyItem[] {
    return this.ctl.hierarchyChildren(element);
  }
}

class MethodProvider extends RefreshableProvider<MethodNode> {
  // `sideBySide`: the side this side-by-side pane is fixed to; such a pane has rows only
  // while they are open. Undefined for the Explorer's Methods pane, which follows its toggle.
  constructor(
    private readonly ctl: ExplorerController,
    private readonly sideBySide?: boolean,
  ) {
    super();
  }
  private get viewId(): string {
    if (this.sideBySide === undefined) return VIEW_METHODS;
    return this.sideBySide ? VIEW_CLASS_METHODS : VIEW_INSTANCE_METHODS;
  }
  private marked<T extends MethodNode>(rows: T[]): T[] {
    if (this.sideBySide !== undefined)
      for (const row of rows)
        if (row instanceof MethodItem) row.showInSideBySide(this.ctl.state.className ?? '');
    return rows;
  }
  // Walk up the category ▸ selector tree so TreeView.reveal can locate a method
  // row (used by editor-focus → navigator sync). The instance/class side is a
  // title-bar toggle, not a tree level, so a category is a root. Nodes match by
  // their stable ids, so freshly-built parents resolve to the rendered ones.
  getParent(element: MethodNode): MethodNode | undefined {
    if (element instanceof MethodSourceLineItem) return element.method;
    if (element instanceof MethodItem) {
      if (element.displayCategory === undefined) return undefined;
      const computed =
        element.displayCategory === ALL_METHODS_CATEGORY ||
        element.displayCategory === SESSION_METHODS_CATEGORY;
      return new MethodCategoryItem(element.isMeta, element.displayCategory, computed);
    }
    // Category rows and the filter chip are roots.
    return undefined;
  }
  // Only a method's own rows (its source lines) take a read; every other level is at hand.
  getChildren(element: MethodItem): MethodNode[] | Promise<MethodNode[]>;
  getChildren(element?: Exclude<MethodNode, MethodItem>): MethodNode[];
  getChildren(element?: MethodNode): MethodNode[] | Promise<MethodNode[]>;
  getChildren(element?: MethodNode): MethodNode[] | Promise<MethodNode[]> {
    if (this.ctl.state.className === undefined) return [];
    if (this.sideBySide !== undefined && !this.ctl.sideBySideOpen) return [];
    // Left empty for its welcome message, which offers the way back (package.json viewsWelcome).
    if (this.sideBySide === undefined && this.ctl.sideBySideOpen) return [];

    if (!element) {
      // Roots are the active side's rows. Filtering respects the grouping setting:
      // categories off → a flat list of matching selectors; categories on → the
      // category structure, pruned to categories that contain a match (see
      // methodCategories). An empty filter is a no-op.
      const isMeta = this.sideBySide ?? this.ctl.showClassMethods;
      const filter = this.ctl.getFilter(this.viewId);
      const grouped =
        this.sideBySide === undefined
          ? this.ctl.groupMethodsByCategory()
          : this.ctl.sideBySideGrouped();
      const rows: MethodNode[] = !grouped
        ? this.marked(this.ctl.flatMethods(isMeta, filter))
        : this.ctl.methodCategories(isMeta, filter);
      // While filtering, lead with a filter chip (funnel row + inline ×) so the
      // active filter reads distinctly from the method rows and can be cleared
      // here — the same helper the other three panes use.
      return withFilterChip(this.viewId, this.ctl, rows);
    }
    if (element instanceof MethodCategoryItem) {
      const filter = this.ctl.getFilter(this.viewId);
      // When the CATEGORY NAME is what matched the filter, show everything inside it
      // (#387). Filtering the selectors too would render the category the user
      // just searched for as an empty folder, since its methods generally do not start
      // with their category's name.
      const nameMatched =
        filter !== undefined && this.ctl.methodCategoryMatchesFilter(element.category, filter);
      return this.ctl
        .selectorsFor(element.isMeta, element.category)
        .filter(
          (info) =>
            filter === undefined ||
            nameMatched ||
            this.ctl.methodMatchesFilter(element.isMeta, info.selector, filter),
        )
        .map((info) => {
          const item = new MethodItem(
            element.isMeta,
            info,
            element.category,
            this.ctl.methodSourceUri(element.isMeta, info),
            this.ctl.ivarAccessMark(element.isMeta, info.selector, filter),
          );
          this.ctl.decorateTestRow(
            item,
            this.ctl.state.dictName,
            this.ctl.state.className ?? '',
            info.selector,
            element.isMeta,
          );
          return this.marked([item])[0];
        });
    }
    if (element instanceof MethodItem && element.inSideBySidePane)
      return this.ctl.methodSourceLines(element);
    return [];
  }
}

// ── Drag & drop controllers ─────────────────────────────────────────────────

// Methods pane: drag a method; drop it on another category to MOVE it there.
export class MethodDragAndDrop implements vscode.TreeDragAndDropController<MethodNode> {
  readonly dragMimeTypes = [METHOD_MIME];
  readonly dropMimeTypes = [METHOD_MIME];
  constructor(private readonly ctl: ExplorerController) {}

  handleDrag(source: readonly MethodNode[], dataTransfer: vscode.DataTransfer): void {
    // Carry ALL selected method rows (multi-select is enabled on this view), so a
    // drag can move/copy several methods at once.
    const payloads = this.ctl.dragPayloads(source);
    // Stash the payload in the shared controller (survives cross-tree; a DataTransfer
    // value does not) and set the mime only as a SIGNAL so the Classes/Methods drop
    // controllers accept the drop and know it's ours.
    this.ctl.setPendingMethodDrag(payloads);
    if (payloads.length > 0) {
      dataTransfer.set(METHOD_MIME, new vscode.DataTransferItem('gemstone-method-drag'));
    }
  }

  async handleDrop(
    target: MethodNode | undefined,
    dataTransfer: vscode.DataTransfer,
  ): Promise<void> {
    if (!dataTransfer.get(METHOD_MIME)) return;
    const payloads = this.ctl.takePendingMethodDrag();
    if (payloads.length === 0) return;
    // Resolve the drop's target category: a real category row, or the category
    // of the method row it landed on. Dropping on a side/computed row is ignored.
    let category: string | undefined;
    if (target instanceof MethodCategoryItem && !target.computed) category = target.category;
    else if (target instanceof MethodItem) category = target.info.category;
    if (!category) return;
    // From one side's pane to the other's: a move here only recategorizes, so it would
    // file the method under the other side's category name on its own side.
    if (target instanceof MethodCategoryItem || target instanceof MethodItem) {
      if (payloads.some((p) => p.isMeta !== target.isMeta)) {
        void vscode.window.showInformationMessage(
          `To move a method to the ${target.isMeta ? 'class' : 'instance'} side, right-click it and choose Move to Class/Instance Side.`,
        );
        return;
      }
    }
    await this.ctl.dragMoveToCategory(payloads, category);
  }
}

// Classes pane: DRAG class rows out (onto a Class Categories row, to refile them),
// and accept dragged method(s), MOVING or COPYING them into the dropped-on class (a
// QuickPick asks which — the drag/drop API has no modifier-key signal).
export class ClassDragAndDrop implements vscode.TreeDragAndDropController<ClassNode> {
  readonly dragMimeTypes = [CLASS_MIME];
  readonly dropMimeTypes = [METHOD_MIME];
  constructor(private readonly ctl: ExplorerController) {}

  handleDrag(source: readonly ClassNode[], dataTransfer: vscode.DataTransfer): void {
    // Same hand-off as the method drag: the payload lives on the shared controller
    // (a DataTransfer value does not survive the trip to another tree) and the mime
    // is only the signal that tells the Categories drop controller this is ours.
    const payloads = this.ctl.classDragPayloads(source);
    this.ctl.setPendingClassDrag(payloads);
    if (payloads.length > 0) {
      dataTransfer.set(CLASS_MIME, new vscode.DataTransferItem('gemstone-class-drag'));
    }
  }

  async handleDrop(
    target: ClassNode | undefined,
    dataTransfer: vscode.DataTransfer,
  ): Promise<void> {
    // Resolve the owning class from ANY class-pane node — the class row itself OR a
    // child (its instance/class variable-side node, an ivar/classvar row) — so a drop
    // onto an EXPANDED class (showing its variables) still lands on that class rather
    // than being silently ignored. Every ClassNode carries `className`.
    const targetClass = target?.className;
    if (!dataTransfer.get(METHOD_MIME)) return;
    const payloads = this.ctl.takePendingMethodDrag();
    if (!targetClass || payloads.length === 0) return;
    await this.ctl.dragToClass(payloads, targetClass);
  }
}

// Class Categories pane: accept dragged class row(s) and file them into the
// dropped-on category. Drop-only — categories themselves aren't draggable.
export class CategoryDropController implements vscode.TreeDragAndDropController<
  ClassCategoryItem | FilterChipItem
> {
  readonly dragMimeTypes: readonly string[] = [];
  readonly dropMimeTypes = [CLASS_MIME];
  constructor(private readonly ctl: ExplorerController) {}

  handleDrag(): void {
    /* class categories aren't draggable */
  }

  async handleDrop(
    target: ClassCategoryItem | FilterChipItem | undefined,
    dataTransfer: vscode.DataTransfer,
  ): Promise<void> {
    if (!dataTransfer.get(CLASS_MIME)) return;
    const payloads = this.ctl.takePendingClassDrag();
    // The filter chip is a control, not a category, and dropping on empty space has
    // no category to name — both are ignored rather than guessed at. The FULL dashed
    // path is the category, not the row's own segment: dropping on "Core" under
    // "Announcements" files into "Announcements-Core".
    if (!(target instanceof ClassCategoryItem) || payloads.length === 0) return;
    await this.ctl.dragClassesToCategory(payloads, target.fullPath);
  }
}

// ── Registration ──────────────────────────────────────────────────────────────

// A pane, as far as committing a filter edit is concerned. Structural rather than
// vscode.TreeView<T> because the five panes are TreeViews of five different node types
// and this cares about none of them — and so a test can drive it with a plain fake.
interface SelectableView {
  onDidChangeSelection(listener: (e: { selection: readonly unknown[] }) => void): unknown;
}

// Selecting a row in any pane commits an open filter input instead of cancelling it: the box
// stays open through the click (beginFilter sets ignoreFocusOut, so the pane can't re-expand
// under the pointer and hand the click to a different row), and this is what then puts it away
// with the filter intact. Exported so the wiring — every pane, not just the filtered one — can
// be tested; a selection in an unfiltered pane matters too, since e.g. picking a class clears
// the Methods filter and a box left open over it would be editing something that's gone.
export function commitFilterOnRowSelection(
  ctl: Pick<ExplorerController, 'commitFilterInput'>,
  ...views: SelectableView[]
): void {
  for (const view of views) {
    view.onDidChangeSelection((e) => {
      const node = e.selection[0];
      // Two selections are not the click this is about. An EMPTY one isn't a click at all —
      // typing in the box can narrow the selected row out of the pane, and that must not close
      // the box mid-word. And the filter row's click is the one that OPENS the box (its command
      // is the pane's filter command), so committing on it would race the very edit it asked
      // for — whether VS Code fires the selection before or after the row's command is its
      // business, not ours; skipping the row settles it either way.
      if (node === undefined || node instanceof FilterChipItem) return;
      ctl.commitFilterInput();
    });
  }
}

// Handle returned to the extension so it can forward file-system compile events
// (method / class Save) and session lifecycle events (abort) to the controller
// for a live panel refresh.
export interface ExplorerHandle {
  onMethodCompiled(sessionId: number, className: string, selector?: string): void;
  onClassCompiled(
    sessionId: number,
    className: string,
    dictName?: string,
    dictIndex?: number,
    fromNewClassTemplate?: boolean,
  ): void;
  /** A class comment was saved: put the 📖 button on that class's row, or take it
   *  off, without refetching the dictionary's class list. */
  onClassCommentSaved(
    sessionId: number,
    dictName: string,
    className: string,
    hasComment: boolean,
  ): void;
  onSessionAborted(sessionId: number): void;
  /** Claim an about-to-happen open so it navigates the panes; see
   *  ExplorerController.markAttributedOpen. */
  markAttributedOpen(uri: vscode.Uri): void;
  /** Drop a claim no sync spent (the open threw or kept focus); see
   *  ExplorerController.clearAttributedOpen. */
  clearAttributedOpen(uri: vscode.Uri): void;
  /** Cascade the panes to the editor at `uri`, as an editor change does; see
   *  ExplorerController.syncToEditor. */
  syncToEditor(uri: vscode.Uri): Promise<void>;
  /** Navigate the panes to `uri`'s class/method — the explicit Reveal action a
   *  Testing-view row offers, since a plain click deliberately does not. */
  revealDocument(uri: vscode.Uri): Promise<void>;
  /** Open the method-history viewer for the method a gemstone:// editor URI names
   *  — the in-editor entry point, so the user need not find the row in the tree. */
  openMethodHistoryForUri(uri: vscode.Uri): Promise<void>;
  /** The object a right-clicked row stands for; see ExplorerController.inspectTargetFor. */
  inspectTargetFor(node: unknown): { session: ActiveSession; target: InspectTarget } | undefined;
}

/** What opening a method's history came to: the versions shown, a panel already open for it,
 *  or why there is nothing to show. */
type MethodHistoryOutcome =
  { versions: MethodVersion[] } | { revealed: true } | { problem: string };

/** How a multi-method removal names what it removes: `Array (#at:, #size) and Array class
 *  (#new)`. Each side lists at most a handful and counts the rest. */
function methodsBySide(className: string, rows: MethodItem[]): string {
  const NAMED = 6;
  const side = (isMeta: boolean) => {
    const sels = rows.filter((n) => n.isMeta === isMeta).map((n) => `#${n.info.selector}`);
    if (sels.length === 0) return undefined;
    const shown = sels.slice(0, NAMED).join(', ');
    const rest = sels.length > NAMED ? `, …(+${sels.length - NAMED} more)` : '';
    return `${className}${isMeta ? ' class' : ''} (${shown}${rest})`;
  };
  return [side(false), side(true)].filter((x) => x !== undefined).join(' and ');
}

export function registerGemStoneExplorer(
  context: vscode.ExtensionContext,
  sessionManager: SessionManager,
  // LSP-backed "full selector at this position" resolver, used by the editor-
  // triggered Rename Method to target a SENT selector under the cursor. Optional
  // so tests (and a not-yet-started LSP) degrade to renaming the edited method.
  selectorAtPosition: SelectorAtPosition = () => Promise.resolve(null),
  // Called after a dictionary add/remove/rename so other views (GemStone Search, the class-name
  // list) can refresh what they cached from the symbol list.
  onSymbolListChanged?: (sessionId: number) => void,
  // Called once per class that Remove Class actually deleted or Move Class moved, so GemStone Search
  // and the class-name list drop it instead of showing (and offering to open) a class that is gone.
  onClassRemoved?: (sessionId: number, className: string) => void,
  // Test affordances on class/method rows. Late-bound, because the SUnit controller is
  // built after this one.
  sunit?: ExplorerSunitHooks,
  // Announces a stone-side change to a `gemstone://` document (the FS provider's
  // `notifyChanged`), so an open editor on it re-reads.
  notifyDocumentChanged?: (uri: vscode.Uri) => void,
  // Called when a class becomes the selected one, so completion can warm that class's
  // selector / instance-variable lists before the first request pays for them inline.
  onClassSelected?: (sessionId: number, className: string) => void,
  // Called when the Refresh button re-reads the image, so caches derived from it drop.
  onImageReread?: () => void,
  // Called when a reshape may have renamed or added a class.
  onClassNamesChanged?: () => void,
): ExplorerHandle {
  const ctl = new ExplorerController(
    sessionManager,
    onSymbolListChanged,
    onClassRemoved,
    context.globalState,
    sunit,
    notifyDocumentChanged,
    onClassSelected,
    onImageReread,
    onClassNamesChanged,
  );

  // A run starting or finishing changes what these rows should say, so repaint the
  // three panes that carry test affordances. Cheap — the providers rebuild rows from
  // state already fetched, with no trip to the stone.
  context.subscriptions.push(ctl);

  if (sunit) {
    context.subscriptions.push(
      sunit.onDidChangeResults(() => {
        ctl.classProvider.refresh();
        ctl.hierarchyProvider.refresh();
        ctl.methodProvider.refresh();
      }),
    );
  }

  // A status-bar "Close All GemStone Editors" button, tallying the open
  // gemstone:// source editors; it is session-independent, so it registers on
  // its own.
  registerOpenEditorsStatusBar(context);

  // Gate the downstream panes (and swap the Dictionaries welcome) on whether a
  // session is available to browse.
  const syncActiveContext = () => {
    void vscode.commands.executeCommand(
      'setContext',
      'gemstone.explorerActive',
      sessionManager.getSelectedSession() !== undefined,
    );
  };
  syncActiveContext();
  // Seed the Methods-pane grouping context key (which title toggle shows) from the
  // saved setting, and keep it in step if the setting changes elsewhere.
  ctl.syncMethodGrouping();
  // Seed the instance/class side context key (defaults to instance).
  ctl.syncMethodSide();

  const navigationView = new NavigationViewProvider((index) => void ctl.history.goToIndex(index));
  ctl.setNavigationView(navigationView);
  const dictView = vscode.window.createTreeView('gemstoneExplorerDicts', {
    treeDataProvider: ctl.dictProvider,
  });
  const categoryView = vscode.window.createTreeView('gemstoneExplorerCategories', {
    treeDataProvider: ctl.categoryProvider,
    dragAndDropController: new CategoryDropController(ctl),
  });
  const classView = vscode.window.createTreeView('gemstoneExplorerClasses', {
    treeDataProvider: ctl.classProvider,
    // Multi-select so several class rows can be dragged onto a class category together —
    // refiling a handful of classes at once is the ordinary shape of that gesture, and
    // without this a drag could only ever carry the one row VS Code handed it. The
    // single-row class actions (remove, rename, comment…) are unaffected: VS Code passes
    // the CLICKED row as the command argument, so each still acts on that row. The
    // Methods pane's Remove is the exception, taking the whole selection.
    canSelectMany: true,
    dragAndDropController: new ClassDragAndDrop(ctl),
  });
  const hierarchyView = vscode.window.createTreeView('gemstoneExplorerClassHierarchy', {
    treeDataProvider: ctl.hierarchyProvider,
  });
  const methodView = vscode.window.createTreeView('gemstoneExplorerMethods', {
    treeDataProvider: ctl.methodProvider,
    showCollapseAll: true,
    // Multi-select so several method rows can be dragged (move/copy) together, filed out
    // together, and removed together.
    canSelectMany: true,
    dragAndDropController: new MethodDragAndDrop(ctl),
  });
  const methodPreview = new MethodPreviewViewProvider(() => ctl.openPreviewedMethod());
  ctl.setMethodPreview(methodPreview);
  // The side-by-side panes, while open. Same rows, menus and gestures as the
  // Methods pane, except that a click expands the method in place (see expandsInPlace).
  const instanceMethodView = vscode.window.createTreeView(VIEW_INSTANCE_METHODS, {
    treeDataProvider: ctl.instanceMethodProvider,
    showCollapseAll: true,
    canSelectMany: true,
    dragAndDropController: new MethodDragAndDrop(ctl),
  });
  const classMethodView = vscode.window.createTreeView(VIEW_CLASS_METHODS, {
    treeDataProvider: ctl.classMethodProvider,
    showCollapseAll: true,
    canSelectMany: true,
    dragAndDropController: new MethodDragAndDrop(ctl),
  });
  ctl.setViews({
    dict: dictView,
    category: categoryView,
    klass: classView,
    hierarchy: hierarchyView,
    method: methodView,
    instanceMethod: instanceMethodView,
    classMethod: classMethodView,
  });
  // Seed the Back/Forward enablement keys.
  ctl.syncNavigationState();

  // Clicking a row anywhere in the Explorer ends an open filter edit, keeping the filter (see
  // ExplorerController.commitFilterInput). Registered ahead of the per-pane handlers below,
  // though the order doesn't change the outcome — committing never restores anything.
  commitFilterOnRowSelection(
    ctl,
    dictView,
    categoryView,
    classView,
    hierarchyView,
    methodView,
    instanceMethodView,
    classMethodView,
  );

  dictView.onDidChangeSelection((e) => {
    // The row's dictClicked command reports the same click; selectDictFromTree reads it once.
    const node = e.selection[0];
    if (node instanceof DictItem) void ctl.selectDictFromTree(node);
  });
  categoryView.onDidChangeSelection((e) => {
    const node = e.selection[0];
    if (node instanceof ClassCategoryItem) ctl.selectClassCategory(node);
  });
  classView.onDidChangeSelection((e) => {
    // Only a class row navigates; selecting an ivar child is inert (it's acted on
    // via its inline pencil, not selection). The row's classClicked command reports
    // the same click (see handleClassClick); selectClassFromTree reads it once.
    const node = e.selection[0];
    if (node instanceof ClassItem) void ctl.selectClassFromTree(node);
  });
  hierarchyView.onDidChangeSelection((e) => {
    if (e.selection[0]) void ctl.selectHierarchyNode(e.selection[0]);
  });
  hierarchyView.onDidCollapseElement((e) => ctl.onHierarchyRowCollapsed(e.element));
  hierarchyView.onDidExpandElement((e) => ctl.onHierarchyRowExpanded(e.element));
  // Catch each pane up on the cascade highlight it skipped while it was closed
  // (see ExplorerController.revealCascade). Without these, guarding the reveals
  // would leave a pane opened later sitting on a stale row until the next
  // navigation.
  dictView.onDidChangeVisibility((e) => ctl.onPaneVisibilityChanged('dict', e.visible));
  categoryView.onDidChangeVisibility((e) => ctl.onPaneVisibilityChanged('category', e.visible));
  classView.onDidChangeVisibility((e) => ctl.onPaneVisibilityChanged('klass', e.visible));
  hierarchyView.onDidChangeVisibility((e) => ctl.onPaneVisibilityChanged('hierarchy', e.visible));
  methodView.onDidChangeVisibility((e) => ctl.onPaneVisibilityChanged('method', e.visible));
  const onMethodSelection = (e: vscode.TreeViewSelectionChangeEvent<MethodNode>) => {
    ctl.syncMethodSelectionContext(e.selection);
    const node = e.selection[0];
    // Record the category context so New Method(-Category) defaults there. The
    // side is the title-bar toggle now, not a selectable row.
    if (node instanceof MethodItem) {
      ctl.recordMethodContext(node.isMeta, node.info.category);
      void ctl.openClickedMethod(node);
    } else if (node instanceof MethodCategoryItem) {
      ctl.recordMethodContext(node.isMeta, node.computed ? undefined : node.category);
    }
  };
  methodView.onDidChangeSelection(onMethodSelection);
  instanceMethodView.onDidChangeVisibility((e) =>
    ctl.onSidePaneVisibilityChanged('instance', e.visible),
  );
  classMethodView.onDidChangeVisibility((e) => ctl.onSidePaneVisibilityChanged('class', e.visible));
  instanceMethodView.onDidChangeSelection(onMethodSelection);
  classMethodView.onDidChangeSelection(onMethodSelection);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(NAVIGATION_VIEW_ID, navigationView),
    vscode.window.registerFileDecorationProvider(new SourceLineDecorationProvider()),
    vscode.window.registerWebviewViewProvider(METHOD_PREVIEW_VIEW_ID, methodPreview),
    dictView,
    categoryView,
    classView,
    hierarchyView,
    methodView,
    instanceMethodView,
    classMethodView,
    sessionManager.onDidChangeSelection((id) => {
      syncActiveContext();
      ctl.reset();
      // One chain per session: switching sessions switches the trail with it,
      // rather than leaving another stone's methods on show. Done after the reset,
      // which is what clears the panes the old chain's landings referred to.
      ctl.history.setActiveSession(id === null ? undefined : id);
    }),
    // The manual Refresh button reloads in place, keeping the user's selection
    // (a full reset only happens on a session switch, below). File In and Undo run it too,
    // after changing methods, so it says they changed.
    vscode.commands.registerCommand('gemstone.explorer.refresh', () => {
      announceMethodsChanged();
      void ctl.refreshRetainingSelection();
    }),
    // The undo stack moved, or the selected session changed under it. Internal, and
    // deliberately not contributed in package.json: the Actions & Navigation pane's Undo
    // button carries the verb and the change in its tooltip, so it has to be redrawn
    // whenever either could have changed (#434).
    vscode.commands.registerCommand(undoStateChangedCommand, () => ctl.syncNavigationState()),
    // An undo put a dictionary back on the symbol list or renamed one back, or deleting a mirror
    // folder removed one. Internal, and deliberately not contributed in package.json: a pane
    // refresh is not enough, because the Dictionaries pane IS the symbol list and every index
    // below the change has moved, so this is the same full rebuild the forward commands do (#434).
    // A change in a session the Explorer isn't showing leaves the user's place alone.
    vscode.commands.registerCommand(SYMBOL_LIST_CHANGED_COMMAND, (sessionId?: number) => {
      if (sessionId === undefined || sessionId === ctl.session()?.id) ctl.reset();
      if (typeof sessionId === 'number') onSymbolListChanged?.(sessionId);
    }),
    // An undo is renaming a still-empty method category back. Internal, and deliberately not
    // contributed in package.json: the overlay is the only place such a category exists, so
    // this is the one reversal that has to be asked of the view rather than the stone (#434).
    vscode.commands.registerCommand(
      RENAME_OVERLAY_CATEGORY_COMMAND,
      (
        slot: { className: string; isMeta: boolean; dict?: number | string },
        from: string,
        to: string,
      ): OverlayRenameOutcome => ctl.renameOverlayMethodCategory(slot, from, to),
    ),
    // An undo is taking a still-empty method category back out of the overlay. Internal, for
    // the same reason as the rename above (#434).
    vscode.commands.registerCommand(
      REMOVE_OVERLAY_CATEGORY_COMMAND,
      (
        slot: { className: string; isMeta: boolean; dict?: number | string },
        name: string,
      ): OverlayRenameOutcome => ctl.removeOverlayMethodCategory(slot, name),
    ),
    // Go Back / Go Forward over the Explorer's landings — the Actions & Navigation pane's
    // arrows, the gemstone:// editor title bar's, the palette, and the keybinding
    // all walk this one chain.
    vscode.commands.registerCommand('gemstone.navigateBack', () => ctl.history.back()),
    vscode.commands.registerCommand('gemstone.navigateForward', () => ctl.history.forward()),
    vscode.commands.registerCommand('gemstone.explorer.showHistory', () => ctl.showHistory()),
    vscode.commands.registerCommand('gemstone.explorer.clearHistory', () => ctl.clearHistory()),
    // A session logging out takes its chain with it, rather than leaving Back
    // pointed at a stone that is no longer connected. When the session that logged
    // out was the one on show, the chain falls back to another logged-in session's
    // (SessionManager selects that session too, when it is the only one left).
    sessionManager.onDidRemoveSession((id) => ctl.history.dropSession(id)),
    // Navigation-pane label toggle. Walking around one class makes every row read
    // `TheClass>>…`, and in a sidebar-width pane the repeated class name crowds out
    // the selector, which is the only part that differs. Both write the persistent
    // setting; the config listener below redraws the pane.
    vscode.commands.registerCommand(
      'gemstone.explorer.showNavigationSelectorsOnly',
      () => void ctl.setTrailLabelMode('selectors'),
    ),
    vscode.commands.registerCommand(
      'gemstone.explorer.showNavigationFullLocations',
      () => void ctl.setTrailLabelMode('full'),
    ),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.explorer.navigationSelectorsOnly')) {
        ctl.syncNavigationState();
      }
    }),
    // Per-pane filter buttons. Dictionaries, Class Categories and Classes open a live
    // filter input (prefix match, '*' wildcard) that filters the pane in place, from
    // wherever focus currently sits (e.g. the editor); Methods opens VS Code's own find
    // box inside the pane. Both go through beginFilter, which picks the pane's entry point.
    // Its promise is returned rather than dropped, so a failure inside the Methods pane's
    // focus/find commands surfaces as a failed command instead of a button that does nothing.
    ...EXPLORER_VIEWS.map((viewId) =>
      vscode.commands.registerCommand(`${viewId}.filter`, () => ctl.beginFilter(viewId)),
    ),
    // Per-pane clear-filter command (palette / programmatic). The in-pane filter
    // chip's × is the primary affordance now (see clearFilterChip below).
    ...EXPLORER_VIEWS.map((viewId) =>
      vscode.commands.registerCommand(`${viewId}.clearFilter`, () => ctl.clearFilter(viewId)),
    ),
    // The filter-chip row's inline × — clears the filter for whichever pane the
    // chip belongs to (it carries its own view id).
    vscode.commands.registerCommand(
      'gemstone.explorer.clearFilterChip',
      (item?: FilterChipItem) => {
        if (item instanceof FilterChipItem) ctl.clearFilter(item.viewId);
      },
    ),
    vscode.commands.registerCommand('gemstone.explorer.openMethodToSide', (node: MethodItem) => {
      if (node instanceof MethodItem) void ctl.openClickedMethod(node, 'pin');
    }),
    // The inline ▶ on a test method row runs that row, even when it is one of several
    // selected; Run Test(s) on the context menu runs the selection.
    vscode.commands.registerCommand('gemstone.explorer.runTestMethod', (node?: unknown) => {
      if (!(node instanceof MethodItem)) return;
      void ctl.runTestMethods([node]).catch(reportRunTestsFailure);
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.runTestMethods',
      (node?: unknown, selection?: unknown[]) => {
        const rows = rowsToActOn(node, selection, isMethodItem);
        if (rows.length === 0) return;
        void ctl.runTestMethods(rows).catch(reportRunTestsFailure);
      },
    ),
    // The mirror of Reveal in GemStone Explorer: go from a row here to the same
    // test in the Testing view. Offered on the rows that carry a `.test` token,
    // so it is never on a row the Testing view has nothing for.
    vscode.commands.registerCommand(
      'gemstone.explorer.revealInTestingView',
      async (node?: ClassItem | HierarchyItem | MethodItem) => {
        if (!node || !sunit) return;
        const dictName = node instanceof HierarchyItem ? node.dictName : ctl.state.dictName;
        // A method row names its class through the pane's current selection; a class
        // or hierarchy row names it directly.
        const className = node instanceof MethodItem ? ctl.state.className : node.className;
        const selector = node instanceof MethodItem ? node.info.selector : undefined;
        if (dictName === undefined || className === undefined) return;
        if (!(await sunit.revealInTestExplorer(dictName, className, selector))) {
          void vscode.window.showInformationMessage(
            `The Testing view has no test for ${className}${selector ? `>>${selector}` : ''}.`,
          );
        }
      },
    ),

    // The inline ▶ on a test class row, in the Classes pane or the Hierarchy pane.
    // A hierarchy row carries its own dictionary — an ancestor test class often
    // lives in a different one than the class being browsed.
    vscode.commands.registerCommand(
      'gemstone.explorer.runTestClass',
      (node?: ClassItem | HierarchyItem) => {
        const dictName = node instanceof HierarchyItem ? node.dictName : ctl.state.dictName;
        if (!node || dictName === undefined) return;
        void vscode.commands.executeCommand('gemstone.runSunitClass', {
          dictName,
          className: node.className,
        });
      },
    ),
    // VS Code hands a command in a multi-select tree the clicked row AND the selection,
    // whether it was invoked from the row's inline button or the context menu. So the two
    // gestures are two commands: the 🗑 is drawn on one row and removes that row, even when
    // it is one of several selected; Remove… on the context menu removes the selection.
    vscode.commands.registerCommand('gemstone.explorer.removeMethod', (node?: unknown) => {
      if (!(node instanceof MethodItem)) return;
      void ctl.removeMethod(node).catch((e: unknown) => {
        void vscode.window.showErrorMessage(
          `Remove method failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.removeMethods',
      (node?: unknown, selection?: unknown[]) => {
        const rows = rowsToActOn(node, selection, isMethodItem);
        if (rows.length === 0) return;
        void ctl.removeMethods(rows).catch((e: unknown) => {
          void vscode.window.showErrorMessage(
            `Remove methods failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
      },
    ),
    vscode.commands.registerCommand('gemstone.explorer.removeClass', (node?: unknown) => {
      const item = node instanceof ClassItem || node instanceof HierarchyItem ? node : undefined;
      void ctl.removeClass(item).catch((e: unknown) => {
        void vscode.window.showErrorMessage(
          `Remove class failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
    }),
    // Ctrl/Cmd+Enter in the Methods pane: open the selected method in a new
    // source editor to the side (same as the row's ↗ button). Keybindings don't
    // pass the tree selection, so read it from the view here.
    // The side-by-side panes' keybindings pass 'instance' or 'class' to say whose selection to read.
    vscode.commands.registerCommand(
      'gemstone.explorer.openSelectedMethodToSide',
      (pane?: string) => {
        const view =
          pane === 'class'
            ? classMethodView
            : pane === 'instance'
              ? instanceMethodView
              : methodView;
        const selected = view.selection[0];
        // A source line under an expanded method opens that method.
        const node = selected instanceof MethodSourceLineItem ? selected.method : selected;
        if (node instanceof MethodItem) void ctl.openClickedMethod(node, 'pin');
      },
    ),
    // Find Class: cascade the panes to a class by name (from the Classes pane
    // title button or the command palette). The optional sessionId lets a caller (GemStone Search) target
    // the session its result came from rather than whatever session is selected now.
    // `dictName` pins a shadowed class name to one dictionary, and `method`
    // lands on one of its methods (both used by the debugger's Browse).
    vscode.commands.registerCommand(
      'gemstone.explorer.findClass',
      (name?: string, sessionId?: number, dictName?: string, method?: MethodCommandArg) =>
        ctl.findClass(
          typeof name === 'string' ? name : undefined,
          typeof sessionId === 'number' ? sessionId : undefined,
          typeof dictName === 'string' && dictName.length > 0 ? dictName : undefined,
          methodArg(method),
        ),
    ),
    // The Jasper Assistant's "show me that class": answers an error message, or undefined.
    vscode.commands.registerCommand(
      'gemstone.explorer.showClassForAssistant',
      (className: string, dictName?: string) => ctl.showClassForAssistant(className, dictName),
    ),
    vscode.commands.registerCommand(
      'gemstone.explorer.refactorForAssistant',
      (r: AssistantRefactoring) => ctl.refactorForAssistant(r),
    ),
    // The Jasper Assistant's "show me that method's history": answers an error message, or
    // undefined.
    vscode.commands.registerCommand(
      'gemstone.explorer.showMethodHistoryForAssistant',
      (className: string, selector: string, isMeta: boolean, dictName?: string) =>
        ctl.showMethodHistoryForAssistant(className, selector, isMeta, dictName),
    ),
    vscode.commands.registerCommand(
      'gemstone.explorer.revealMovedClass',
      (className: string, dictName: string, category?: string) =>
        ctl.revealMovedClass(className, dictName, category),
    ),
    // Reveal+select a method row by class + selector (used by Undo, #434).
    vscode.commands.registerCommand(
      'gemstone.explorer.revealMethodByName',
      (className?: string, selector?: string, isMeta?: unknown, dict?: unknown) =>
        typeof className === 'string' && typeof selector === 'string'
          ? ctl.revealMethodByName(
              className,
              selector,
              isMeta === true,
              typeof dict === 'number' || typeof dict === 'string' ? dict : undefined,
            )
          : undefined,
    ),
    // Reveal+select a dictionary row by name (GemStone Search dictionary results). Optional sessionId
    // as above — the result carries the session it was found in.
    vscode.commands.registerCommand(
      'gemstone.explorer.revealDictionary',
      (name?: string, sessionId?: number) =>
        typeof name === 'string'
          ? ctl.revealDictionaryByName(name, typeof sessionId === 'number' ? sessionId : undefined)
          : undefined,
    ),
    // Reveal+select a class-category node by dict + path (GemStone Search category results). Optional
    // sessionId as above.
    vscode.commands.registerCommand(
      'gemstone.explorer.revealCategory',
      (dictName?: string, categoryPath?: string, sessionId?: number, dictIndex?: number) =>
        typeof dictName === 'string' && typeof categoryPath === 'string'
          ? ctl.revealCategoryByPath(
              dictName,
              categoryPath,
              typeof sessionId === 'number' ? sessionId : undefined,
              typeof dictIndex === 'number' ? dictIndex : undefined,
            )
          : undefined,
    ),
    // Open a class's definition editor (inline button / menu on the class row —
    // a plain class click no longer auto-opens it; a double-click does).
    vscode.commands.registerCommand('gemstone.explorer.openDefinition', (item?: ClassItem) =>
      ctl.openClickedDefinition(item instanceof ClassItem ? item : undefined),
    ),
    vscode.commands.registerCommand('gemstone.explorer.openDefinitionToSide', (item?: ClassItem) =>
      ctl.openClickedDefinition(item instanceof ClassItem ? item : undefined, true),
    ),
    // Open a class's editable comment as a preview tab (inline button on the class
    // row / Classes-pane toolbar). A class comment is often the first place a
    // developer looks — and usually just a look, hence preview rather than pinned.
    vscode.commands.registerCommand(
      'gemstone.explorer.openComment',
      (item?: ClassItem) => void ctl.openClassComment(item instanceof ClassItem ? item : undefined),
    ),
    // Same button on a Hierarchy node — opens that class's definition to the side
    // (resolving its own dictionary), without navigating the panels.
    vscode.commands.registerCommand(
      'gemstone.explorer.openHierarchyDefinition',
      (item?: HierarchyItem) => {
        if (item instanceof HierarchyItem) void ctl.openHierarchyDefinition(item);
      },
    ),
    // Same class-comment button on a Hierarchy node.
    vscode.commands.registerCommand(
      'gemstone.explorer.openHierarchyComment',
      (item?: HierarchyItem) => {
        if (item instanceof HierarchyItem) void ctl.openHierarchyComment(item);
      },
    ),
    // Per-click hook powering double-click-to-open-definition.
    vscode.commands.registerCommand('gemstone.explorer.classClicked', (className?: string) => {
      if (typeof className === 'string') ctl.handleClassClick(className);
    }),
    vscode.commands.registerCommand('gemstone.explorer.dictClicked', (item?: DictItem) => {
      if (item instanceof DictItem) void ctl.selectDictFromTree(item);
    }),
    // Per-click hook powering double-click-to-promote-the-preview-tab.
    vscode.commands.registerCommand('gemstone.explorer.methodClicked', (node?: MethodItem) => {
      if (node instanceof MethodItem) ctl.handleMethodClick(node);
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.sourceLineClicked',
      (line?: MethodSourceLineItem) => {
        if (line instanceof MethodSourceLineItem) ctl.handleSourceLineClick(line);
      },
    ),
    // Methods-pane title toggle: group under categories, or list methods flat.
    // Both write the persistent setting; the config listener re-renders the pane.
    vscode.commands.registerCommand(
      'gemstone.explorer.groupMethodsByCategory',
      () => void ctl.setGroupMethodsByCategory(true),
    ),
    vscode.commands.registerCommand(
      'gemstone.explorer.showMethodsFlat',
      () => void ctl.setGroupMethodsByCategory(false),
    ),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.explorer.groupMethodsByCategory'))
        ctl.syncMethodGrouping();
    }),
    vscode.commands.registerCommand('gemstone.explorer.openMethodsSideBySide', () =>
      ctl.setSideBySideOpen(true),
    ),
    vscode.commands.registerCommand('gemstone.explorer.closeMethodsSideBySide', () =>
      ctl.setSideBySideOpen(false),
    ),
    // Methods-pane title toggle: show the instance side or the class side (the
    // pane shows one at a time; the side level is no longer a tree row).
    vscode.commands.registerCommand('gemstone.explorer.showClassMethods', () =>
      ctl.setMethodSide(true),
    ),
    vscode.commands.registerCommand('gemstone.explorer.showInstanceMethods', () =>
      ctl.setMethodSide(false),
    ),
    // Generate a Grail (.py) stub for a class — Classes/Hierarchy menus and the
    // Command Palette all route here.
    vscode.commands.registerCommand(
      'gemstone.generateGrailStub',
      (item?: ClassItem | HierarchyItem) =>
        void ctl.generateGrailStub(
          item instanceof ClassItem || item instanceof HierarchyItem ? item : undefined,
        ),
    ),
    // Rename a locally-defined instance variable (pencil on the ivar row).
    vscode.commands.registerCommand('gemstone.explorer.renameIvar', (item?: IvarItem) => {
      if (item instanceof IvarItem) void ctl.renameInstVar(item);
    }),
    // Filter the Methods pane to the readers / writers / references of an ivar
    // (its row's context menu) — seeds a reads:/writes:/accesses: token.
    vscode.commands.registerCommand('gemstone.explorer.filterReadersOfIvar', (item?: IvarItem) => {
      if (item instanceof IvarItem) ctl.filterMethodsByIvar('reads', item.ivarName, item.className);
    }),
    vscode.commands.registerCommand('gemstone.explorer.filterWritersOfIvar', (item?: IvarItem) => {
      if (item instanceof IvarItem)
        ctl.filterMethodsByIvar('writes', item.ivarName, item.className);
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.filterReferencesToIvar',
      (item?: IvarItem) => {
        if (item instanceof IvarItem)
          ctl.filterMethodsByIvar('accesses', item.ivarName, item.className);
      },
    ),
    // Add / remove an instance variable (V1).
    vscode.commands.registerCommand('gemstone.explorer.addInstVar', (item?: unknown) => {
      if (item instanceof VarSideItem) void ctl.addInstVarFromSide(item);
      else if (item instanceof ClassItem) void ctl.addInstVarOnClass(item.className);
    }),
    // Add a class variable (lightweight — no reshape/migration; see addClassVarOnClass).
    vscode.commands.registerCommand('gemstone.explorer.addClassVar', (item?: unknown) => {
      if (item instanceof VarSideItem) void ctl.addClassVarFromSide(item);
      else if (item instanceof ClassItem) void ctl.addClassVarOnClass(item.className);
    }),

    // "+" on a class row — asks which kind, then dispatches to the same two adds.
    // The one route on a class with no variables yet (no side rows to host a "+").
    vscode.commands.registerCommand('gemstone.explorer.addVariable', (item?: ClassItem) => {
      if (!(item instanceof ClassItem)) return;
      void ctl.addVariableOnClass(item.className).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Add variable failed: ${msg}`);
      });
    }),
    // Generate getter/setter accessors for the variable at the row: instance-side for
    // an instance variable, class-side for a class variable. Skips ones that exist.
    vscode.commands.registerCommand('gemstone.explorer.addAccessors', (item?: unknown) => {
      if (item instanceof IvarItem)
        void ctl.generateAccessorsFor(item.className, item.ivarName, 'ivar');
      else if (item instanceof ClassVarItem)
        void ctl.generateAccessorsFor(item.className, item.classVarName, 'classvar');
    }),
    // The row's 🗑 removes that row, even when it is one of several selected; Remove Instance
    // Variables… on the context menu removes the selection (see removeMethods for why two).
    vscode.commands.registerCommand('gemstone.explorer.removeInstVar', (item?: IvarItem) => {
      if (item instanceof IvarItem) void ctl.removeInstVar(item);
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.removeInstVars',
      (node?: unknown, selection?: unknown[]) => {
        const rows = rowsToActOn(node, selection, isIvarItem);
        if (rows.length === 0) return;
        void ctl.removeInstVars(rows).catch((e: unknown) => {
          void vscode.window.showErrorMessage(
            `Remove instance variables failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
      },
    ),
    // Move an instance variable up to a chosen ancestor (▲) — ivar row context menu.
    vscode.commands.registerCommand('gemstone.explorer.moveUpInstVar', (item?: IvarItem) => {
      if (!(item instanceof IvarItem)) return;
      void ctl.moveInstVar(item, 'up').catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Move up instance variable failed: ${msg}`);
      });
    }),
    // Move an instance variable down into chosen subclasses (▼) — ivar row context menu.
    vscode.commands.registerCommand('gemstone.explorer.moveDownInstVar', (item?: IvarItem) => {
      if (!(item instanceof IvarItem)) return;
      void ctl.moveInstVar(item, 'down').catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Move down instance variable failed: ${msg}`);
      });
    }),
    // The single "Rename…" entry: figure out what the cursor is on (selector,
    // temporary, instance variable, or class variable) and dispatch to the specific
    // rename below. Consolidates the four rename actions (#328).
    vscode.commands.registerCommand('gemstone.rename', (position?: unknown) => {
      void renameAtCursorCommand(
        sessionManager,
        selectorAtPosition,
        position instanceof vscode.Position ? position : undefined,
      );
    }),
    // Rename the instance variable at the cursor in a method source editor (the
    // Refactor… code action / palette) — routes into the same shared flow.
    vscode.commands.registerCommand('gemstone.renameInstVarAtCursor', (position?: unknown) => {
      void renameInstVarAtCursorCommand(
        sessionManager,
        (target) => ctl.renameInstVarNamed(target.className, target.ivarName, target.dict),
        position instanceof vscode.Position ? position : undefined,
      );
    }),
    // Rename the class referenced at the cursor in a method source editor — routes
    // into the same shared flow as the Explorer's class-row pencil.
    vscode.commands.registerCommand('gemstone.renameClassAtCursor', (position?: unknown) => {
      void renameClassAtCursorCommand(
        sessionManager,
        (target) => ctl.renameClassNamed(target.className, target.dict),
        position instanceof vscode.Position ? position : undefined,
      );
    }),
    // Rename the class variable at the cursor in a method source editor — routes
    // into the same shared flow as the Explorer's class-var-row pencil.
    vscode.commands.registerCommand('gemstone.renameClassVarAtCursor', (position?: unknown) => {
      void renameClassVarAtCursorCommand(
        sessionManager,
        (target) => ctl.renameClassVarNamed(target.className, target.classVarName, target.dict),
        position instanceof vscode.Position ? position : undefined,
      );
    }),
    // Rename the method at the cursor in a source editor: a SENT selector under
    // the cursor renames that selector; the header (or a non-send position)
    // renames the edited method. Routes into the same shared flow as the
    // Explorer's method-row pencil (which also reopens editors under the new
    // selector).
    vscode.commands.registerCommand('gemstone.renameMethodInEditor', (position?: unknown) => {
      void renameMethodAtCursorCommand(
        (target) =>
          ctl.renameMethodNamed(
            target.className,
            target.selector,
            target.isMeta,
            target.dictIndex,
            target.dictName,
          ),
        selectorAtPosition,
        position instanceof vscode.Position ? position : undefined,
      );
    }),
    // Rename a locally-defined class variable (pencil on the class-variable row).
    vscode.commands.registerCommand(
      'gemstone.explorer.renameClassVariable',
      (item?: ClassVarItem) => {
        if (item instanceof ClassVarItem) void ctl.renameClassVariable(item);
      },
    ),
    // Remove a class variable (lightweight — no reshape/preview; see removeClassVar).
    vscode.commands.registerCommand('gemstone.explorer.removeClassVar', (item?: ClassVarItem) => {
      if (!(item instanceof ClassVarItem)) return;
      void ctl.removeClassVar(item).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Remove class variable failed: ${msg}`);
      });
    }),
    // Rename a method / selector across implementors and senders (pencil on the
    // method row).
    vscode.commands.registerCommand('gemstone.explorer.renameMethod', (item?: MethodItem) => {
      if (!(item instanceof MethodItem)) return;
      // Surface any error rather than letting a fire-and-forget rejection vanish
      // (which looked like the editor "just closing" with no preview).
      void ctl.renameMethod(item).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Rename method failed: ${msg}`);
      });
    }),
    // Rename a method category / protocol (pencil on the category row).
    vscode.commands.registerCommand(
      'gemstone.explorer.renameMethodCategory',
      (item?: MethodCategoryItem) => {
        if (!(item instanceof MethodCategoryItem)) return;
        void ctl.renameMethodCategory(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Rename category failed: ${msg}`);
        });
      },
    ),
    // Remove a method category (trash can on the category row). Refuses one that
    // still holds methods — see removeMethodCategory.
    vscode.commands.registerCommand(
      'gemstone.explorer.removeMethodCategory',
      (item?: MethodCategoryItem) => {
        if (!(item instanceof MethodCategoryItem)) return;
        void ctl.removeMethodCategory(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Remove category failed: ${msg}`);
        });
      },
    ),
    // Move method(s) to another class (M6). Works on the focused row plus any other
    // selected method rows (multi-select), so several methods move at once.
    vscode.commands.registerCommand(
      'gemstone.explorer.moveMethodToClass',
      (item?: MethodItem, selected?: MethodItem[]) => {
        const items = methodSelection(item, selected);
        if (items.length === 0) return;
        void ctl.moveMethodsToClassPrompt(items).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Move method failed: ${msg}`);
        });
      },
    ),
    // Move method(s) to the OTHER side (instance↔class) of their own class.
    vscode.commands.registerCommand(
      'gemstone.explorer.moveMethodToOtherSide',
      (item?: MethodItem, selected?: MethodItem[]) => {
        const items = methodSelection(item, selected);
        if (items.length === 0) return;
        void ctl.moveMethodsToOtherSide(items).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Move method failed: ${msg}`);
        });
      },
    ),
    // Change a method's signature — add/remove/reorder parameters (context menu on
    // the method row).
    vscode.commands.registerCommand('gemstone.explorer.changeSignature', (item?: MethodItem) => {
      if (!(item instanceof MethodItem)) return;
      void ctl.changeSignature(item).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Change signature failed: ${msg}`);
      });
    }),
    // Push up to the superclass, or down into the subclasses. The arrow on a row pushes
    // that row; the context-menu entry pushes the selection.
    vscode.commands.registerCommand('gemstone.explorer.pushUpMethod', (item?: unknown) => {
      if (!(item instanceof MethodItem)) return;
      void ctl.pushMethod(item, 'up').catch(reportPushFailure('up'));
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.pushUpMethods',
      (node?: unknown, selection?: unknown[]) => {
        const rows = rowsToActOn(node, selection, isMethodItem);
        if (rows.length === 0) return;
        void ctl.pushMethods(rows, 'up').catch(reportPushFailure('up'));
      },
    ),
    vscode.commands.registerCommand('gemstone.explorer.pushDownMethod', (item?: unknown) => {
      if (!(item instanceof MethodItem)) return;
      void ctl.pushMethod(item, 'down').catch(reportPushFailure('down'));
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.pushDownMethods',
      (node?: unknown, selection?: unknown[]) => {
        const rows = rowsToActOn(node, selection, isMethodItem);
        if (rows.length === 0) return;
        void ctl.pushMethods(rows, 'down').catch(reportPushFailure('down'));
      },
    ),
    // Change the edited method's signature from a source editor (the Refactor… code
    // action / palette). Routes into the same shared flow, then reopens editors under
    // the new selector via the controller's refresh.
    vscode.commands.registerCommand('gemstone.changeMethodSignature', (position?: unknown) => {
      void changeSignatureCommand(
        sessionManager,
        (oldSelector, newSelector) => ctl.refreshAfterSignatureChange(oldSelector, newSelector),
        position instanceof vscode.Position ? position : undefined,
      );
    }),
    // Rename a class across the image (pencil on a class row OR a hierarchy node).
    vscode.commands.registerCommand(
      'gemstone.explorer.renameClass',
      (item?: ClassItem | HierarchyItem) => {
        if (!(item instanceof ClassItem) && !(item instanceof HierarchyItem)) return;
        void ctl.renameClass(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Rename class failed: ${msg}`);
        });
      },
    ),
    // Show a class's definition history (context menu on a class row or hierarchy node).
    vscode.commands.registerCommand(
      'gemstone.explorer.classHistory',
      (item?: ClassItem | HierarchyItem) => {
        if (!(item instanceof ClassItem) && !(item instanceof HierarchyItem)) return;
        void ctl.classHistory(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Class history failed: ${msg}`);
        });
      },
    ),
    // Show one method's recorded source history (context menu on a method row).
    vscode.commands.registerCommand('gemstone.explorer.methodHistory', (node?: MethodItem) => {
      if (!(node instanceof MethodItem)) return;
      void ctl.methodHistory(node).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Method history failed: ${msg}`);
      });
    }),
    // Insert an empty superclass above a class (context menu on a class row or hierarchy node).
    vscode.commands.registerCommand(
      'gemstone.explorer.insertSuperclass',
      (item?: ClassItem | HierarchyItem) => {
        if (!(item instanceof ClassItem) && !(item instanceof HierarchyItem)) return;
        void ctl.insertSuperclass(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Insert superclass failed: ${msg}`);
        });
      },
    ),
    // Extract a common superclass above a class + chosen siblings, hoisting shared members.
    vscode.commands.registerCommand(
      'gemstone.explorer.extractSuperclass',
      (item?: ClassItem | HierarchyItem) => {
        if (!(item instanceof ClassItem) && !(item instanceof HierarchyItem)) return;
        void ctl.extractSuperclass(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Extract superclass failed: ${msg}`);
        });
      },
    ),
    // Split a class: extract chosen instance variables + their methods into a new component class.
    vscode.commands.registerCommand(
      'gemstone.explorer.splitClass',
      (item?: ClassItem | HierarchyItem) => {
        if (!(item instanceof ClassItem) && !(item instanceof HierarchyItem)) return;
        void ctl.splitClass(item).catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          void vscode.window.showErrorMessage(`Split class failed: ${msg}`);
        });
      },
    ),
    // Move a class to another dictionary, or file it under another class category. Offered on
    // both the Classes and Hierarchy panes, since either is a reasonable place to be looking at
    // the class you want to move.
    // An undo refiled classes; the pane needs more than a refresh (see classCategoriesChanged).
    vscode.commands.registerCommand(CLASS_CATEGORIES_CHANGED_COMMAND, (className?: unknown) =>
      ctl.classCategoriesChanged(typeof className === 'string' ? className : undefined),
    ),
    vscode.commands.registerCommand('gemstone.explorer.moveClassToDictionary', (item?: unknown) => {
      void ctl
        .moveClassToDictionary(
          item instanceof ClassItem || item instanceof HierarchyItem ? item : undefined,
        )
        .catch((e: unknown) => {
          void vscode.window.showErrorMessage(
            `Move class failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
    }),
    vscode.commands.registerCommand('gemstone.explorer.moveClassToCategory', (item?: unknown) => {
      void ctl
        .moveClassToCategory(
          item instanceof ClassItem || item instanceof HierarchyItem ? item : undefined,
        )
        .catch((e: unknown) => {
          void vscode.window.showErrorMessage(
            `Move to category failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
    }),
    vscode.commands.registerCommand('gemstone.explorer.showGlobals', (node?: unknown) => {
      if (node instanceof DictItem) void ctl.showGlobals(node);
    }),
    // ── File out (Topaz .gs) ──────────────────────────────────────────────────
    // One per Explorer level. Each takes the row it was invoked on; the method one
    // also honours the Methods pane's multi-selection, so a right-click with several
    // rows highlighted files out all of them into one file.
    vscode.commands.registerCommand('gemstone.explorer.fileOutDictionary', (node?: unknown) => {
      if (node instanceof DictItem) void ctl.fileOutDictionary(node);
    }),
    vscode.commands.registerCommand('gemstone.explorer.fileOutClassCategory', (node?: unknown) => {
      if (node instanceof ClassCategoryItem) void ctl.fileOutClassCategory(node);
    }),
    vscode.commands.registerCommand('gemstone.explorer.fileOutClass', (node?: unknown) => {
      if (node instanceof ClassItem || node instanceof HierarchyItem) void ctl.fileOutClass(node);
    }),
    vscode.commands.registerCommand('gemstone.explorer.fileOutClassTonel', (node?: unknown) => {
      if (node instanceof ClassItem || node instanceof HierarchyItem) {
        void ctl.fileOutClassAsTonel(node);
      }
    }),
    vscode.commands.registerCommand('gemstone.explorer.fileOutProtocol', (node?: unknown) => {
      if (node instanceof MethodCategoryItem) void ctl.fileOutMethodCategory(node);
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.fileOutMethods',
      (node?: unknown, selection?: unknown[]) => {
        // A multi-select tree view hands a context-menu command the clicked row AND
        // the whole selection. The selection is what the user means when several rows
        // are highlighted; the clicked row is the fallback for the palette-shaped call
        // that passes only one argument.
        const rows = (Array.isArray(selection) ? selection : [node]).filter(
          (n): n is MethodItem => n instanceof MethodItem,
        );
        if (rows.length > 0) void ctl.fileOutMethods(rows);
      },
    ),
    // The return trip, from the Dictionaries pane's toolbar or a dictionary row.
    // Takes no row: a file-in lands where the file says, not on what was clicked.
    vscode.commands.registerCommand('gemstone.explorer.fileIn', () => {
      void ctl.fileIn();
    }),
    vscode.commands.registerCommand('gemstone.explorer.removeDictionary', (node?: unknown) => {
      if (node instanceof DictItem) void ctl.removeDictionary(node);
    }),
    vscode.commands.registerCommand('gemstone.explorer.renameDictionary', (node?: unknown) => {
      if (node instanceof DictItem) void ctl.renameDictionary(node);
    }),
    vscode.commands.registerCommand('gemstone.explorer.renameClassCategory', (node?: unknown) => {
      if (node instanceof ClassCategoryItem) void ctl.renameClassCategory(node);
    }),
    // New (+) actions, one per pane.
    vscode.commands.registerCommand('gemstone.explorer.newDictionary', () => ctl.newDictionary()),
    vscode.commands.registerCommand('gemstone.explorer.newClassCategory', () =>
      ctl.newClassCategory(),
    ),
    vscode.commands.registerCommand('gemstone.explorer.newClass', () => ctl.newClass()),
    // "+" on the instance / class side node adds a category to that side. Two
    // commands so each button carries its own title.
    vscode.commands.registerCommand('gemstone.explorer.newInstanceMethodCategory', () =>
      ctl.newMethodCategory(false),
    ),
    vscode.commands.registerCommand('gemstone.explorer.newClassMethodCategory', () =>
      ctl.newMethodCategory(true),
    ),
    // Methods-pane title "+": add a category to whichever side the pane is
    // currently showing (the instance/class level is a title toggle now).
    vscode.commands.registerCommand('gemstone.explorer.newMethodCategory', () =>
      ctl.newMethodCategory(ctl.showClassMethods),
    ),
    // From a category row, file the new method straight into that category;
    // from the palette / title bar (no item), infer side + category from the
    // active side and selection.
    vscode.commands.registerCommand('gemstone.explorer.newMethod', (item?: MethodCategoryItem) =>
      ctl.newMethod(item instanceof MethodCategoryItem ? item : undefined),
    ),
    // "+" on the instance / class side node → new method in the default category.
    vscode.commands.registerCommand('gemstone.explorer.newInstanceMethod', () =>
      ctl.newInstanceMethod(),
    ),
    vscode.commands.registerCommand('gemstone.explorer.newClassMethod', () => ctl.newClassMethod()),
    vscode.commands.registerCommand('gemstone.explorer.searchClassMethods', () =>
      ctl.searchClassMethods(),
    ),
    vscode.commands.registerCommand('gemstone.explorer.searchClassSideMethods', () =>
      ctl.searchClassMethods(true),
    ),
    vscode.commands.registerCommand('gemstone.explorer.toggleMethodsSideBySide', () =>
      ctl.toggleSideBySide(),
    ),
    vscode.commands.registerCommand('gemstone.explorer.groupSideBySideByCategory', () =>
      ctl.setSideBySideGrouped(true),
    ),
    vscode.commands.registerCommand('gemstone.explorer.showSideBySideFlat', () =>
      ctl.setSideBySideGrouped(false),
    ),
    vscode.commands.registerCommand('gemstone.explorer.searchInstanceSideMethods', () =>
      ctl.searchClassMethods(false),
    ),
    vscode.commands.registerCommand('gemstone.explorer.closeMethodsFindBox', () =>
      ctl.closeMethodsFindBox(),
    ),
    // Indicator / method actions: browse implementors, senders, and the
    // superclass (▲) / subclass (▼) implementations behind the override arrows.
    // Each accepts either the tree item (inline button / right-click) or a
    // {selector, isMeta} payload (tooltip command link).
    vscode.commands.registerCommand('gemstone.explorer.implementorsOf', (arg: MethodCommandArg) => {
      const sel = methodArg(arg);
      if (sel) ctl.implementorsOf(sel.selector);
    }),
    vscode.commands.registerCommand('gemstone.explorer.sendersOf', (arg: MethodCommandArg) => {
      const sel = methodArg(arg);
      if (sel) ctl.sendersOf(sel.selector);
    }),
    vscode.commands.registerCommand(
      'gemstone.explorer.superImplementors',
      (arg: MethodCommandArg) => {
        const sel = methodArg(arg);
        if (sel) ctl.superImplementors(sel.selector, sel.isMeta);
      },
    ),
    vscode.commands.registerCommand('gemstone.explorer.subOverrides', (arg: MethodCommandArg) => {
      const sel = methodArg(arg);
      if (sel) ctl.subOverrides(sel.selector, sel.isMeta);
    }),
    // Fired by refactoringAppliedToast — the single place every refactoring ends — so an open
    // method-history panel updates itself after a refactoring exactly as it does after a Save.
    // Deliberately not declared in package.json: it is internal plumbing, not a palette command.
    vscode.commands.registerCommand(REFACTORING_APPLIED_COMMAND, (sessionId: number) =>
      ctl.refreshAllMethodHistoryPanels(sessionId),
    ),
    // Editor-focus → navigator: when a gemstone:// method/class editor gains
    // focus, cascade the panels to its location.
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      ctl.highlightActiveEditor(editor);
      if (editor) void ctl.syncToEditor(editor.document.uri);
    }),
    ivarHighlightDecoration,
  );

  return {
    onMethodCompiled: (sessionId, className, selector) =>
      ctl.onExternalMethodCompiled(sessionId, className, selector),
    onClassCompiled: (sessionId, className, dictName, dictIndex, fromNewClassTemplate) => {
      ctl
        .onExternalClassCompiled(sessionId, className, dictName, dictIndex, fromNewClassTemplate)
        .catch((e: unknown) => logWarning(`Explorer reload after a save failed: ${messageOf(e)}`));
    },
    onClassCommentSaved: (sessionId, dictName, className, hasComment) =>
      ctl.onClassCommentSaved(sessionId, dictName, className, hasComment),
    onSessionAborted: (sessionId) => ctl.onSessionAborted(sessionId),
    markAttributedOpen: (uri) => ctl.markAttributedOpen(uri),
    clearAttributedOpen: (uri) => ctl.clearAttributedOpen(uri),
    syncToEditor: (uri) => ctl.syncToEditor(uri),
    revealDocument: (uri) => ctl.revealDocument(uri),
    openMethodHistoryForUri: (uri) => ctl.openMethodHistoryForUri(uri),
    inspectTargetFor: (node) => ctl.inspectTargetFor(node),
  };
}
