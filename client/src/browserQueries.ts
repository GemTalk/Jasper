import * as vscode from 'vscode';
import { clearFailedRun } from './activeSession';
import type { CancellationToken } from 'vscode';
import { ActiveSession } from './sessionManager';
import { GCI_ERR_OP_IN_PROGRESS, OOP_ILLEGAL, OOP_NIL } from './gciConstants';
import {
  explainGciError,
  GciLibraryError,
  READ_BUSY_MESSAGE,
  SESSION_BUSY_MESSAGE,
} from './gciLibraryError';
import { logError, logInfo } from './gciLog';
import {
  clearInBackground,
  processToClear,
  discardStoppedProcess,
  NbCancelledError,
  NbSessionBusyError,
  runNbCall,
  NbRunOptions,
  sayStillRunningUnlessItEnds,
  queuedReadHolds,
  sayWhatHolds,
  sayStillRunning,
  stopOnCancel,
  stoppedRunHolds,
  stoppedRunLetGo,
  runHolds,
  whenSessionFree,
} from './nbRunner';
import { autoCommitAfterWrite } from './autoCommit/autoCommitRunner';

import { NbQueryExecutor, QueryExecutor } from './queries/types';

// Read-path shared queries.
import { abortTransaction as sharedAbortTransaction } from './queries/abortTransaction';
import {
  TransactionConflicts,
  tryTransactionConflicts as sharedTryTransactionConflicts,
} from './queries/transactionConflicts';
import {
  getMethodSource as sharedGetMethodSource,
  methodSource as sharedMethodSource,
} from './queries/getMethodSource';
import { baseMethodSource as sharedBaseMethodSource } from './queries/getBaseMethodSource';
import {
  getDictionaryNames as sharedGetDictionaryNames,
  getDictionaryNamesAsync as sharedGetDictionaryNamesAsync,
} from './queries/getDictionaryNames';
import { getClassNames as sharedGetClassNames } from './queries/getClassNames';
import {
  ClassCategoryEntry,
  getClassesWithCategory as sharedGetClassesWithCategory,
} from './queries/getClassesWithCategory';
import { getDictionaryListingAsync as sharedGetDictionaryListingAsync } from './queries/getDictionaryListing';
import { getDictionaryClassFileOutOrder as sharedGetDictionaryClassFileOutOrder } from './queries/getDictionaryClassFileOutOrder';
import { getDictionaryEntries as sharedGetDictionaryEntries } from './queries/getDictionaryEntries';
import { getGlobalsForDictionary as sharedGetGlobalsForDictionary } from './globalsBrowser/queries/getGlobalsForDictionary';
import { getMethodCategories as sharedGetMethodCategories } from './queries/getMethodCategories';
import {
  getClassEnvironments as sharedGetClassEnvironments,
  getClassEnvironmentsAsync as sharedGetClassEnvironmentsAsync,
} from './queries/getClassEnvironments';
import { getMethodInstVarAccess as sharedGetMethodInstVarAccess } from './queries/getMethodInstVarAccess';
import {
  getClassDefinition as sharedGetClassDefinition,
  classDefinition as sharedClassDefinition,
} from './queries/getClassDefinition';
import {
  classCategory as sharedClassCategory,
  classExistsInDictionary as sharedClassExistsInDictionary,
} from './queries/getClassCategory';
import { getClassComment as sharedGetClassComment } from './queries/getClassComment';
import {
  getStoredClassComment as sharedGetStoredClassComment,
  storedClassComment as sharedStoredClassComment,
} from './queries/getStoredClassComment';
import { canClassBeWritten as sharedCanClassBeWritten } from './queries/canClassBeWritten';
import {
  getAllClassNames as sharedGetAllClassNames,
  getAllClassNamesAsync as sharedGetAllClassNamesAsync,
  getClassNameEntriesForAsync as sharedGetClassNameEntriesForAsync,
} from './queries/getAllClassNames';
import {
  getClassHierarchy as sharedGetClassHierarchy,
  getClassHierarchyAsync as sharedGetClassHierarchyAsync,
} from './queries/getClassHierarchy';
import { dictionariesContainingClass as sharedDictionariesContainingClass } from './queries/dictionariesContainingClass';
import {
  tonelCapability as sharedTonelCapability,
  TonelCapabilityResult,
} from './queries/tonel/tonelCapability';
import { fileOutClassTonel as sharedFileOutClassTonel } from './queries/tonel/fileOutClassTonel';
import { fileOutClass as sharedFileOutClass } from './queries/fileOutClass';
import { fileOutHeader as sharedFileOutHeader } from './queries/fileOutHeader';
import { fileOutMethod as sharedFileOutMethod } from './queries/fileOutMethod';
import { fileOutMethodCategory as sharedFileOutMethodCategory } from './queries/fileOutMethodCategory';
import { fileOutDictionary as sharedFileOutDictionary } from './queries/fileOutDictionary';
import { fileInChunk as sharedFileInChunk } from './queries/fileInChunk';
import { removeAllMethods as sharedRemoveAllMethods } from './queries/removeAllMethods';
import { describeClass as sharedDescribeClass } from './queries/describeClass';
import { getInstVarNames as sharedGetInstVarNames } from './queries/getInstVarNames';
import { getDefinedInstVarNames as sharedGetDefinedInstVarNames } from './queries/getDefinedInstVarNames';
import {
  getDefiningClassOfInstVar as sharedGetDefiningClassOfInstVar,
  DefiningClass,
} from './refactoring/queries/getDefiningClassOfInstVar';
import { getDefiningClassOfClassVar as sharedGetDefiningClassOfClassVar } from './refactoring/queries/getDefiningClassOfClassVar';
import { addClassVariable as sharedAddClassVariable } from './refactoring/queries/addClassVariable';
import { deleteClassVariable as sharedDeleteClassVariable } from './refactoring/queries/deleteClassVariable';
import {
  addAccessors as sharedAddAccessors,
  Accessor,
  AddAccessorsResult,
} from './refactoring/queries/addAccessors';
import {
  resolveClassReference as sharedResolveClassReference,
  ClassReference,
} from './refactoring/queries/resolveClassReference';
import { classDefiningDictionaryName as sharedClassDefiningDictionaryName } from './refactoring/queries/classDefiningDictionaryName';
import {
  dictionariesShadowedByRename as sharedDictionariesShadowedByRename,
  ShadowingHolder,
} from './refactoring/queries/dictionariesShadowedByRename';
export type { ShadowingHolder };
import { getDefinedInstVarCounts as sharedGetDefinedInstVarCounts } from './queries/getDefinedInstVarCounts';
import {
  classRowContents as sharedClassRowContents,
  type ClassRowContents,
} from './queries/classRowContents';
import { getDefinedClassVarNames as sharedGetDefinedClassVarNames } from './refactoring/queries/getDefinedClassVarNames';
import { getVisibleClassVarNames as sharedGetVisibleClassVarNames } from './refactoring/queries/getVisibleClassVarNames';
import { getDefinedClassVarCounts as sharedGetDefinedClassVarCounts } from './refactoring/queries/getDefinedClassVarCounts';
import {
  getClassVersions as sharedGetClassVersions,
  ClassVersionInfo,
} from './refactoring/queries/getClassVersions';
import {
  startRenameInstVarPreview as sharedStartRenameInstVarPreview,
  applyRenameInstVar as sharedApplyRenameInstVar,
  clearRenameInstVarPreview as sharedClearRenameInstVarPreview,
} from './refactoring/queries/previewRenameInstVar';
import {
  startRenameMethodPreview as sharedStartRenameMethodPreview,
  pageRenameMethodPreview as sharedPageRenameMethodPreview,
  applyRenameMethod as sharedApplyRenameMethod,
  clearRenameMethodPreview as sharedClearRenameMethodPreview,
  RenameMethodScope,
} from './refactoring/queries/previewRenameMethod';
import {
  refactoringUndoStatus as sharedRefactoringUndoStatus,
  startUndoRefactoringPreview as sharedStartUndoRefactoringPreview,
  pageUndoRefactoringPreview as sharedPageUndoRefactoringPreview,
  applyUndoRefactoring as sharedApplyUndoRefactoring,
  clearUndoRefactoringPreview as sharedClearUndoRefactoringPreview,
  clearRefactoringUndo as sharedClearRefactoringUndo,
  recordReverseRename as sharedRecordReverseRename,
  captureClassHistory as sharedCaptureClassHistory,
  discardPendingCapture as sharedDiscardPendingCapture,
  commitHistoryRevert as sharedCommitHistoryRevert,
  ReverseRenameKind,
} from './refactoring/queries/previewUndoRefactoring';
import {
  analyzeChangeSignature as sharedAnalyzeChangeSignature,
  startChangeSignaturePreview as sharedStartChangeSignaturePreview,
  pageChangeSignaturePreview as sharedPageChangeSignaturePreview,
  applyChangeSignature as sharedApplyChangeSignature,
  clearChangeSignaturePreview as sharedClearChangeSignaturePreview,
  ChangeSignatureScope,
} from './refactoring/queries/previewChangeSignature';
import {
  analyzePushMethod as sharedAnalyzePushMethod,
  startPushMethodPreview as sharedStartPushMethodPreview,
  pagePushMethodPreview as sharedPagePushMethodPreview,
  applyPushMethod as sharedApplyPushMethod,
  clearPushMethodPreview as sharedClearPushMethodPreview,
  PushDirection,
} from './refactoring/queries/previewPushMethod';
import {
  startRenameClassPreview as sharedStartRenameClassPreview,
  pageRenameClassPreview as sharedPageRenameClassPreview,
  applyRenameClass as sharedApplyRenameClass,
  clearRenameClassPreview as sharedClearRenameClassPreview,
  RenameClassScope,
  RenameClassOptions,
} from './refactoring/queries/previewRenameClass';
import {
  startRenameClassVarPreview as sharedStartRenameClassVarPreview,
  pageRenameClassVarPreview as sharedPageRenameClassVarPreview,
  applyRenameClassVar as sharedApplyRenameClassVar,
  clearRenameClassVarPreview as sharedClearRenameClassVarPreview,
} from './refactoring/queries/previewRenameClassVar';
import {
  startRenameTemporaryPreview as sharedStartRenameTemporaryPreview,
  pageRenameTemporaryPreview as sharedPageRenameTemporaryPreview,
  applyRenameTemporary as sharedApplyRenameTemporary,
  clearRenameTemporaryPreview as sharedClearRenameTemporaryPreview,
  renameTemporaryDeclineReason as sharedRenameTemporaryDeclineReason,
} from './refactoring/queries/previewRenameTemporary';
import {
  analyzeExtractSelection as sharedAnalyzeExtractSelection,
  startExtractMethodPreview as sharedStartExtractMethodPreview,
  pageExtractMethodPreview as sharedPageExtractMethodPreview,
  applyExtractMethod as sharedApplyExtractMethod,
  clearExtractMethodPreview as sharedClearExtractMethodPreview,
} from './refactoring/queries/previewExtractMethod';
import {
  analyzeInlineSend as sharedAnalyzeInlineSend,
  startInlineMethodPreview as sharedStartInlineMethodPreview,
  pageInlineMethodPreview as sharedPageInlineMethodPreview,
  applyInlineMethod as sharedApplyInlineMethod,
  clearInlineMethodPreview as sharedClearInlineMethodPreview,
} from './refactoring/queries/previewInlineMethod';
import {
  analyzeMoveMethod as sharedAnalyzeMoveMethod,
  startMoveMethodPreview as sharedStartMoveMethodPreview,
  pageMoveMethodPreview as sharedPageMoveMethodPreview,
  applyMoveMethod as sharedApplyMoveMethod,
  clearMoveMethodPreview as sharedClearMoveMethodPreview,
} from './refactoring/queries/previewMoveMethod';
import {
  InstVarOp,
  analyzeInstVar as sharedAnalyzeInstVar,
  startInstVarPreview as sharedStartInstVarPreview,
  pageInstVarPreview as sharedPageInstVarPreview,
  applyInstVar as sharedApplyInstVar,
  clearInstVarPreview as sharedClearInstVarPreview,
} from './refactoring/queries/previewInstVar';
import {
  analyzeExtractTemporary as sharedAnalyzeExtractTemporary,
  startExtractTemporaryPreview as sharedStartExtractTemporaryPreview,
  pageExtractTemporaryPreview as sharedPageExtractTemporaryPreview,
  applyExtractTemporary as sharedApplyExtractTemporary,
  clearExtractTemporaryPreview as sharedClearExtractTemporaryPreview,
} from './refactoring/queries/previewExtractTemporary';
import {
  analyzeInlineTemporary as sharedAnalyzeInlineTemporary,
  startInlineTemporaryPreview as sharedStartInlineTemporaryPreview,
  pageInlineTemporaryPreview as sharedPageInlineTemporaryPreview,
  applyInlineTemporary as sharedApplyInlineTemporary,
  clearInlineTemporaryPreview as sharedClearInlineTemporaryPreview,
} from './refactoring/queries/previewInlineTemporary';
import {
  analyzeInstVarStructure as sharedAnalyzeInstVarStructure,
  startInstVarStructurePreview as sharedStartInstVarStructurePreview,
  pageInstVarStructurePreview as sharedPageInstVarStructurePreview,
  applyInstVarStructure as sharedApplyInstVarStructure,
  clearInstVarStructurePreview as sharedClearInstVarStructurePreview,
  IvarStructureOp,
  ConvertTempArgs,
  MoveArgs,
} from './refactoring/queries/previewInstVarStructure';
import {
  getClassDescendantNames as sharedGetClassDescendantNames,
  DescendantClass,
} from './refactoring/queries/getClassDescendantNames';
import { getSiblingClassNames as sharedGetSiblingClassNames } from './refactoring/queries/getSiblingClassNames';
import {
  analyzeExtractSuperclass as sharedAnalyzeExtractSuperclass,
  candidatesForExtractSuperclass as sharedCandidatesForExtractSuperclass,
  startExtractSuperclassPreview as sharedStartExtractSuperclassPreview,
  pageExtractSuperclassPreview as sharedPageExtractSuperclassPreview,
  applyExtractSuperclass as sharedApplyExtractSuperclass,
  clearExtractSuperclassPreview as sharedClearExtractSuperclassPreview,
  HoistSets,
} from './refactoring/queries/previewExtractSuperclass';
import {
  analyzeSplitClass as sharedAnalyzeSplitClass,
  candidatesForSplitClass as sharedCandidatesForSplitClass,
  startSplitClassPreview as sharedStartSplitClassPreview,
  pageSplitClassPreview as sharedPageSplitClassPreview,
  applySplitClass as sharedApplySplitClass,
  clearSplitClassPreview as sharedClearSplitClassPreview,
} from './refactoring/queries/previewSplitClass';
import {
  getClassHistory as sharedGetClassHistory,
  revertClassToVersion as sharedRevertClassToVersion,
  removeClassVersion as sharedRemoveClassVersion,
} from './refactoring/queries/classHistory';
import {
  getMethodHistory as sharedGetMethodHistory,
  removeMethodHistory as sharedRemoveMethodHistory,
} from './methodHistory/queries/methodHistory';
import {
  globalNameInUse as sharedGlobalNameInUse,
  globalNameInUseInDictionary as sharedGlobalNameInUseInDictionary,
} from './refactoring/queries/globalNameInUse';
import { isKernelClass as sharedIsKernelClass } from './refactoring/queries/isKernelClass';
import {
  getGrailStubReflection as sharedGetGrailStubReflection,
  GrailStubReflection,
} from './queries/grailStubReflection';
import { getAllSelectors as sharedGetAllSelectors } from './queries/getAllSelectors';
import { getSelectorsStartingWith as sharedGetSelectorsStartingWith } from './queries/getSelectorsStartingWith';
import { getAllGlobalNames as sharedGetAllGlobalNames } from './queries/getAllGlobalNames';
import { getMethodList as sharedGetMethodList } from './queries/getMethodList';
import { getSourceOffsets as sharedGetSourceOffsets } from './queries/getSourceOffsets';
import { getStepPointSelectorRanges as sharedGetStepPointSelectorRanges } from './debugger/queries/getStepPointSelectorRanges';
import { getStepPointBundle as sharedGetStepPointBundle } from './debugger/queries/getStepPointBundle';
import { listRowanProjects as sharedListRowanProjects } from './queries/rowan/listRowanProjects';
import { getGemCacheKB as sharedGetGemCacheKB } from './queries/rowan/getGemCacheKB';
import { exportRowanProject as sharedExportRowanProject } from './queries/rowan/exportRowanProject';
import { findRowanClassOwners as sharedFindRowanClassOwners } from './queries/rowan/findRowanClassOwners';
import { listAllRowanClasses as sharedListAllRowanClasses } from './queries/rowan/listAllRowanClasses';
import {
  buildLoadRowanProjectCode,
  parseRowanLoadResult,
  RowanLoadResult,
} from './queries/rowan/loadRowanProject';
import { diffRowanProject as sharedDiffRowanProject } from './queries/rowan/diffRowanProject';
import { unloadRowanProject as sharedUnloadRowanProject } from './queries/rowan/unloadRowanProject';
import {
  canForkGem as sharedCanForkGem,
  forkGemRunning as sharedForkGemRunning,
} from './queries/forkGem';
import { gemNrsFor } from './loginTypes';
import {
  hierarchyImplementorsOf as sharedHierarchyImplementorsOf,
  implementorsOf as sharedImplementorsOf,
  referencesToClassInDictAsync as sharedReferencesToClassInDictAsync,
  referencesToObject as sharedReferencesToObject,
  searchMethodSourceAsync as sharedSearchMethodSourceAsync,
  sendersOf as sharedSendersOf,
  sendersOfAsync as sharedSendersOfAsync,
  sendSitesOfAsync as sharedSendSitesOfAsync,
  MethodSearchResult,
  SourceScanMode,
} from './queries/methodSearch';
import { methodsAccessingInstVarAsync as sharedMethodsAccessingInstVarAsync } from './refactoring/queries/methodsAccessingInstVar';
import { methodsAccessingClassVarAsync as sharedMethodsAccessingClassVarAsync } from './refactoring/queries/methodsAccessingClassVar';

// Write-path shared queries.
import { compileMethod as sharedCompileMethod } from './queries/compileMethod';
import { compileClassDefinition as sharedCompileClassDefinition } from './queries/compileClassDefinition';
import { ClassRedefinition, redefineClass as sharedRedefineClass } from './queries/redefineClass';
import {
  SavedClassDefinition,
  saveClassDefinition as sharedSaveClassDefinition,
} from './queries/saveClassDefinition';
import { setClassComment as sharedSetClassComment } from './queries/setClassComment';
import { deleteMethod as sharedDeleteMethod } from './queries/deleteMethod';
import { recategorizeMethod as sharedRecategorizeMethod } from './queries/recategorizeMethod';
import { recategorizeClass as sharedRecategorizeClass } from './queries/recategorizeClass';
import { copyMethodToClass as sharedCopyMethodToClass } from './queries/copyMethodToClass';
import { renameCategory as sharedRenameCategory } from './queries/renameCategory';
import { removeMethodCategory as sharedRemoveMethodCategory } from './queries/removeMethodCategory';
import { removeCategory as sharedRemoveCategory } from './queries/removeCategory';
import { deleteClass as sharedDeleteClass } from './queries/deleteClass';
import { moveClass as sharedMoveClass } from './queries/moveClass';
import { addDictionary as sharedAddDictionary } from './queries/addDictionary';
import { removeDictionary as sharedRemoveDictionary } from './queries/removeDictionary';
import { renameDictionary as sharedRenameDictionary } from './queries/renameDictionary';
import { renameClassCategory as sharedRenameClassCategory } from './queries/renameClassCategory';
import { moveDictionaryUp as sharedMoveDictionaryUp } from './queries/moveDictionaryUp';
import { moveDictionaryDown as sharedMoveDictionaryDown } from './queries/moveDictionaryDown';
import { setBreakAtStepPoint as sharedSetBreakAtStepPoint } from './debugger/queries/setBreakAtStepPoint';
import { clearBreakAtStepPoint as sharedClearBreakAtStepPoint } from './debugger/queries/clearBreakAtStepPoint';
import { clearAllBreaks as sharedClearAllBreaks } from './debugger/queries/clearAllBreaks';
import { disableBreakAtStepPoint as sharedDisableBreakAtStepPoint } from './debugger/queries/disableBreakAtStepPoint';
import { getAllBreakpoints as sharedGetAllBreakpoints } from './debugger/queries/getAllBreakpoints';
import type { GemStoneBreakpoint } from './debugger/queries/getAllBreakpoints';
import {
  enableAllBreakpoints as sharedEnableAllBreakpoints,
  disableAllBreakpoints as sharedDisableAllBreakpoints,
  removeAllBreakpoints as sharedRemoveAllBreakpoints,
  hasBreakpoints as sharedHasBreakpoints,
  breakpointByOop as sharedBreakpointByOop,
} from './debugger/queries/breakpointGlobals';

// Re-export shared types so existing callers (extension.ts, systemBrowser.ts, etc.)
// can continue to import them from './browserQueries'.
export type { DictEntry } from './queries/getDictionaryEntries';
export type {
  ClassRedefinition,
  MethodNotCopied,
  ReversionedSubclass,
} from './queries/redefineClass';
export type { GlobalEntry } from './globalsBrowser/queries/getGlobalsForDictionary';
export type { ClassNameEntry } from './queries/getAllClassNames';
export type { ClassCategoryEntry } from './queries/getClassesWithCategory';
export type { DictionaryListing } from './queries/getDictionaryListing';
export type { EnvCategoryLine } from './queries/getClassEnvironments';
export type { MethodInstVarAccess } from './queries/getMethodInstVarAccess';
export type { ClassHierarchyEntry } from './queries/getClassHierarchy';
export type { DescendantClass } from './refactoring/queries/getClassDescendantNames';
export type { MoveArgs } from './refactoring/queries/previewInstVarStructure';
export type { MethodEntry } from './queries/getMethodList';
export type { StepPointSelectorInfo } from './debugger/queries/getStepPointSelectorRanges';
export type { StepPointBundle } from './debugger/queries/getStepPointBundle';
export type { GemStoneBreakpoint } from './debugger/queries/getAllBreakpoints';
export type { MethodSearchResult } from './queries/methodSearch';
export type { RowanProject, RowanProjectList } from './queries/rowan/listRowanProjects';
export type { RowanExportResult } from './queries/rowan/exportRowanProject';
export type { RowanClassOwner, RowanClassOwners } from './queries/rowan/findRowanClassOwners';
export type { RowanClassLocation } from './queries/rowan/listAllRowanClasses';
export type { RowanLoadResult } from './queries/rowan/loadRowanProject';
export type { RowanDiff, RowanDiffOp } from './queries/rowan/diffRowanProject';
export { formatRowanDiff } from './queries/rowan/diffRowanProject';
export type { RowanUnloadResult } from './queries/rowan/unloadRowanProject';
export type {
  RenameClassScope,
  RenameClassOptions,
} from './refactoring/queries/previewRenameClass';
export type { ClassVersionInfo } from './refactoring/queries/getClassVersions';
export type { ClassRowContents } from './queries/classRowContents';

export class BrowserQueryError extends Error {
  constructor(
    message: string,
    public readonly gciErrorNumber: number = 0,
  ) {
    super(message);
  }
}

/**
 * The user's own Stop, arriving as a raw Break error: the run's code has no
 * handler for it, or the gem took it before the handler was set up (a gem that
 * starts the call late). Its process is already being cleared.
 */
export class StoppedByBreakError extends BrowserQueryError {}

/**
 * Whether `e` is a query refused because a call already held the session.
 * Such a refusal says nothing about the answer and passes once the session is
 * free, so a caller that remembers answers shouldn't remember it.
 */
export function isBusyRefusal(e: unknown): boolean {
  return e instanceof BrowserQueryError && e.gciErrorNumber === GCI_ERR_OP_IN_PROGRESS;
}

/**
 * Whether `e` ended a query in a way the user has already been told about: the session refused it
 * as busy (the runner's notice says what holds it) or the user stopped it. A caller adds no
 * message of its own for these.
 */
export function isQuietEnding(e: unknown): boolean {
  return isBusyRefusal(e) || e instanceof NbCancelledError;
}

function resolveClassUtf8(session: ActiveSession): bigint {
  return session.utf8ClassOop();
}

// Evaluates `code` and fetches its result as a UTF-8 string via
// GciLibrary.executeAndFetchString, which explicitly encodes the evaluated
// result as UTF-8 in Smalltalk before paging it out, so results decode
// correctly regardless of their original encoding and are not capped at a
// single fixed-size buffer.
export function executeFetchString(session: ActiveSession, code: string): string {
  try {
    // A call still in progress, a background clear say, would refuse this one.
    if (!session.isBusy()) return session.executeAndFetchString(code);
  } catch (e) {
    if (!(e instanceof GciLibraryError && e.number === GCI_ERR_OP_IN_PROGRESS)) {
      const msg = e instanceof Error ? e.message : String(e);
      logError(session.id, msg);
      throw new BrowserQueryError(msg);
    }
  }
  throw refusedAsBusy(session);
}

/** Set while {@link quietly} runs a query. */
let quiet = false;

/**
 * Run `query`, refused without the busy notice if the session is busy: for the
 * queries VS Code makes by itself (hover, completion, CodeLens), which would
 * otherwise raise it every couple of seconds while a run goes on. Synchronous,
 * so the setting can't carry over to anyone else's query.
 */
export function quietly<T>(query: () => T): T {
  const was = quiet;
  quiet = true;
  try {
    return query();
  } finally {
    quiet = was;
  }
}

/**
 * The error for a query a busy session refused, said in plain words, with the
 * notice that lets the user stop what holds the session.
 */
function refusedAsBusy(session: ActiveSession): BrowserQueryError {
  const message = queuedReadHolds(session) ? READ_BUSY_MESSAGE : SESSION_BUSY_MESSAGE;
  logError(session.id, message);
  if (!quiet) sayWhatHolds(session);
  return new BrowserQueryError(message, GCI_ERR_OP_IN_PROGRESS);
}

function queryFailed(session: ActiveSession, message: string, gciErrorNumber = 0) {
  logError(session.id, message);
  return new BrowserQueryError(message, gciErrorNumber);
}

/** How a non-blocking string query reports the two endings its callers tell apart. */
interface StringQueryEndings {
  /** The error for the user's own stop, once the gem answers it with a Break. */
  stopped: (message: string, gciErrorNumber: number) => Error;
  /** Whether a busy session is reported as `NbSessionBusyError` rather than a `BrowserQueryError`. */
  busyAsNbSessionBusyError: boolean;
}

/**
 * The one non-blocking string query both executors below run: evaluates `code` without blocking
 * the extension host, then answers its result as a UTF-8 string, however large, and releases it in
 * the gem. Reading the result back still blocks: encoding it and fetching its bytes are blocking
 * GCI calls, so the stall grows with the size of the result.
 */
async function fetchStringNonBlocking(
  session: ActiveSession,
  code: string,
  endings: StringQueryEndings,
  opts: Pick<
    NbRunOptions,
    | 'title'
    | 'label'
    | 'suppressNotification'
    | 'onStart'
    | 'stopWhileWaitingForSession'
    | 'queuedRead'
    | 'waitForRun'
    | 'onWaitForRun'
  >,
  maxBytes?: number,
): Promise<string> {
  const refused = (): Error => {
    const error = refusedAsBusy(session);
    return endings.busyAsNbSessionBusyError ? new NbSessionBusyError(error.message) : error;
  };
  try {
    return await runNbCall(
      session,
      () => {
        // runNbCall already refuses a busy session before calling this, so this check only backs it
        // up should that ever change. GemStone's own refusal below still happens: a second
        // ActiveSession on the same login can hold the session where isBusy() can't see it.
        if (session.isBusy()) throw refused();
        const started = session.GciTsNbExecute(
          code,
          resolveClassUtf8(session),
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        );
        if (started.err.number === GCI_ERR_OP_IN_PROGRESS) throw refused();
        if (!started.success) {
          throw queryFailed(
            session,
            explainGciError(started.err) || `GCI error ${started.err.number}`,
            started.err.number,
          );
        }
        return started;
      },
      async () => {
        const { result, err } = session.GciTsNbResult();
        if (err.number !== 0) {
          const msg = explainGciError(err) || `GCI error ${err.number}`;
          // The gem answers a Cancel's soft break with a Break error, not a result.
          if (discardStoppedProcess(session, err)) {
            logInfo(`[Session ${session.id}] Stopped: ${msg}`);
            throw endings.stopped(msg, err.number);
          }
          // Awaited, so the next query finds the session free rather than refused.
          await clearInBackground(session, processToClear(session, err.context));
          throw queryFailed(session, msg, err.number);
        }
        try {
          return maxBytes === undefined
            ? session.fetchStringAndRelease(result)
            : session.fetchStringAndRelease(result, maxBytes);
        } catch (e) {
          throw queryFailed(
            session,
            e instanceof Error ? e.message : String(e),
            e instanceof GciLibraryError ? e.number : 0,
          );
        }
      },
      { ...opts, disposableProcess: true, disposableResult: true },
    );
  } catch (e) {
    // nbRunner has already told the user what holds the session.
    if (e instanceof NbSessionBusyError && !endings.busyAsNbSessionBusyError) {
      throw queryFailed(session, e.message, GCI_ERR_OP_IN_PROGRESS);
    }
    throw e;
  }
}

/**
 * Evaluates `code` without blocking the extension host and answers its result
 * as a UTF-8 string; see {@link fetchStringNonBlocking}. A query that runs
 * past a couple of seconds shows a notification with Cancel.
 *
 * Pick this one for a new query. Pick {@link executeFetchStringNb} only when
 * the caller tells the user's own stop or a busy session apart from other
 * failures by their error class.
 *
 * @param title - What that notification says. Defaults to a generic "Running
 * query…".
 * @throws {@link BrowserQueryError} (as a rejection) if the session is busy
 * with another call, another query included (a queued read is waited out for up
 * to `READ_WAIT_MS` first), if the code fails to compile or
 * execute, or if the result cannot be resolved to a String.
 * @throws {@link NbCancelledError} (as a rejection) if the user cancels the
 * query or a logout stops it.
 * @throws Error (as a rejection) if polling the session fails or the session
 * ends while the query runs.
 */
export function executeFetchStringAsync(
  session: ActiveSession,
  code: string,
  title = 'GemStone: Running query…',
  // Handed this call's own canceller once it starts, for a caller that stops the query from its own
  // UI. Use it rather than `cancelRunOn`, which stops whatever is running on the session.
  onStart?: NbRunOptions['onStart'],
  stopWhileWaitingForSession?: AbortSignal,
): Promise<string> {
  return fetchStringNonBlocking(
    session,
    code,
    { stopped: () => new NbCancelledError(), busyAsNbSessionBusyError: false },
    { title, label: codeLabel(code), onStart, stopWhileWaitingForSession },
  );
}

/** A query in the GCI log: its first line that is neither blank nor its temporaries, cut short. */
export function codeLabel(code: string): string {
  const line =
    code
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '' && !/^\|[^|]*\|$/.test(l)) ?? '';
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
}

/**
 * Binds a session to the {@link NbQueryExecutor} shape, so its queries run
 * without blocking the extension host.
 *
 * @param activeSession - The active GCI session to execute against.
 * @param title - What the notification of a query that runs long says.
 * @returns An {@link NbQueryExecutor} that runs `code` in `session` and
 * resolves to its String result.
 */
export function nbQueryExecutorUsing(
  activeSession: ActiveSession,
  title?: string,
): NbQueryExecutor {
  return (code) => executeFetchStringAsync(activeSession, code, title);
}

/**
 * Lets the query behind a cancelled one wait until the session is free again. Only a query's own
 * process is cleared, with no code of the user's to run, so this is short; a call the gem won't
 * stop holds it only as long as the runner keeps collecting the call.
 */
function cleanUpAfterCancel(session: ActiveSession) {
  return async (e: unknown): Promise<void> => {
    if (!(e instanceof NbCancelledError)) return;
    const letGoInTime = sayStillRunningUnlessItEnds(session);
    try {
      await stoppedRunLetGo(session);
    } finally {
      letGoInTime();
    }
  };
}

// Each session's last queued query. Keyed by id, not by ActiveSession: tests
// wrap one login in several objects (#802).
const queryTails = new Map<number, Promise<unknown>>();

/**
 * Binds a session to the {@link NbQueryExecutor} shape, so its queries run
 * without blocking the extension host and wait for the session's earlier
 * queued queries to settle instead of being refused because one of them is
 * still running. Queries settle in the order they were made, and one that
 * fails doesn't hold up the ones behind it. A query with nothing queued
 * before it starts at once.
 *
 * Only queued queries wait for each other. Anything else running on the
 * session (another query, Execute It, a debugger step) still refuses a queued
 * query as busy once its turn comes. The other way round, a call started while
 * a queued query runs waits for it, up to `READ_WAIT_MS` (see `whenSessionFree`),
 * and a blocking one is refused with `READ_BUSY_MESSAGE` and no offer to stop it.
 *
 * A cancelled query leaves the session clearing its process for a moment, so
 * the query queued behind it waits for that clean-up rather than being refused.
 * A clean-up still going after NOTICE_GRACE_MS gets the "still cleaning up"
 * notice, and the wait is bounded as {@link stoppedRunLetGo}'s is.
 *
 * Cancelling `token` stops a query still waiting its turn before it is sent, and gives the one
 * running a soft break, as the notification's Cancel does. Either rejects with `NbCancelledError`.
 *
 * @param activeSession - The active GCI session to execute against.
 * @param title - What the notification of a query that runs long says.
 * @param token - Stops the executor's queries when cancelled.
 * @param opts.quiet - No notification of the query's own, for a caller that shows its progress and
 * cancels through `token`.
 * @param opts.runWait - Given, a query whose turn comes while a run holds the session waits that run
 * out instead of being refused, as a click does (see {@link startWaiting}); its `withdraw` takes
 * back a query still waiting, never one already sent.
 * @returns An {@link NbQueryExecutor} that runs `code` in `session` after the
 * session's earlier queued queries and resolves to its String result.
 */
export function queuedNbQueryExecutorUsing(
  activeSession: ActiveSession,
  title?: string,
  token?: CancellationToken,
  { quiet = false, runWait }: { quiet?: boolean; runWait?: ClickWait } = {},
): NbQueryExecutor {
  const wait = runWait && {
    waitForRun: true,
    onWaitForRun: () => startWaiting(activeSession, runWait),
    withdraw: runWait.withdraw,
  };
  return (code) =>
    queuedQuery(queryTails, activeSession, code, title, token, {
      ...wait,
      suppressNotification: quiet,
    });
}

// Each session's last ordered edit, kept apart from queryTails: an edit waiting for a run must
// not hold up the reads behind it, which would wait silently.
const editTails = new Map<number, Promise<unknown>>();

/**
 * Binds a session to the {@link NbQueryExecutor} shape for edits, which are never refused
 * (category B, "Ordered edits", in the Contention categories of
 * `docs/explanation/non-blocking-gemstone-calls.md`). An edit runs without blocking the extension
 * host, after the session's earlier edits, in the order they were made, the way
 * {@link queuedNbQueryExecutorUsing}'s queries do. Unlike them, it also waits out whatever else
 * holds the session, a user's run included, however long it takes.
 *
 * While it waits for a run, a notification says so, with a Cancel that takes the edit out of the
 * queue: it rejects with `NbCancelledError` and is never sent. With `quiet`, for clean-up the user
 * didn't ask for, it waits without the notification.
 */
export function orderedEditNbQueryExecutorUsing(
  activeSession: ActiveSession,
  title: string,
  { quiet = false }: { quiet?: boolean } = {},
): NbQueryExecutor {
  return (code) => {
    const cancel = new vscode.CancellationTokenSource();
    let sent: () => void = () => {};
    const sayWaiting = (): void => {
      void vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `${title} Waiting for the run to finish.`,
          cancellable: true,
        },
        (_progress, token) => {
          token.onCancellationRequested(() => cancel.cancel());
          return new Promise<void>((resolve) => (sent = resolve));
        },
      );
    };
    const edit = queuedQuery(editTails, activeSession, code, title, cancel.token, {
      waitForRun: true,
      onWaitForRun: quiet ? undefined : sayWaiting,
      onStarted: () => sent(),
    });
    const done = (): void => {
      sent();
      cancel.dispose();
    };
    edit.then(done, done);
    return edit;
  };
}

/** How an Explorer click waits for a run that holds its session. */
export interface ClickWait {
  /** Takes the click back while it waits. Once sent, it answers as usual. */
  withdraw: CancellationToken;
  /** Called once, when the click finds the session held and starts to wait. */
  onWaitForRun: () => void;
}

/**
 * Binds a session to the {@link NbQueryExecutor} shape for an Explorer click (category D,
 * "Navigation reads", in the Contention categories of `docs/explanation/non-blocking-gemstone-calls.md`).
 * A click waits out a run holding the session instead of being refused, with no "run in progress"
 * notice (see {@link startWaiting}), then goes through the read queue like any other read, so the
 * reads made meanwhile wait behind it. A run that takes the session before its turn comes is
 * waited out too. Nothing is sent while it waits, so taking it back stops nothing on the stone.
 */
export function clickNbQueryExecutorUsing(
  activeSession: ActiveSession,
  title: string,
  wait: ClickWait,
): NbQueryExecutor {
  const read = queuedNbQueryExecutorUsing(activeSession, title, undefined, { runWait: wait });
  return async (code) => {
    await waitForRunToEnd(activeSession, wait);
    return await read(code);
  };
}

/**
 * Settles once no run holds the session, waiting as {@link clickNbQueryExecutorUsing}'s clicks do,
 * for a click whose read VS Code makes, such as opening a method's tab. Sends nothing.
 */
export async function waitForRunToEnd(
  activeSession: ActiveSession,
  click: ClickWait,
  { untilFree = false }: { untilFree?: boolean } = {},
): Promise<void> {
  if (click.withdraw.isCancellationRequested) throw new NbCancelledError();
  // A queued read is Jasper's own short read, which the read queue orders behind; only a run is
  // waited out here, unless the caller's next call blocks and so needs the session free.
  if (!runHolds(activeSession) || (!untilFree && queuedReadHolds(activeSession))) return;
  const withdraw = stopOnCancel(click.withdraw);
  try {
    await whenSessionFree(activeSession, () => undefined, withdraw.stopWhileWaitingForSession, {
      waitForRun: true,
      onWaitForRun: () => startWaiting(activeSession, click),
    });
  } finally {
    withdraw.dispose();
  }
}

/**
 * Waits, up to `ms`, for a run holding the session to end, sending nothing meanwhile. Answers false
 * when a run still holds it then. For a caller that can't press Stop, such as an agent's tool call,
 * which then reports the session busy rather than waiting on a run that may never end.
 */
export async function waitForRunUpTo(activeSession: ActiveSession, ms: number): Promise<boolean> {
  const giveUp = new vscode.CancellationTokenSource();
  const timer = setTimeout(() => giveUp.cancel(), ms);
  try {
    await waitForRunToEnd(activeSession, { withdraw: giveUp.token, onWaitForRun: () => {} });
    return true;
  } catch (e) {
    if (e instanceof NbCancelledError) return false;
    throw e;
  } finally {
    clearTimeout(timer);
    giveUp.dispose();
  }
}

/**
 * A click starting to wait: a stopped run still cleaning up gets the Force Stop notice it would
 * on a refusal, so a clean-up that never ends can still be stopped.
 */
function startWaiting(activeSession: ActiveSession, click: ClickWait): void {
  if (stoppedRunHolds(activeSession)) sayStillRunning(activeSession);
  click.onWaitForRun();
}

/**
 * A signal that `withdraw` aborts only once the query has started waiting for a run, as a click's
 * withdraw does: taken back before then, it is still sent and answered.
 */
function withdrawWhileWaitingForRun(
  withdraw: CancellationToken,
  onWaitForRun: (() => void) | undefined,
): { signal: AbortSignal; onWaitForRun: () => void; dispose: () => void } {
  const stop = new AbortController();
  let waiting = false;
  const listener = withdraw.onCancellationRequested(() => {
    if (waiting) stop.abort();
  });
  return {
    signal: stop.signal,
    onWaitForRun: () => {
      waiting = true;
      if (withdraw.isCancellationRequested) stop.abort();
      onWaitForRun?.();
    },
    dispose: () => listener.dispose(),
  };
}

/**
 * One query of a queued executor: it waits for the last one in `tails` for its session to settle,
 * and for a cancelled one's clean-up, then runs. See {@link queuedNbQueryExecutorUsing}.
 */
function queuedQuery(
  tails: Map<number, Promise<unknown>>,
  activeSession: ActiveSession,
  code: string,
  title: string | undefined,
  token: CancellationToken | undefined,
  opts?: Pick<NbRunOptions, 'waitForRun' | 'onWaitForRun' | 'suppressNotification'> & {
    onStarted?: () => void;
    /** Takes the query back only while it waits for a run, unlike `token`. */
    withdraw?: CancellationToken;
  },
): Promise<string> {
  const id = activeSession.id;
  const stop = token && stopOnCancel(token);
  const runWait = opts?.withdraw && withdrawWhileWaitingForRun(opts.withdraw, opts.onWaitForRun);
  const run = (): Promise<string> => {
    // Checked here as well as by the runner, which would refuse a busy session first, with a notice.
    if (token?.isCancellationRequested) return Promise.reject(new NbCancelledError());
    return fetchStringNonBlocking(
      activeSession,
      code,
      { stopped: () => new NbCancelledError(), busyAsNbSessionBusyError: false },
      {
        title: title ?? 'GemStone: Running query…',
        label: codeLabel(code),
        suppressNotification: opts?.suppressNotification,
        onStart: (cancel, stopRequested) => {
          opts?.onStarted?.();
          stop?.onStart(cancel, stopRequested);
        },
        stopWhileWaitingForSession: stop?.stopWhileWaitingForSession ?? runWait?.signal,
        queuedRead: true,
        waitForRun: opts?.waitForRun,
        onWaitForRun: runWait?.onWaitForRun ?? opts?.onWaitForRun,
      },
    );
  };
  const previous = tails.get(id);
  const mine = previous ? previous.catch(cleanUpAfterCancel(activeSession)).then(run) : run();
  tails.set(id, mine);
  const forget = (): void => {
    if (tails.get(id) === mine) tails.delete(id);
    stop?.dispose();
    runWait?.dispose();
  };
  mine.then(forget, forget);
  return mine;
}

/**
 * The same query as {@link executeFetchStringAsync}, for a caller that tells
 * the endings below apart by their error class, such as the Testing view,
 * Rowan loads, backup and restore, the refactorings and the installers. Takes
 * a log `label` of its own, and can run without the progress notification.
 *
 * @throws {@link StoppedByBreakError} (as a rejection) when the gem answers
 * the caller's own stop with a Break.
 * @throws {@link NbSessionBusyError} (as a rejection) when another call holds
 * the session; nbRunner has already said what holds it.
 * @throws {@link BrowserQueryError} (as a rejection) if the code fails to
 * compile or execute, or if the result cannot be resolved to a String.
 * @throws {@link NbCancelledError} (as a rejection) when the runner stops
 * waiting for a call the gem won't stop, or a logout stops it.
 * @throws Error (as a rejection) if polling the session fails or the session
 * ends while the query runs.
 */
export function executeFetchStringNb(
  session: ActiveSession,
  label: string,
  code: string,
  progressTitle?: string,
  suppressNotification = false,
  // Handed a `cancel` fn once polling starts, which stops the call the way the
  // toast's Cancel does. Lets a caller drive the break from its own UI (the Testing
  // view's stop button, an Explorer row's ■) rather than only the ~2s toast.
  // See NbRunOptions.onStart for its second argument.
  onStart?: NbRunOptions['onStart'],
): Promise<string> {
  return fetchStringNonBlocking(
    session,
    code,
    {
      stopped: (msg, number) => new StoppedByBreakError(msg, number),
      busyAsNbSessionBusyError: true,
    },
    { title: progressTitle ?? `GemStone: ${label}…`, label, suppressNotification, onStart },
  );
}

// Like executeFetchString but with a caller-chosen result-buffer size instead
// of executeAndFetchString's own paging, so a multi-MB result comes back in one
// call. Result data is not logged: it can be megabytes. The class-sync transport
// uses the non-blocking form below.
export function executeFetchStringWithLimit(
  session: ActiveSession,
  label: string,
  code: string,
  maxBytes: number,
): string {
  if (session.isBusy()) throw refusedAsBusy(session);

  const oopClassUtf8 = resolveClassUtf8(session);

  const { data, err } = session.GciTsExecuteFetchBytes(
    code,
    -1,
    oopClassUtf8,
    OOP_ILLEGAL,
    OOP_NIL,
    maxBytes,
  );

  if (err.number === GCI_ERR_OP_IN_PROGRESS) throw refusedAsBusy(session);
  if (err.number !== 0) {
    const msg = explainGciError(err) || `GCI error ${err.number}`;
    logError(session.id, msg);
    clearFailedRun(session, err);
    throw new BrowserQueryError(msg, err.number);
  }
  return data;
}

/**
 * The same query as {@link executeFetchStringWithLimit}, without blocking the
 * extension host while the stone builds the result. Other calls on the session
 * wait for it as they would for a document read (see `queuedRead`), and only
 * reading the result back blocks. No notification of its own: the caller shows
 * progress and stops it through `onStart`'s cancel, or before it starts through
 * `stopWhileWaitingForSession`.
 *
 * @throws {@link BrowserQueryError} (as a rejection) if the session is busy, the
 * code fails, or the result is longer than `maxBytes`.
 * @throws {@link NbCancelledError} (as a rejection) if the call is stopped.
 */
export function executeFetchStringWithLimitAsync(
  session: ActiveSession,
  label: string,
  code: string,
  maxBytes: number,
  onStart?: NbRunOptions['onStart'],
  stopWhileWaitingForSession?: AbortSignal,
): Promise<string> {
  return fetchStringNonBlocking(
    session,
    code,
    { stopped: () => new NbCancelledError(), busyAsNbSessionBusyError: false },
    { label, suppressNotification: true, onStart, stopWhileWaitingForSession, queuedRead: true },
    maxBytes,
  );
}

/** A `LimitExecutor` bound to a session, for the sync transport; see {@link executeFetchStringWithLimitAsync}. */
export function boundLimitExecutorAsync(
  session: ActiveSession,
  onStart?: NbRunOptions['onStart'],
  stopWhileWaitingForSession?: AbortSignal,
) {
  return (label: string, code: string, maxBytes: number) =>
    executeFetchStringWithLimitAsync(
      session,
      label,
      code,
      maxBytes,
      onStart,
      stopWhileWaitingForSession,
    );
}

export function checkEnhancedInspectorAvailable(session: ActiveSession): boolean {
  try {
    const result = executeFetchString(
      session,
      "[GtRemotePhlowViewedObject notNil printString] on: Error do: [:e | 'false']",
    );
    return result.trim() === 'true';
  } catch {
    return false;
  }
}

/** Whether the server-side refactoring engine is loaded in this session's stone.
 *  Probes for the rename-instance-variable refactoring class, the entry point the
 *  Explorer's rename command drives. The engine ships as an optional, separately-
 *  installed payload, so the class name is looked up through the symbol list rather
 *  than referenced directly.
 *
 *  The lookup passes the class name as a STRING, not a `#symbol` literal: an
 *  uninterned symbol literal forces symbol creation when the expression is
 *  compiled, which throws (error 2391) on a stone whose symbol-creation gem is
 *  down — so a `#symbol` probe would blow up on exactly the bare stones this is
 *  meant to report `false` for. A String literal never creates a symbol, and
 *  `objectNamed:` resolves it against existing symbols only. */
export function checkRefactoringSupportAvailable(session: ActiveSession): boolean {
  try {
    const result = executeFetchString(
      session,
      "(System myUserProfile symbolList objectNamed: 'GsRenameInstanceVariableRefactoring') notNil printString",
    );
    return result.trim() === 'true';
  } catch {
    return false;
  }
}

/** Whether Jasper's regex support (the server plugin's `regex` feature) is present in the
 *  session's stone: probes for `GsRegexSourceSearch`, by String name for the same reason
 *  as `checkRefactoringSupportAvailable` above. `undefined` when the stone could not be
 *  asked (a busy session, say): that is not evidence the support is missing. */
export function probeRegexSupport(session: ActiveSession): boolean | undefined {
  try {
    const result = executeFetchString(
      session,
      "(System myUserProfile symbolList objectNamed: 'GsRegexSourceSearch') notNil printString",
    ).trim();
    return result === 'true' ? true : result === 'false' ? false : undefined;
  } catch {
    return undefined;
  }
}

/** `probeRegexSupport`, with "could not ask" read as absent: for callers that need a yes or no. */
export function checkRegexSupportAvailable(session: ActiveSession): boolean {
  return probeRegexSupport(session) === true;
}

/**
 * Tri-state probe of whether the session's transaction holds uncommitted changes
 * that an abort or logout would discard: `true` = pending work, `false` = clean,
 * `undefined` = couldn't tell (session busy, unreachable, or an unrecognized reply).
 *
 * Callers must treat `undefined` like `true` — prompt rather than silently
 * discard — since a failed probe is not evidence that the transaction is clean.
 */
export function sessionNeedsCommit(session: ActiveSession): boolean | undefined {
  try {
    const result = executeFetchString(session, 'System needsCommit printString').trim();
    if (result === 'true') return true;
    if (result === 'false') return false;
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Abort the session's transaction, discarding EVERY uncommitted change in it — not just
 * whatever the caller happens to be undoing. Callers must have told the user that, and
 * should probe {@link sessionNeedsCommit} first when they need to say how much is at stake.
 */
export function abortSessionTransaction(session: ActiveSession): string {
  return sharedAbortTransaction(defaultQueryExecutorUsing(session));
}

/**
 * The conflict set left by a commit this session just had refused, or undefined
 * when it could not be read (session busy, unreachable, unrecognized reply).
 *
 * Call it before anything else touches the transaction — why is the
 * queries/transactionConflicts.ts header.
 */
export function transactionConflicts(session: ActiveSession): TransactionConflicts | undefined {
  return sharedTryTransactionConflicts(defaultQueryExecutorUsing(session));
}

/**
 * Binds a session to the {@link QueryExecutor} shape shared queries expect,
 * backed by {@link executeFetchString}. This is the shared entry point used
 * across browserQueries, pythonQueries, and sunitQueries.
 *
 * @param activeSession - The active GCI session to execute against.
 * @returns A {@link QueryExecutor} that runs `code` in `session` and returns
 * its String result.
 * @throws {@link BrowserQueryError} if the session is busy, the code fails to
 * compile or execute, or the result cannot be resolved to a String.
 */
export function defaultQueryExecutorUsing(activeSession: ActiveSession): QueryExecutor {
  return (code) => executeFetchString(activeSession, code);
}

// ── Read-only queries (thin delegates to client/src/queries/) ─────────────

/** A click's executor, which waits for a run, or a queued read's, which is refused during one. */
function readExecutor(session: ActiveSession, title: string, click?: ClickWait): NbQueryExecutor {
  return click
    ? clickNbQueryExecutorUsing(session, title, click)
    : queuedNbQueryExecutorUsing(session, title);
}

export function getDictionaryNames(session: ActiveSession): string[] {
  return sharedGetDictionaryNames(defaultQueryExecutorUsing(session));
}

export function getDictionaryNamesAsync(
  session: ActiveSession,
  click?: ClickWait,
): Promise<string[]> {
  return sharedGetDictionaryNamesAsync(
    readExecutor(session, 'GemStone: Loading dictionaries…', click),
  );
}

// ── Rowan browser queries ─────────────────────────────────────────────────

export function getGemCacheKB(session: ActiveSession) {
  return sharedGetGemCacheKB(defaultQueryExecutorUsing(session));
}

export function listRowanProjects(session: ActiveSession) {
  return sharedListRowanProjects(defaultQueryExecutorUsing(session));
}

export function exportRowanProject(session: ActiveSession, projectName: string, targetDir: string) {
  return sharedExportRowanProject(defaultQueryExecutorUsing(session), projectName, targetDir);
}

export function findRowanClassOwners(session: ActiveSession, className: string) {
  return sharedFindRowanClassOwners(defaultQueryExecutorUsing(session), className);
}

export function listAllRowanClasses(session: ActiveSession) {
  return sharedListAllRowanClasses(defaultQueryExecutorUsing(session));
}

// Non-blocking load for the extension: same Smalltalk, run via
// executeFetchStringNb so a minutes-long load doesn't freeze the extension host
// and the user gets a cancellable progress notification.
export async function loadRowanProjectNb(
  session: ActiveSession,
  specPath: string,
  diskPath: string,
  progressTitle: string,
): Promise<RowanLoadResult> {
  const raw = await executeFetchStringNb(
    session,
    `loadRowanProject(${specPath})`,
    buildLoadRowanProjectCode(specPath, diskPath),
    progressTitle,
  );
  return parseRowanLoadResult(raw);
}

export function diffRowanProject(session: ActiveSession, projectName: string) {
  return sharedDiffRowanProject(defaultQueryExecutorUsing(session), projectName);
}

export function unloadRowanProject(session: ActiveSession, projectName: string) {
  return sharedUnloadRowanProject(defaultQueryExecutorUsing(session), projectName);
}

/**
 * Run `expression` in a gem of its own, as this session's user, and answer the
 * new gem's stone session id. The NetLDI comes from the session's own login —
 * GemStone's default name is wrong for most stones.
 */
/** Whether this stone's version can fork a gem at all (3.6.2 cannot). */
export function canForkGem(session: ActiveSession) {
  return sharedCanForkGem(defaultQueryExecutorUsing(session));
}

export function forkGemRunning(session: ActiveSession, expression: string) {
  return sharedForkGemRunning(
    defaultQueryExecutorUsing(session),
    expression,
    gemNrsFor(session.login),
  );
}

export function getClassNames(session: ActiveSession, dict: number | string): string[] {
  return sharedGetClassNames(defaultQueryExecutorUsing(session), dict);
}

export function getClassesWithCategory(
  session: ActiveSession,
  dict: number | string,
): ClassCategoryEntry[] {
  return sharedGetClassesWithCategory(defaultQueryExecutorUsing(session), dict);
}

export function getDictionaryListingAsync(
  session: ActiveSession,
  dict: number | string,
  click?: ClickWait,
) {
  return sharedGetDictionaryListingAsync(
    readExecutor(session, 'GemStone: Loading classes…', click),
    dict,
  );
}

export function getDictionaryClassFileOutOrder(
  session: ActiveSession,
  dict: number | string,
): string[] {
  return sharedGetDictionaryClassFileOutOrder(defaultQueryExecutorUsing(session), dict);
}

export function getDictionaryEntries(session: ActiveSession, dict: number | string) {
  return sharedGetDictionaryEntries(defaultQueryExecutorUsing(session), dict);
}

export function getGlobalsForDictionary(
  session: ActiveSession,
  dictIndex: number,
  dictName: string,
) {
  return sharedGetGlobalsForDictionary(
    queuedNbQueryExecutorUsing(session, 'GemStone: Loading globals…'),
    dictIndex,
    dictName,
  );
}

export function getMethodCategories(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  dict?: number | string,
): string[] {
  return sharedGetMethodCategories(defaultQueryExecutorUsing(session), className, isMeta, dict);
}

export function getClassEnvironments(
  session: ActiveSession,
  dictIndex: number,
  className: string,
  maxEnv: number,
) {
  return sharedGetClassEnvironments(
    defaultQueryExecutorUsing(session),
    dictIndex,
    className,
    maxEnv,
  );
}

export function getClassEnvironmentsAsync(
  session: ActiveSession,
  dictIndex: number,
  className: string,
  maxEnv: number,
  click?: ClickWait,
) {
  return sharedGetClassEnvironmentsAsync(
    readExecutor(session, 'GemStone: Loading methods…', click),
    dictIndex,
    className,
    maxEnv,
  );
}

export function getMethodInstVarAccess(
  session: ActiveSession,
  dictIndex: number,
  className: string,
  maxEnv: number,
) {
  return sharedGetMethodInstVarAccess(
    defaultQueryExecutorUsing(session),
    dictIndex,
    className,
    maxEnv,
  );
}

const OPENING_METHOD = 'GemStone: Opening method…';
const OPENING_CLASS_DEFINITION = 'GemStone: Opening class definition…';
const OPENING_CLASS_COMMENT = 'GemStone: Opening class comment…';

export function getMethodSource(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return sharedGetMethodSource(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

export function methodSource(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
): Promise<string> {
  return sharedMethodSource(
    queuedNbQueryExecutorUsing(session, OPENING_METHOD),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

export function baseMethodSource(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
): Promise<string> {
  return sharedBaseMethodSource(
    queuedNbQueryExecutorUsing(session, OPENING_METHOD),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

export function getClassDefinition(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedGetClassDefinition(defaultQueryExecutorUsing(session), className, dict);
}

export function classDefinition(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): Promise<string> {
  return sharedClassDefinition(
    queuedNbQueryExecutorUsing(session, OPENING_CLASS_DEFINITION),
    className,
    dict,
  );
}

export function classCategory(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): Promise<string> {
  return sharedClassCategory(
    queuedNbQueryExecutorUsing(session, OPENING_CLASS_DEFINITION),
    className,
    dict,
  );
}

export function classExistsInDictionary(
  session: ActiveSession,
  className: string,
  dict: number | string,
): boolean {
  return sharedClassExistsInDictionary(defaultQueryExecutorUsing(session), className, dict);
}

export function getClassComment(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedGetClassComment(defaultQueryExecutorUsing(session), className, dict);
}

export function getStoredClassComment(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedGetStoredClassComment(defaultQueryExecutorUsing(session), className, dict);
}

export function storedClassComment(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): Promise<string> {
  return sharedStoredClassComment(
    queuedNbQueryExecutorUsing(session, OPENING_CLASS_COMMENT),
    className,
    dict,
  );
}

export function canClassBeWritten(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): boolean {
  return sharedCanClassBeWritten(defaultQueryExecutorUsing(session), className, dict);
}

export function getAllClassNames(session: ActiveSession) {
  return sharedGetAllClassNames(defaultQueryExecutorUsing(session));
}

/** Every (dictionary, name) pair bound to a class, without blocking VS Code. */
export function getAllClassNamesAsync(session: ActiveSession) {
  return sharedGetAllClassNamesAsync(
    queuedNbQueryExecutorUsing(session, 'GemStone: Loading class list…'),
  );
}

/** Every dictionary that binds `className` to a class, in symbol-list order. */
export function getClassNameEntriesForAsync(
  session: ActiveSession,
  className: string,
  click?: ClickWait,
) {
  return sharedGetClassNameEntriesForAsync(
    readExecutor(session, 'GemStone: Finding class…', click),
    className,
  );
}

export function getClassHierarchy(
  session: ActiveSession,
  className: string,
  dict?: number | string,
) {
  return sharedGetClassHierarchy(defaultQueryExecutorUsing(session), className, dict);
}

export function getClassHierarchyAsync(
  session: ActiveSession,
  className: string,
  dict?: number | string,
  click?: ClickWait,
) {
  return sharedGetClassHierarchyAsync(
    readExecutor(session, 'GemStone: Loading class hierarchy…', click),
    className,
    dict,
  );
}

export function getClassDescendantNames(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): DescendantClass[] {
  return sharedGetClassDescendantNames(defaultQueryExecutorUsing(session), className, dict);
}

export function getSiblingClassNames(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string[] {
  return sharedGetSiblingClassNames(defaultQueryExecutorUsing(session), className, dict);
}

/** One class as Tonel source, or a sentinel (see `isTonelFileOutError`). */
export function fileOutClassTonel(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedFileOutClassTonel(defaultQueryExecutorUsing(session), className, dict);
}

/** Which parts of the Tonel machinery this session can reach. */
export function tonelCapability(session: ActiveSession): TonelCapabilityResult {
  return sharedTonelCapability(defaultQueryExecutorUsing(session));
}

/** Which symbol dictionaries hold a class of this name, in symbol-list order. */
export function dictionariesContainingClass(session: ActiveSession, className: string): string[] {
  return sharedDictionariesContainingClass(defaultQueryExecutorUsing(session), className);
}

/** The dictionaries a rename to `newName` would shadow: those already holding a class of that
 *  name, minus the one the renamed class lives in, excluded by identity in the stone. */
export function dictionariesShadowedByRename(
  session: ActiveSession,
  newName: string,
  oldName: string,
  dict?: number | string,
): ShadowingHolder[] {
  return sharedDictionariesShadowedByRename(
    defaultQueryExecutorUsing(session),
    newName,
    oldName,
    dict,
  );
}

export function fileOutClass(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedFileOutClass(defaultQueryExecutorUsing(session), className, dict);
}

export function fileOutHeader(session: ActiveSession): string {
  return sharedFileOutHeader(defaultQueryExecutorUsing(session));
}

export function fileOutMethod(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  dict?: number | string,
): string {
  return sharedFileOutMethod(defaultQueryExecutorUsing(session), className, isMeta, selector, dict);
}

export function fileOutMethodCategory(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  category: string,
  dict?: number | string,
): string {
  return sharedFileOutMethodCategory(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    category,
    dict,
  );
}

export function fileOutDictionary(session: ActiveSession, dict: number | string): string {
  return sharedFileOutDictionary(defaultQueryExecutorUsing(session), dict);
}

// A file-in's doit chunks and its `removeallmethods` change the repository like any other
// write, so they run inside `writing`; the file-in's own deferred region makes it one commit.
export function fileInChunk(session: ActiveSession, code: string): string {
  return writing(session, 'file-in chunk', () =>
    sharedFileInChunk(defaultQueryExecutorUsing(session), code),
  );
}

export function removeAllMethods(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  dict?: number | string,
): string {
  return writing(session, 'remove all methods', () =>
    sharedRemoveAllMethods(defaultQueryExecutorUsing(session), className, isMeta, dict),
  );
}

export function describeClass(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedDescribeClass(defaultQueryExecutorUsing(session), className, dict);
}

export function getInstVarNames(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string[] {
  return sharedGetInstVarNames(defaultQueryExecutorUsing(session), className, dict);
}

export function getDefinedInstVarNames(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string[] {
  return sharedGetDefinedInstVarNames(defaultQueryExecutorUsing(session), className, dict);
}

export function classRowContents(
  session: ActiveSession,
  className: string,
  dict?: number | string,
  click?: ClickWait,
): Promise<ClassRowContents> {
  return sharedClassRowContents(
    readExecutor(session, 'GemStone: Loading class contents…', click),
    className,
    dict,
  );
}

export function getDefinedInstVarCounts(
  session: ActiveSession,
  dict: number | string,
): Map<string, number> {
  return sharedGetDefinedInstVarCounts(defaultQueryExecutorUsing(session), dict);
}

export function getDefiningClassOfInstVar(
  session: ActiveSession,
  className: string,
  ivarName: string,
  dict?: number | string,
): DefiningClass | undefined {
  return sharedGetDefiningClassOfInstVar(
    defaultQueryExecutorUsing(session),
    className,
    ivarName,
    dict,
  );
}

export function resolveClassReference(
  session: ActiveSession,
  name: string,
): ClassReference | undefined {
  return sharedResolveClassReference(defaultQueryExecutorUsing(session), name);
}

export function classDefiningDictionaryName(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedClassDefiningDictionaryName(defaultQueryExecutorUsing(session), className, dict);
}

export function getDefiningClassOfClassVar(
  session: ActiveSession,
  className: string,
  classVarName: string,
  dict?: number | string,
): DefiningClass | undefined {
  return sharedGetDefiningClassOfClassVar(
    defaultQueryExecutorUsing(session),
    className,
    classVarName,
    dict,
  );
}

export function addClassVariable(
  session: ActiveSession,
  className: string,
  classVarName: string,
  dict?: number | string,
): string {
  return writing(session, 'class variable add', () =>
    sharedAddClassVariable(defaultQueryExecutorUsing(session), className, classVarName, dict),
  );
}

export function deleteClassVariable(
  session: ActiveSession,
  className: string,
  classVarName: string,
  dict?: number | string,
): string {
  return writing(session, 'class variable remove', () =>
    sharedDeleteClassVariable(defaultQueryExecutorUsing(session), className, classVarName, dict),
  );
}

export function addAccessors(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  accessors: Accessor[],
  dict?: number | string,
): AddAccessorsResult {
  return writing(session, 'accessors', () =>
    sharedAddAccessors(defaultQueryExecutorUsing(session), className, isMeta, accessors, dict),
  );
}

export function getDefinedClassVarNames(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string[] {
  return sharedGetDefinedClassVarNames(defaultQueryExecutorUsing(session), className, dict);
}

export function getVisibleClassVarNames(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string[] {
  return sharedGetVisibleClassVarNames(defaultQueryExecutorUsing(session), className, dict);
}

export function getDefinedClassVarCounts(
  session: ActiveSession,
  dict: number | string,
): Map<string, number> {
  return sharedGetDefinedClassVarCounts(defaultQueryExecutorUsing(session), dict);
}

export function getClassVersions(
  session: ActiveSession,
  dict: number | string,
): Map<string, ClassVersionInfo> {
  return sharedGetClassVersions(defaultQueryExecutorUsing(session), dict);
}

export function startRenameInstVarPreview(
  session: ActiveSession,
  className: string,
  oldName: string,
  newName: string,
  token: string,
  dict?: number | string,
): string {
  return sharedStartRenameInstVarPreview(
    defaultQueryExecutorUsing(session),
    className,
    oldName,
    newName,
    token,
    dict,
  );
}

export function applyRenameInstVar(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
): string {
  // Synchronous, so the invalidation is inline rather than through
  // invalidatingRefactoringUndo -- same rule, same "runs even if the apply throws".
  try {
    return sharedApplyRenameInstVar(defaultQueryExecutorUsing(session), token, deselectedIds);
  } finally {
    try {
      clearRefactoringUndo(session);
    } catch {
      /* best-effort: never let the bookkeeping fail an apply */
    }
  }
}

export function clearRenameInstVarPreview(session: ActiveSession, token: string): string {
  return sharedClearRenameInstVarPreview(defaultQueryExecutorUsing(session), token);
}

// Paginated rename-method preview: fetched NON-BLOCKING so a slow build shows a
// progress notification and keeps the extension host responsive. Pages are
// byte-bounded (PREVIEW_PAGE_BYTES) to stay under the non-blocking fetch cap.
export function startRenameMethodPreview(
  session: ActiveSession,
  className: string,
  oldSelector: string,
  newParts: string[],
  permutation: number[],
  scope: RenameMethodScope,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing rename of ${oldSelector}…`);
  return sharedStartRenameMethodPreview(
    exec,
    className,
    oldSelector,
    newParts,
    permutation,
    scope,
    token,
    maxBytes,
    dict,
  );
}

export function pageRenameMethodPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageRenameMethodPreview(exec, token, offset, maxBytes);
}

export function applyRenameMethod(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying rename…');
  return sharedApplyRenameMethod(exec, token, deselectedIds, undoLabel);
}

export function clearRenameMethodPreview(session: ActiveSession, token: string): string {
  return sharedClearRenameMethodPreview(defaultQueryExecutorUsing(session), token);
}

// Change-method-signature (M5) wrappers: mirror the rename-method ones, adding a
// pre-flight analyze (to pre-populate the signature editor) and the arity-changing
// argNames/defaults/meta arguments. Paginated preview fetched NON-BLOCKING; apply is
// server-side (no commit).
export function analyzeChangeSignature(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing signature…');
  return sharedAnalyzeChangeSignature(exec, className, selector, isMeta, dict);
}

export function startChangeSignaturePreview(
  session: ActiveSession,
  className: string,
  oldSelector: string,
  newParts: string[],
  permutation: number[],
  argNames: string[],
  defaults: string[],
  scope: ChangeSignatureScope,
  token: string,
  maxBytes: number,
  isMeta: boolean,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing signature change of ${oldSelector}…`);
  return sharedStartChangeSignaturePreview(
    exec,
    className,
    oldSelector,
    newParts,
    permutation,
    argNames,
    defaults,
    scope,
    token,
    maxBytes,
    isMeta,
    dict,
  );
}

export function pageChangeSignaturePreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageChangeSignaturePreview(exec, token, offset, maxBytes);
}

export function applyChangeSignature(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying signature change…');
  return sharedApplyChangeSignature(exec, token, deselectedIds, undoLabel);
}

export function clearChangeSignaturePreview(session: ActiveSession, token: string): string {
  return sharedClearChangeSignaturePreview(defaultQueryExecutorUsing(session), token);
}

// Push-up / push-down method (M7 / M8) wrappers: mirror the move-method shape but with
// the target(s) resolved server-side (the superclass, or the immediate subclasses).
// Paginated preview fetched NON-BLOCKING; apply is server-side (no commit).
export function analyzePushMethod(
  session: ActiveSession,
  direction: PushDirection,
  sourceClass: string,
  selectors: string[],
  isMeta: boolean,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing push…');
  return sharedAnalyzePushMethod(exec, direction, sourceClass, selectors, isMeta, dict);
}

export function startPushMethodPreview(
  session: ActiveSession,
  direction: PushDirection,
  sourceClass: string,
  selectors: string[],
  isMeta: boolean,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing push of ${sourceClass}…`);
  return sharedStartPushMethodPreview(
    exec,
    direction,
    sourceClass,
    selectors,
    isMeta,
    token,
    maxBytes,
    dict,
  );
}

export function pagePushMethodPreview(
  session: ActiveSession,
  direction: PushDirection,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPagePushMethodPreview(exec, direction, token, offset, maxBytes);
}

export function applyPushMethod(
  session: ActiveSession,
  direction: PushDirection,
  token: string,
  deselectedIds: string[],
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying push…');
  return sharedApplyPushMethod(exec, direction, token, deselectedIds, undoLabel);
}

export function clearPushMethodPreview(
  session: ActiveSession,
  direction: PushDirection,
  token: string,
): string {
  return sharedClearPushMethodPreview(defaultQueryExecutorUsing(session), direction, token);
}

// Paginated rename-class preview: fetched NON-BLOCKING (progress + responsive),
// byte-bounded pages, server-side apply. Mirrors the rename-method wrappers.
export function startRenameClassPreview(
  session: ActiveSession,
  className: string,
  newName: string,
  scope: RenameClassScope,
  options: RenameClassOptions,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing rename of ${className}…`);
  return sharedStartRenameClassPreview(
    exec,
    className,
    newName,
    scope,
    options,
    token,
    maxBytes,
    dict,
  );
}

export function pageRenameClassPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageRenameClassPreview(exec, token, offset, maxBytes);
}

export function applyRenameClass(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying rename…');
  return invalidatingRefactoringUndo(session, () =>
    sharedApplyRenameClass(exec, token, deselectedIds),
  );
}

export function clearRenameClassPreview(session: ActiveSession, token: string): string {
  return sharedClearRenameClassPreview(defaultQueryExecutorUsing(session), token);
}

// Paginated rename-class-variable preview: fetched NON-BLOCKING (progress +
// responsive), byte-bounded pages, server-side value-preserving apply. Mirrors the
// rename-method/class wrappers; the rename is all-or-nothing, so the apply always
// passes an empty deselected set.
export function startRenameClassVarPreview(
  session: ActiveSession,
  className: string,
  oldName: string,
  newName: string,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing rename of ${oldName}…`);
  return sharedStartRenameClassVarPreview(exec, className, oldName, newName, token, maxBytes, dict);
}

export function pageRenameClassVarPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageRenameClassVarPreview(exec, token, offset, maxBytes);
}

export function applyRenameClassVar(session: ActiveSession, token: string): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying rename…');
  return invalidatingRefactoringUndo(session, () => sharedApplyRenameClassVar(exec, token));
}

export function clearRenameClassVarPreview(session: ActiveSession, token: string): string {
  return sharedClearRenameClassVarPreview(defaultQueryExecutorUsing(session), token);
}

// Paginated rename-temporary/argument (R5) preview: method-local, a single
// methodRecompile change, fetched NON-BLOCKING, server-side apply. All-or-nothing,
// so the apply passes an empty deselected set.
export function startRenameTemporaryPreview(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  oldName: string,
  newName: string,
  offset: number,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing rename of ${oldName}…`);
  return sharedStartRenameTemporaryPreview(
    exec,
    className,
    selector,
    isMeta,
    oldName,
    newName,
    offset,
    token,
    maxBytes,
    dict,
  );
}

export function pageRenameTemporaryPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageRenameTemporaryPreview(exec, token, offset, maxBytes);
}

export function applyRenameTemporary(
  session: ActiveSession,
  token: string,
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying rename…');
  return sharedApplyRenameTemporary(exec, token, undoLabel);
}

export function clearRenameTemporaryPreview(session: ActiveSession, token: string): string {
  return sharedClearRenameTemporaryPreview(defaultQueryExecutorUsing(session), token);
}

export function renameTemporaryDeclineReason(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  oldName: string,
  offset: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Checking…');
  return sharedRenameTemporaryDeclineReason(
    exec,
    className,
    selector,
    isMeta,
    oldName,
    offset,
    dict,
  );
}

// Extract-method (M1) preview: pre-flight analysis, paginated start/page fetched
// NON-BLOCKING, server-side apply. The two core changes always apply; the apply
// passes the deselected DUPLICATE ids only.
export function analyzeExtractSelection(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  selStart: number,
  selStop: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing selection…');
  return sharedAnalyzeExtractSelection(exec, className, selector, isMeta, selStart, selStop, dict);
}

export function startExtractMethodPreview(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  selStart: number,
  selStop: number,
  newSelector: string,
  replaceSimilar: boolean,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing extract of ${newSelector}…`);
  return sharedStartExtractMethodPreview(
    exec,
    className,
    selector,
    isMeta,
    selStart,
    selStop,
    newSelector,
    replaceSimilar,
    token,
    maxBytes,
    dict,
  );
}

export function pageExtractMethodPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageExtractMethodPreview(exec, token, offset, maxBytes);
}

export function applyExtractMethod(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying extraction…');
  return sharedApplyExtractMethod(exec, token, deselectedIds, undoLabel);
}

export function clearExtractMethodPreview(session: ActiveSession, token: string): string {
  return sharedClearExtractMethodPreview(defaultQueryExecutorUsing(session), token);
}

export function analyzeInlineSend(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  offset: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing send…');
  return sharedAnalyzeInlineSend(exec, className, selector, isMeta, offset, dict);
}

export function startInlineMethodPreview(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  offset: number,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Previewing inline…');
  return sharedStartInlineMethodPreview(
    exec,
    className,
    selector,
    isMeta,
    offset,
    token,
    maxBytes,
    dict,
  );
}

export function pageInlineMethodPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageInlineMethodPreview(exec, token, offset, maxBytes);
}

export function applyInlineMethod(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying inline…');
  return sharedApplyInlineMethod(exec, token, deselectedIds, undoLabel);
}

export function clearInlineMethodPreview(session: ActiveSession, token: string): string {
  return sharedClearInlineMethodPreview(defaultQueryExecutorUsing(session), token);
}

// Move-method (M6) preview: pre-flight analysis (which selectors move, and why the
// rest can't), paginated start/page fetched NON-BLOCKING, server-side apply. Per
// movable selector a methodAdd (on the target) + a methodRemove (from the source);
// apply passes an empty deselected set (every change is required).
export function analyzeMoveMethod(
  session: ActiveSession,
  sourceClass: string,
  selectors: string[],
  isMeta: boolean,
  targetName: string,
  toMeta: boolean,
  dict?: number | string,
  targetDict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing move…');
  return sharedAnalyzeMoveMethod(
    exec,
    sourceClass,
    selectors,
    isMeta,
    targetName,
    toMeta,
    dict,
    targetDict,
  );
}

export function startMoveMethodPreview(
  session: ActiveSession,
  sourceClass: string,
  selectors: string[],
  isMeta: boolean,
  targetName: string,
  toMeta: boolean,
  token: string,
  maxBytes: number,
  dict?: number | string,
  targetDict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Previewing move…');
  return sharedStartMoveMethodPreview(
    exec,
    sourceClass,
    selectors,
    isMeta,
    targetName,
    toMeta,
    token,
    maxBytes,
    dict,
    targetDict,
  );
}

export function pageMoveMethodPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageMoveMethodPreview(exec, token, offset, maxBytes);
}

export function applyMoveMethod(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying move…');
  return sharedApplyMoveMethod(exec, token, deselectedIds, undoLabel);
}

export function clearMoveMethodPreview(session: ActiveSession, token: string): string {
  return sharedClearMoveMethodPreview(defaultQueryExecutorUsing(session), token);
}

// Add / remove instance-variable (V1) preview: pre-flight analysis (decline reason,
// affected count, how many methods will not recompile), paginated start/page fetched
// NON-BLOCKING, server-side apply. The structural change never commits; migrate /
// delete-history do (and are opt-in). `options` (or null) replaces the acted-on class's
// class options.
export function analyzeInstVar(
  session: ActiveSession,
  op: InstVarOp,
  className: string,
  ivarName: string,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing…');
  return sharedAnalyzeInstVar(exec, op, className, ivarName, dict);
}

export function startInstVarPreview(
  session: ActiveSession,
  op: InstVarOp,
  className: string,
  ivarName: string,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Previewing…');
  return sharedStartInstVarPreview(exec, op, className, ivarName, token, maxBytes, dict);
}

export function pageInstVarPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageInstVarPreview(exec, token, offset, maxBytes);
}

export function applyInstVar(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
  options: string[] | null,
  migrate: boolean,
  deleteHistory: boolean,
  accessors: Accessor[] = [],
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying…');
  return invalidatingRefactoringUndo(session, () =>
    sharedApplyInstVar(exec, token, deselectedIds, options, migrate, deleteHistory, accessors),
  );
}

export function clearInstVarPreview(session: ActiveSession, token: string): string {
  return sharedClearInstVarPreview(defaultQueryExecutorUsing(session), token);
}

// Extract-temporary (M3) preview: pre-flight analysis, paginated start/page fetched
// NON-BLOCKING, server-side apply. Method-local, a single methodRecompile change,
// all-or-nothing (apply passes an empty deselected set).
export function analyzeExtractTemporary(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  selStart: number,
  selStop: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing selection…');
  return sharedAnalyzeExtractTemporary(exec, className, selector, isMeta, selStart, selStop, dict);
}

export function startExtractTemporaryPreview(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  selStart: number,
  selStop: number,
  newName: string,
  replaceAll: boolean,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing extract of ${newName}…`);
  return sharedStartExtractTemporaryPreview(
    exec,
    className,
    selector,
    isMeta,
    selStart,
    selStop,
    newName,
    replaceAll,
    token,
    maxBytes,
    dict,
  );
}

export function pageExtractTemporaryPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageExtractTemporaryPreview(exec, token, offset, maxBytes);
}

export function applyExtractTemporary(
  session: ActiveSession,
  token: string,
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying extraction…');
  return sharedApplyExtractTemporary(exec, token, undoLabel);
}

export function clearExtractTemporaryPreview(session: ActiveSession, token: string): string {
  return sharedClearExtractTemporaryPreview(defaultQueryExecutorUsing(session), token);
}

// Inline-temporary (M4) preview: pre-flight analysis, paginated start/page fetched
// NON-BLOCKING, server-side apply. Method-local, a single methodRecompile change,
// all-or-nothing (apply passes an empty deselected set).
export function analyzeInlineTemporary(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  offset: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing temporary…');
  return sharedAnalyzeInlineTemporary(exec, className, selector, isMeta, offset, dict);
}

export function startInlineTemporaryPreview(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  offset: number,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Previewing inline…');
  return sharedStartInlineTemporaryPreview(
    exec,
    className,
    selector,
    isMeta,
    offset,
    token,
    maxBytes,
    dict,
  );
}

export function pageInlineTemporaryPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageInlineTemporaryPreview(exec, token, offset, maxBytes);
}

export function applyInlineTemporary(
  session: ActiveSession,
  token: string,
  undoLabel: string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying inline…');
  return sharedApplyInlineTemporary(exec, token, undoLabel);
}

export function clearInlineTemporaryPreview(session: ActiveSession, token: string): string {
  return sharedClearInlineTemporaryPreview(defaultQueryExecutorUsing(session), token);
}

// Instance-variable structure (V2 push up / V3 push down / V5 convert temporary) wrappers.
// One engine parametrized by operation; new class versions are created server-side (no
// commit). Paginated preview fetched NON-BLOCKING.
export function analyzeInstVarStructure(
  session: ActiveSession,
  op: IvarStructureOp,
  className: string,
  varName: string,
  dict?: number | string,
  extra?: ConvertTempArgs,
  moveAccessors = false,
  move?: MoveArgs,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing…');
  return sharedAnalyzeInstVarStructure(
    exec,
    op,
    className,
    varName,
    dict,
    extra,
    moveAccessors,
    move,
  );
}

export function startInstVarStructurePreview(
  session: ActiveSession,
  op: IvarStructureOp,
  className: string,
  varName: string,
  token: string,
  maxBytes: number,
  dict?: number | string,
  extra?: ConvertTempArgs,
  moveAccessors = false,
  move?: MoveArgs,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing change to ${className}…`);
  return sharedStartInstVarStructurePreview(
    exec,
    op,
    className,
    varName,
    token,
    maxBytes,
    dict,
    extra,
    moveAccessors,
    move,
  );
}

export function pageInstVarStructurePreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageInstVarStructurePreview(exec, token, offset, maxBytes);
}

export function applyInstVarStructure(
  session: ActiveSession,
  token: string,
  migrateInstances = false,
  removeOldFromHistory = false,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying change…');
  return invalidatingRefactoringUndo(session, () =>
    sharedApplyInstVarStructure(exec, token, migrateInstances, removeOldFromHistory),
  );
}

export function clearInstVarStructurePreview(session: ActiveSession, token: string): string {
  return sharedClearInstVarStructurePreview(defaultQueryExecutorUsing(session), token);
}

// Extract-superclass (V6 insert superclass / V7 extract superclass) wrappers. One engine
// (GsExtractSuperclassRefactoring) drives both; the new superclass is created server-side (no
// commit). Paginated preview fetched NON-BLOCKING.
export function candidatesForExtractSuperclass(
  session: ActiveSession,
  className: string,
  siblings: string[],
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Classifying members…');
  return sharedCandidatesForExtractSuperclass(exec, className, siblings, dict);
}

export function analyzeExtractSuperclass(
  session: ActiveSession,
  className: string,
  newName: string,
  siblings: string[],
  hoist: HoistSets,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing…');
  return sharedAnalyzeExtractSuperclass(exec, className, newName, siblings, hoist, dict);
}

export function startExtractSuperclassPreview(
  session: ActiveSession,
  className: string,
  newName: string,
  siblings: string[],
  hoist: HoistSets,
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing new superclass for ${className}…`);
  return sharedStartExtractSuperclassPreview(
    exec,
    className,
    newName,
    siblings,
    hoist,
    token,
    maxBytes,
    dict,
  );
}

export function pageExtractSuperclassPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageExtractSuperclassPreview(exec, token, offset, maxBytes);
}

export function applyExtractSuperclass(session: ActiveSession, token: string): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying change…');
  return invalidatingRefactoringUndo(session, () => sharedApplyExtractSuperclass(exec, token));
}

export function clearExtractSuperclassPreview(session: ActiveSession, token: string): string {
  return sharedClearExtractSuperclassPreview(defaultQueryExecutorUsing(session), token);
}

// Split-class (V8 / extract class) wrappers. GsSplitClassRefactoring extracts a chosen set of the
// source's own instance variables (and the methods that use them) into a new component class,
// leaving the source with a lazy accessor + delegators. Created server-side (no commit).
// Paginated preview fetched NON-BLOCKING.
export function candidatesForSplitClass(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Reading instance variables…');
  return sharedCandidatesForSplitClass(exec, className, dict);
}

export function analyzeSplitClass(
  session: ActiveSession,
  className: string,
  newName: string,
  extractIvars: string[],
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Analysing…');
  return sharedAnalyzeSplitClass(exec, className, newName, extractIvars, dict);
}

export function startSplitClassPreview(
  session: ActiveSession,
  className: string,
  newName: string,
  extractIvars: string[],
  token: string,
  maxBytes: number,
  dict?: number | string,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, `Previewing split of ${className}…`);
  return sharedStartSplitClassPreview(
    exec,
    className,
    newName,
    extractIvars,
    token,
    maxBytes,
    dict,
  );
}

export function pageSplitClassPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageSplitClassPreview(exec, token, offset, maxBytes);
}

export function applySplitClass(session: ActiveSession, token: string): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Applying change…');
  return invalidatingRefactoringUndo(session, () => sharedApplySplitClass(exec, token));
}

export function clearSplitClassPreview(session: ActiveSession, token: string): string {
  return sharedClearSplitClassPreview(defaultQueryExecutorUsing(session), token);
}

// Class-definition history (native classHistory, this-stone-only, read-only) and
// the redo (restore a historical version as a new version, no commit).
export function getClassHistory(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): string {
  return sharedGetClassHistory(defaultQueryExecutorUsing(session), className, dict);
}

export function revertClassToVersion(
  session: ActiveSession,
  className: string,
  index: number,
  dict?: number | string,
): string {
  // Not `writing`: a restore can land with some changes failed to compile, so the Explorer
  // decides whether to commit from the answer.
  return sharedRevertClassToVersion(defaultQueryExecutorUsing(session), className, index, dict);
}

// Per-method source history (in-stone, per-user, this-stone-only, read-only) and
// forgetting a method's recorded history. Restoring a version is not a query here:
// it is just a recompile through the ordinary compile path (which records it).
export function getMethodHistory(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  dict?: number | string,
): string {
  return sharedGetMethodHistory(
    defaultQueryExecutorUsing(session),
    className,
    selector,
    isMeta,
    dict,
  );
}

export function removeMethodHistory(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  dict?: number | string,
): string {
  return sharedRemoveMethodHistory(
    defaultQueryExecutorUsing(session),
    className,
    selector,
    isMeta,
    dict,
  );
}

export function globalNameInUseInDictionary(
  session: ActiveSession,
  name: string,
  dict: number | string | undefined,
): boolean {
  return sharedGlobalNameInUseInDictionary(defaultQueryExecutorUsing(session), name, dict);
}

export function globalNameInUse(session: ActiveSession, name: string): boolean {
  return sharedGlobalNameInUse(defaultQueryExecutorUsing(session), name);
}

export function isKernelClass(session: ActiveSession, name: string): boolean {
  return sharedIsKernelClass(defaultQueryExecutorUsing(session), name);
}

export function removeClassVersion(
  session: ActiveSession,
  className: string,
  index: number,
  dict?: number | string,
): string {
  return writing(session, 'class version remove', () =>
    sharedRemoveClassVersion(defaultQueryExecutorUsing(session), className, index, dict),
  );
}

export function getGrailStubReflection(
  session: ActiveSession,
  className: string,
  dict?: number | string,
): GrailStubReflection {
  return sharedGetGrailStubReflection(defaultQueryExecutorUsing(session), className, dict);
}

export function getAllSelectors(session: ActiveSession, className: string): string[] {
  return sharedGetAllSelectors(defaultQueryExecutorUsing(session), className);
}

export function getSelectorsStartingWith(session: ActiveSession, prefix: string, limit: number) {
  return sharedGetSelectorsStartingWith(defaultQueryExecutorUsing(session), prefix, limit);
}

export function getAllGlobalNames(session: ActiveSession) {
  return sharedGetAllGlobalNames(defaultQueryExecutorUsing(session));
}

export function getMethodList(session: ActiveSession, className: string) {
  return sharedGetMethodList(defaultQueryExecutorUsing(session), className);
}

export function getSourceOffsets(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
): number[] {
  return sharedGetSourceOffsets(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

export function getStepPointBundle(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
) {
  return sharedGetStepPointBundle(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

export function getStepPointSelectorRanges(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
) {
  return sharedGetStepPointSelectorRanges(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

export function searchMethodSourceAsync(
  session: ActiveSession,
  term: string,
  ignoreCase: boolean,
  mode: SourceScanMode = 'substring',
  title?: string,
) {
  return sharedSearchMethodSourceAsync(
    nbQueryExecutorUsing(session, title),
    term,
    ignoreCase,
    mode,
  );
}

// No default environment: a caller that forgot one would silently search environment 0 only.
export function sendersOf(
  session: ActiveSession,
  selector: string | readonly string[],
  environmentId: number,
) {
  return sharedSendersOf(defaultQueryExecutorUsing(session), selector, environmentId);
}

export function sendersOfAsync(
  session: ActiveSession,
  selector: string | readonly string[],
  environmentId: number,
  token?: CancellationToken,
) {
  return sharedSendersOfAsync(referenceScanExecutorUsing(session, token), selector, environmentId);
}

export function sendSitesOfAsync(
  session: ActiveSession,
  selector: string,
  environmentId: number,
  token?: CancellationToken,
) {
  return sharedSendSitesOfAsync(
    queuedNbQueryExecutorUsing(session, 'GemStone: Finding references…', token),
    selector,
    environmentId,
  );
}

export function implementorsOf(
  session: ActiveSession,
  selector: string,
  environmentId: number = 0,
) {
  return sharedImplementorsOf(defaultQueryExecutorUsing(session), selector, environmentId);
}

export function hierarchyImplementorsOf(
  session: ActiveSession,
  dictIndex: number,
  className: string,
  selector: string,
  isMeta: boolean,
  direction: 'up' | 'down',
  environmentId: number = 0,
) {
  return sharedHierarchyImplementorsOf(
    defaultQueryExecutorUsing(session),
    dictIndex,
    className,
    selector,
    isMeta,
    direction,
    environmentId,
  );
}

export function referencesToObject(
  session: ActiveSession,
  objectName: string,
  environmentId: number = 0,
) {
  return sharedReferencesToObject(defaultQueryExecutorUsing(session), objectName, environmentId);
}

// The reference scans behind a guarded delete (see `scanReferences` in gemstoneExplorer.ts). They
// run quietly: the caller shows one notification for the whole scan, with its own Cancel, which
// cancels `token`.
function referenceScanExecutorUsing(session: ActiveSession, token?: CancellationToken) {
  return queuedNbQueryExecutorUsing(session, undefined, token, { quiet: true });
}

export function referencesToClassInDictAsync(
  session: ActiveSession,
  className: string,
  dict?: number | string,
  environmentId: number = 0,
  token?: CancellationToken,
): Promise<MethodSearchResult[]> {
  return sharedReferencesToClassInDictAsync(
    referenceScanExecutorUsing(session, token),
    className,
    dict,
    environmentId,
  );
}

export function methodsAccessingInstVarAsync(
  session: ActiveSession,
  className: string,
  ivarName: string,
  dict?: number | string,
  environmentId: number = 0,
  token?: CancellationToken,
): Promise<MethodSearchResult[]> {
  return sharedMethodsAccessingInstVarAsync(
    referenceScanExecutorUsing(session, token),
    className,
    ivarName,
    dict,
    environmentId,
  );
}

export function methodsAccessingClassVarAsync(
  session: ActiveSession,
  className: string,
  classVarName: string,
  dict?: number | string,
  environmentId: number = 0,
  token?: CancellationToken,
): Promise<MethodSearchResult[]> {
  return sharedMethodsAccessingClassVarAsync(
    referenceScanExecutorUsing(session, token),
    className,
    classVarName,
    dict,
    environmentId,
  );
}

// ── Write-path queries (mutations) ─────────────────────────────────────────
// All of these delegate to the shared layer. Each write that changes the repository runs
// inside `writing`; SessionTemps-only bookkeeping and the reads here stay outside.

/**
 * Run a repository mutation, then let auto-commit have it.
 *
 * After, never around: a mutation that throws has changed nothing worth committing, and
 * committing on the way out of a failure is how a half-applied change reaches the
 * repository. Inside a deferred region (`runWithAutoCommitDeferred`) the commit is owed
 * rather than run — see `autoCommit/autoCommitRunner.ts`.
 */
function writing<T>(session: ActiveSession, what: string, run: () => T): T {
  const answer = run();
  autoCommitAfterWrite(session, what);
  return answer;
}

export function compileClassDefinition(session: ActiveSession, source: string): string {
  return writing(session, 'class definition', () =>
    sharedCompileClassDefinition(defaultQueryExecutorUsing(session), source),
  );
}

/** A class definition saved from its source alone, as the MCP tools save one (see
 *  `queries/saveClassDefinition.ts`). */
export function saveClassDefinition(session: ActiveSession, source: string): SavedClassDefinition {
  return writing(session, 'class definition', () =>
    sharedSaveClassDefinition(defaultQueryExecutorUsing(session), source),
  );
}

export function redefineClass(
  session: ActiveSession,
  source: string,
  className: string,
  dict: number | string,
  stashPrefix?: string,
): ClassRedefinition {
  return writing(session, 'class definition', () =>
    sharedRedefineClass(defaultQueryExecutorUsing(session), source, className, dict, stashPrefix),
  );
}

export function compileMethod(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  category: string,
  source: string,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return writing(session, 'method compile', () =>
    sharedCompileMethod(
      defaultQueryExecutorUsing(session),
      className,
      isMeta,
      category,
      source,
      environmentId,
      dict,
    ),
  );
}

export function setClassComment(
  session: ActiveSession,
  className: string,
  comment: string,
  dict?: number | string,
): string {
  return writing(session, 'class comment', () =>
    sharedSetClassComment(defaultQueryExecutorUsing(session), className, comment, dict),
  );
}

export function recategorizeClass(
  session: ActiveSession,
  className: string,
  newCategory: string,
  dict?: number | string,
): string {
  return writing(session, 'class category', () =>
    sharedRecategorizeClass(defaultQueryExecutorUsing(session), className, newCategory, dict),
  );
}

export function copyMethodToClass(
  session: ActiveSession,
  sourceClass: string,
  targetClass: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return writing(session, 'method copy', () =>
    sharedCopyMethodToClass(
      defaultQueryExecutorUsing(session),
      sourceClass,
      targetClass,
      isMeta,
      selector,
      environmentId,
      dict,
    ),
  );
}

export function deleteMethod(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  dict?: number | string,
): string {
  return writing(session, 'method delete', () =>
    sharedDeleteMethod(defaultQueryExecutorUsing(session), className, isMeta, selector, dict),
  );
}

export function recategorizeMethod(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  newCategory: string,
  dict?: number | string,
): string {
  return writing(session, 'method category', () =>
    sharedRecategorizeMethod(
      defaultQueryExecutorUsing(session),
      className,
      isMeta,
      selector,
      newCategory,
      dict,
    ),
  );
}

export function removeMethodCategory(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  category: string,
  dict?: number | string,
): string {
  return writing(session, 'method category remove', () =>
    sharedRemoveMethodCategory(
      defaultQueryExecutorUsing(session),
      className,
      isMeta,
      category,
      dict,
    ),
  );
}

export function renameCategory(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  oldCategory: string,
  newCategory: string,
  dict?: number | string,
): string {
  return writing(session, 'method category rename', () =>
    sharedRenameCategory(
      defaultQueryExecutorUsing(session),
      className,
      isMeta,
      oldCategory,
      newCategory,
      dict,
    ),
  );
}

export function removeCategory(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  category: string,
  dict?: number | string,
  // Highest method environment to sweep — see the query. Defaults to environment 0
  // alone, which is what every caller that does not browse higher environments wants.
  maxEnv = 0,
): string {
  return writing(session, 'class category remove', () =>
    sharedRemoveCategory(
      defaultQueryExecutorUsing(session),
      className,
      isMeta,
      category,
      dict,
      maxEnv,
    ),
  );
}

export function deleteClass(
  session: ActiveSession,
  dict: number | string,
  className: string,
): string {
  return writing(session, 'class delete', () =>
    sharedDeleteClass(defaultQueryExecutorUsing(session), dict, className),
  );
}

export function moveClass(
  session: ActiveSession,
  srcDictIndex: number,
  destDictIndex: number,
  className: string,
): string {
  return writing(session, 'class move', () =>
    sharedMoveClass(defaultQueryExecutorUsing(session), srcDictIndex, destDictIndex, className),
  );
}

export function addDictionary(session: ActiveSession, dictName: string): string {
  return writing(session, 'dictionary add', () =>
    sharedAddDictionary(defaultQueryExecutorUsing(session), dictName),
  );
}

export function removeDictionary(session: ActiveSession, dict: number | string): string {
  return writing(session, 'dictionary remove', () =>
    sharedRemoveDictionary(defaultQueryExecutorUsing(session), dict),
  );
}

export function renameDictionary(
  session: ActiveSession,
  dict: number | string,
  newName: string,
): string {
  return writing(session, 'dictionary rename', () =>
    sharedRenameDictionary(defaultQueryExecutorUsing(session), dict, newName),
  );
}

export function renameClassCategory(
  session: ActiveSession,
  dict: number | string,
  oldPath: string,
  newPath: string,
): string {
  return writing(session, 'class category rename', () =>
    sharedRenameClassCategory(defaultQueryExecutorUsing(session), dict, oldPath, newPath),
  );
}

export function moveDictionaryUp(session: ActiveSession, dictIndex: number): string {
  return writing(session, 'dictionary move', () =>
    sharedMoveDictionaryUp(defaultQueryExecutorUsing(session), dictIndex),
  );
}

export function moveDictionaryDown(session: ActiveSession, dictIndex: number): string {
  return writing(session, 'dictionary move', () =>
    sharedMoveDictionaryDown(defaultQueryExecutorUsing(session), dictIndex),
  );
}

// The breakpoint calls below are outside `writing` on purpose: a breakpoint is per-gem state
// that a commit does not persist (see `debugger/breakpointManager.ts`), so an auto-commit here
// would only commit the user's OTHER pending work at a moment they did not choose.
export function setBreakAtStepPoint(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  stepPoint: number,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return sharedSetBreakAtStepPoint(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    stepPoint,
    environmentId,
    dict,
  );
}

export function clearBreakAtStepPoint(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  stepPoint: number,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return sharedClearBreakAtStepPoint(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    stepPoint,
    environmentId,
    dict,
  );
}

export function clearAllBreaks(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return sharedClearAllBreaks(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    environmentId,
    dict,
  );
}

/**
 * A class-reshaping refactoring (#434) invalidates any recorded method undo: it creates
 * new class versions, so the recorded sources may no longer even compile into the class
 * they name, and offering to "undo the last refactoring" would name the wrong one.
 *
 * Applied here, at the single place each of their applies passes through, rather than at each
 * command's several success paths. Runs whether the apply succeeded, partly failed, or threw:
 * a partial class reshape invalidates the record just as thoroughly as a complete one.
 *
 * The three pure RENAMES (class / instance variable / class variable) go through here too, and
 * still should: this clears whatever was recorded BEFORE them. They then record a reversal of
 * their own from their command, once they have confirmed the rename actually landed -- see
 * `recordReverseRename`. The order matters and falls out naturally, because this runs when the
 * apply settles and the command records after that.
 *
 * The rest (add/remove instance variable, instance-variable structure, extract superclass,
 * split class) record nothing at all: they need machinery that does not exist yet, or would
 * lose data a by-name reversal cannot restore. Class shape has its own restore path -- the
 * Class Definition History viewer.
 */
function invalidatingRefactoringUndo(
  session: ActiveSession,
  run: () => Promise<string>,
): Promise<string> {
  const forget = (): void => {
    try {
      clearRefactoringUndo(session);
    } catch {
      /* best-effort: never let the bookkeeping fail an apply */
    }
  };
  return run().then(
    (answer) => {
      forget();
      return answer;
    },
    (e: unknown) => {
      forget();
      throw e;
    },
  );
}

// Undo the last applied refactoring (#434). The record lives in the stone, so all of
// these are round trips; the status probe is a blocking fetch (it is one small string
// and drives a menu's visibility), while the preview / page / apply are NON-BLOCKING so
// a large undo shows progress and keeps the extension host responsive.
export function refactoringUndoStatus(session: ActiveSession): string {
  return sharedRefactoringUndoStatus(defaultQueryExecutorUsing(session));
}

export function startUndoRefactoringPreview(
  session: ActiveSession,
  token: string,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Preparing the undo preview…');
  return sharedStartUndoRefactoringPreview(exec, token, maxBytes);
}

export function pageUndoRefactoringPreview(
  session: ActiveSession,
  token: string,
  offset: number,
  maxBytes: number,
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Loading more changes…');
  return sharedPageUndoRefactoringPreview(exec, token, offset, maxBytes);
}

export function applyUndoRefactoring(
  session: ActiveSession,
  token: string,
  deselectedIds: string[],
): Promise<string> {
  const exec = (label: string, code: string): Promise<string> =>
    executeFetchStringNb(session, label, code, 'Undoing the refactoring…');
  // Not `writing`: the apply answers a partial reversal rather than throwing, so whether to
  // commit is decided by `undoRefactoringCommand`, which reads the answer.
  return sharedApplyUndoRefactoring(exec, token, deselectedIds);
}

export function clearUndoRefactoringPreview(session: ActiveSession, token: string): string {
  return sharedClearUndoRefactoringPreview(defaultQueryExecutorUsing(session), token);
}

export function clearRefactoringUndo(session: ActiveSession): string {
  return sharedClearRefactoringUndo(defaultQueryExecutorUsing(session));
}

/**
 * Record that a rename landed so it can be reversed by renaming back (#434). Called by the
 * rename flows AFTER they have confirmed the forward apply succeeded, which is why this is
 * not folded into the apply wrapper the way the method refactorings' recording is: only the
 * command knows whether the rename it just ran is one worth offering to reverse.
 */
export function recordReverseRename(
  session: ActiveSession,
  kind: ReverseRenameKind,
  className: string,
  from: string,
  to: string,
  label: string,
  engineClassName: string,
  scope?: { kind: string; dictName?: string },
  classDict?: number | string,
): string {
  return sharedRecordReverseRename(
    defaultQueryExecutorUsing(session),
    kind,
    className,
    from,
    to,
    label,
    engineClassName,
    scope,
    classDict,
  );
}

/**
 * The three-step protocol for reversing a class RESHAPE that has no mirror operation (#434):
 * capture before the apply, then either commit the capture (the apply landed) or discard it.
 *
 * Kept as three explicit calls rather than a wrapper, because only the command knows whether its
 * apply really landed -- these refactorings report partial application, and a capture promoted
 * after a partial reshape would describe a state the stone was never in.
 */
export function captureClassHistory(
  session: ActiveSession,
  rootClassName: string,
  dict?: number | string,
): string {
  return sharedCaptureClassHistory(defaultQueryExecutorUsing(session), rootClassName, dict);
}

export function discardPendingCapture(session: ActiveSession): string {
  return sharedDiscardPendingCapture(defaultQueryExecutorUsing(session));
}

export function commitHistoryRevert(
  session: ActiveSession,
  label: string,
  engineClassName: string,
  createdClassNames: string[] = [],
): string {
  return sharedCommitHistoryRevert(
    defaultQueryExecutorUsing(session),
    label,
    engineClassName,
    createdClassNames,
  );
}

export function disableBreakAtStepPoint(
  session: ActiveSession,
  className: string,
  isMeta: boolean,
  selector: string,
  stepPoint: number,
  environmentId: number = 0,
  dict?: number | string,
): string {
  return sharedDisableBreakAtStepPoint(
    defaultQueryExecutorUsing(session),
    className,
    isMeta,
    selector,
    stepPoint,
    environmentId,
    dict,
  );
}

/**
 * Every breakpoint in the session's gem, read after the session's other queued
 * reads (a document opening, say) rather than refused by one.
 */
export function getAllBreakpointsInTurn(session: ActiveSession): Promise<GemStoneBreakpoint[]> {
  return sharedGetAllBreakpoints(
    queuedNbQueryExecutorUsing(session, 'GemStone: Reading breakpoints…'),
  );
}

export function enableAllBreakpoints(session: ActiveSession): string {
  return sharedEnableAllBreakpoints(defaultQueryExecutorUsing(session));
}

export function disableAllBreakpoints(session: ActiveSession): string {
  return sharedDisableAllBreakpoints(defaultQueryExecutorUsing(session));
}

export function removeAllBreakpoints(session: ActiveSession): string {
  return sharedRemoveAllBreakpoints(defaultQueryExecutorUsing(session));
}

export function hasBreakpoints(session: ActiveSession): boolean {
  return sharedHasBreakpoints(defaultQueryExecutorUsing(session));
}

export function breakpointByOop(
  session: ActiveSession,
  methodOop: string,
  op: 'setBreakAtStepPoint:' | 'disableBreakAtStepPoint:' | 'clearBreakAtStepPoint:',
  stepPoint: number,
): string {
  return sharedBreakpointByOop(defaultQueryExecutorUsing(session), methodOop, op, stepPoint);
}
