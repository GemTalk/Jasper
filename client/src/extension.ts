import * as fs from 'fs';
import { tourPhrase } from './assistant/tour';
import { SYMBOLS } from './symbolGuide/symbolGuide';
import * as path from 'path';
import { execFile } from 'child_process';
import * as vscode from 'vscode';
import { chooseInspector, toggleInspector } from './inspectorChoice';
import { disposeMatchHighlights } from './matchHighlights';
import { openDocumentAndSyncExplorer, OpenDocumentOptions } from './openDocumentAndSyncExplorer';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node';
import { LoginStorage } from './loginStorage';
import { getLoginPasswords } from './loginCredentials';
import { offerToMovePlainTextPasswords } from './plainTextPasswordOffer';
import { runStopStone } from './stopStoneManager';
import {
  AutoCommitDecorationProvider,
  GemStoneLoginItem,
  GemStoneSessionItem,
  LoginTreeProvider,
} from './loginTreeProvider';
import { registerTransactionStatusBar } from './transactionStatusBar';
import { explainGciError } from './gciLibraryError';
import { handleGemAutoAborts } from './gemAutoAbortHandling';
import {
  TRANSACTION_MODES,
  isTransactionMode,
  canBegin,
  canCommit,
  modeDescription,
  modeLabel,
  TransactionMode,
  transactionStateLabel,
} from './queries/transactionMode';
import { showConfigurationCommand } from './configuration/showConfigurationCommand';
import { resolveCommandSession, sessionTransactionCommand } from './sessionTransactionCommand';
import {
  DEFAULT_GS_PW,
  GemStoneLogin,
  buildDataCuratorLogin,
  duplicateOf,
  loginLabel,
  loginNetldiTarget,
  loginTargetKey,
  sameLoginTarget,
} from './loginTypes';
import { InFlightGuard } from './inFlightGuard';
import { LoginEditorPanel } from './loginEditorPanel';
import { SessionManager, ActiveSession } from './sessionManager';
import { watchTonelAvailability } from './tonelAvailability';
import {
  registerCopyTelemetryIdCommand,
  startActivationTelemetry,
  reportingLoginAttempt,
} from './telemetry';
import { maybeStartDatabaseAndRetry, isAlreadyRunning } from './autoStartDatabase';
import { attemptLogin } from './loginAttempt';
import { describeExternalServers, reconcileExternalServers } from './externalServerReconcile';
import { hasExternalServer } from './externalServerScan';
import { confirmReconcileExternalServers } from './externalServerPrompt';
import {
  getAutoStartMode,
  setAutoStartMode,
  confirmStartDatabase,
  configureAutoStartDatabase,
} from './autoStartPrompt';
import {
  enhancedInspectorPerfTracker,
  buildEnhancedInspectorPerfStatusBarText,
  buildEnhancedInspectorPerfClipboardText,
  buildEnhancedInspectorPerfQuickPickItems,
  RESET_LABEL,
  COPY_LABEL,
} from './enhancedInspector/enhancedInspectorPerfTracker';
import { CodeExecutor } from './codeExecutor';
import { SystemBrowser } from './systemBrowser';
import { showMethodResults as showMethodResultsFor } from './methodResultsPicker';
import { registerOmniSearch, OmniSearchRegistration } from './omniSearch/omniSearchCommand';
import {
  startSeasideServer,
  stopSeasideServer,
  stopAllSeasideServers,
  SEASIDE_DEFAULT_PORT,
} from './seasideServer';
import {
  findRowanLoadSpecs,
  deriveRepoName,
  cloneGitRepo,
  updateGitRepo,
  normalizeGitUrl,
} from './rowanLoad';
import {
  cancelRunOn,
  clearHolds,
  NbCancelledError,
  setRunInProgressHandler,
  setStillRunningHandler,
  setStoppedRunCollectedHandler,
  stoppedRunHolds,
} from './nbRunner';
import { GCI_ERR_OP_IN_PROGRESS } from './gciConstants';
import { forceStop, loginSerialOf, rearmAfterForceStop } from './forceStop';
import {
  signalableGems,
  killStoneSession,
  listStoneSessions,
  stopStoneSession,
} from './stoneSessions/stoneSessions';
import { StoneSessions } from './stoneSessions/stoneSessionsView';
import { isThisMachine } from './thisMachine';
import { showRunInProgress, showStillRunning } from './stillRunningNotice';
import { RowanRepoRegistry } from './rowanRepos';
import {
  RowanTreeProvider,
  RowanRepoItem,
  RowanLoadedProjectItem,
  RowanChangesProjectItem,
} from './rowanTreeProvider';
import { isRowanProjectRoot } from './rowanProject';
import { RowanProjectTreeProvider } from './rowanProjectView';
import { createRowanProject } from './rowanCreate';
import {
  addProjectDependency,
  dependencyNameFromGitUrl,
  ProjectDependency,
} from './rowanDependency';
import { shouldLoadAfterAddingDependency } from './rowanLoadPrompt';
import { RowanDecorationProvider } from './rowanDecorations';
import { ActiveEditorDecorationProvider } from './activeEditorDecoration';
import { findMethodInClass } from './commands/findMethodInClass';
import { pickClass } from './commands/classPicker';
import { showClassHierarchy } from './commands/classHierarchy';
import { revealInspect, revealInspectorOn, revealOrInspect, routeInspect } from './inspectRouter';
import {
  maybeOfferServerSupport,
  getAutoInstallMode,
  updateServerSupport,
  checkServerSupportAtLogin,
  runInstallServerSupport,
  runUninstallServerSupport,
} from './optionalSupportOffer';
import { noticeDifferentServerSupport, runShowServerSupportStatus } from './serverSupportStatus';
import { refreshEnhancedInspectorAvailable } from './enhancedInspector/enhancedInspectorAvailability';
import { refreshRefactoringSupportAvailable } from './refactoring/refactoringAvailability';
import { refreshRegexSupportAvailable } from './regex/regexAvailability';
import { refreshUndoUi } from './undo/undoUi';
import { undoLastCommand } from './undo/undoLastCommand';
import { FS_CHANGED_COMMAND, SEARCH_RESYNC_COMMAND } from './undo/afterUndo';
import { resyncEditorsAfterAbort } from './afterAbort';
import { GlobalsBrowser } from './globalsBrowser/globalsBrowser';
import { BasicInspector } from './basicInspector/basicInspector';
import { clearUndoStack, onUndoStackChanged, peekUndoEntry, recordAsOne } from './undo/undoStack';
import {
  AUTO_COMMIT_NEEDS_AUTO_BEGIN,
  autoCommitBlockedByMode,
  getAutoCommitStatus,
} from './autoCommit/autoCommitState';
import {
  autoCommitTransactionSettled,
  runWithAutoCommitDeferred,
  setAutoCommitCommittedHandler,
  setAutoCommitFailureHandler,
} from './autoCommit/autoCommitRunner';
import {
  reportAutoCommitFailure,
  registerAutoCommitSessionHooks,
  setAutoCommitAbortHandler,
  setAutoCommitCommitHandler,
  recoverAutoCommit,
  toggleAutoCommit,
  TOGGLE_AUTO_COMMIT_COMMAND,
} from './autoCommit/autoCommitUi';
import { registerStashRelease } from './undo/releaseStash';
import { registerSessionTeardown } from './sessionTeardown';
import { supportsEnhancedInspector } from './enhancedInspector/enhancedInspectorInstall';
import { DebuggerPanel } from './debugger/debuggerPanel';
import { InlineValuesCodeLensProvider } from './inlineValuesCodeLens';
import {
  GemStoneFileSystemProvider,
  MethodCompiledEvent,
  ClassDefinitionCompiledEvent,
  installStaleGemstoneTabReaper,
  parseMethodUri,
  classCompiledTarget,
  isMethodEditorUri,
  isClassCommentUri,
  registerGemStoneFileSystem,
} from './gemstoneFileSystemProvider';
import {
  GCI_PROVIDER_SELECTORS,
  COMPLETION_SELECTORS,
  METHOD_LANGUAGE,
  SMALLTALK_LANGUAGE,
  withGemstoneLanguage,
} from './languageIds';
import { provideDocumentFormattingEdits } from './formattingMiddleware';
import { sessionForDocument } from './selectorProviders';
import {
  completionMiddleware,
  syncWordSuggestionRecordAcrossMachines,
  syncWordSuggestions,
} from './completionSetting';
import { promptComment, openCodeWorkspace, openExampleWorkspace, openWorkspace } from './workspace';
import {
  GETTING_STARTED_WALKTHROUGH_ID,
  openGettingStarted,
  openWalkthroughPage,
  runWorkspaceSample,
} from './walkthroughPage';
import { HeldDisplay } from './assistant/heldDisplay';
import { assistantActions } from './assistant/assistantActions';
import { showProposalExample, showWhatApplyCreated } from './assistant/afterApply';
import {
  AnswerData,
  AnswerStore,
  proposalDiagramTitle,
  answerChart,
  answerClasses,
  configurationTitle,
  defaultFormat,
  measuredText,
  methodHistoryTitle,
} from './assistant/answerFormats';
import { debugTestAnswer, testRunAnswer } from './assistant/testResults';
import { readMethodMeasures } from './assistant/queries/methodMeasures';
import { methodHistoryLines, readMethodHistory } from './methodHistory/readMethodHistory';
import { gemConfiguration, stoneConfiguration } from './configuration/queries/configurationReport';
import { ChartPanels } from './assistant/chartPanel';
import { CardPanels } from './assistant/cardsPanel';
import { implementorsNear, readCard } from './assistant/queries/methodCards';
import { ProposalPanels, proposalSessionGone } from './assistant/proposalPanel';
import { CodeHighlights } from './assistant/codeHighlights';
import {
  inspectFromGraph,
  refreshIfScanMoved,
  setReferenceScanRunner,
  showReferenceScan,
} from './assistant/referenceScans';
import { fetchObjectHeaderAsync } from './basicInspector/queries/basicInspectorQueries';
import { INSPECTED_PRINT_LIMIT } from './assistant/queries/objectFromCode';
import { scanExecutor } from './assistant/queries/scanExecutor';
import { highlightsReply } from './assistant/highlightPlaces';
import {
  assistantCodeExecutor,
  classDiagramExecutor,
  methodCardsExecutor,
} from './assistant/queries/scanExecutor';
import { proposalApplyDeps, rereadWhenFree, whileFree } from './assistant/proposalApply';
import { rereadProposal, rereadProposalNb } from './assistant/queries/proposalSources';
import { connectedTo, proposalClasses, readClassDiagram } from './assistant/queries/classDiagram';
import { ClassChain, HIERARCHY_LIMIT, superclassChains } from './assistant/queries/hierarchy';
import { openScratchNotebook } from './scratchNotebook';
import {
  chooseActiveSession,
  describeSession,
  multipleSessionMode,
  onDidChangeActiveSession,
  onDidChangeSessionMode,
  WorkspaceSessionLensProvider,
  WORKSPACE_SESSION_SELECTORS,
} from './activeSessionDisplay';
import { SessionEditorDecorationProvider } from './sessionEditorDecoration';
import { ClassSideEditorDecorationProvider } from './classSideEditorDecoration';
import { registerStartHere, StartHereStatusBar, resetStartHere } from './startHere';
import { registerSymbolGuideCommands } from './symbolGuide/showSymbolGuide';
import { openTutorialNotebook, registerTutorialContext } from './tutorialNotebook';
import { GemStoneDebugSession } from './debugger/gemstoneDebugSession';
import { registerGemStoneExplorer } from './gemstoneExplorer';
import { registerMethodHistoryDiff } from './methodHistory/methodHistoryDiff';
import { renameTemporaryCommand } from './refactoring/renameTemporaryCommand';
import { convertTempToInstVarCommand } from './refactoring/instVarStructureCommand';
import { extractMethodCommand } from './refactoring/extractMethodCommand';
import { inlineMethodCommand } from './refactoring/inlineMethodCommand';
import { extractTemporaryCommand } from './refactoring/extractTemporaryCommand';
import { inlineTemporaryCommand } from './refactoring/inlineTemporaryCommand';
import {
  REFACTOR_CODE_ACTION_SELECTOR,
  RefactorCodeActionProvider,
} from './refactoring/renameRefactorCodeActions';
import { GemStoneWorkspaceSymbolProvider } from './gemstoneSymbolProvider';
import { GemStoneReferenceProvider } from './gemstoneReferenceProvider';
import { GemStoneCompletionProvider } from './gemstoneCompletionProvider';
import { BreakpointManager } from './debugger/breakpointManager';
import { setBreakpointRuleSource } from './debugger/conditionalBreakpoints';
import { StepPointModel } from './debugger/stepPointModel';
import { StepPointHintsProvider } from './debugger/stepPointHints';
import { StepPointHoverProvider } from './debugger/stepPointHover';
import {
  BreakpointTreeProvider,
  BreakpointNode,
  editBreakpointCondition,
  editBreakpointTrigger,
  revealBreakpoint,
} from './debugger/breakpointTreeProvider';
import { SunitTestController } from './sunitTestController';
import { GrailNotebookController, grailSessionKernel } from './grailNotebookController';
import { SmalltalkNotebookController, smalltalkSessionKernel } from './smalltalkNotebookController';
import { SessionKernels } from './sessionKernels';
import { ExportManager } from './exportManager';
import { FileInManager } from './fileInManager';
import { showTranscript, getTranscriptChannel } from './transcriptChannel';
import { getLogpointChannel, showLogpointChannel } from './debugger/logpointChannel';
import { getGciLog, logError, logWarning } from './gciLog';
import { commitFailureMessage } from './commitFailure';
import { INSPECT_CONFLICT, SHOW_CONFLICTS } from './conflictInspect';
import { CODE_LENS_SELECTORS, GemStoneCodeLensProvider } from './gemstoneCodeLensProvider';
import { announceMethodsChanged } from './methodsChanged';
import { createSelectorLookupProviders } from './selectorLookupProviders';
import * as queries from './browserQueries';
import { dropCachedClassOrganizer } from './classOrganizerCache';
import { dedupeMethodResults } from './queries/methodSearch';
import { SysadminStorage } from './sysadminStorage';
import { appendSysadmin, getSysadminChannel } from './sysadminChannel';
import {
  InstallCancelledError,
  showInstallOutcome,
  VersionManager,
} from './manager/versionManager';
import { VersionTarget, ProcessTarget, GemStoneDatabase } from './sysadminTypes';
import { DatabasesPanel, chooseRootFolder } from './manager/databasesPanel';
import { DatabaseManager } from './manager/databaseManager';
import {
  isRegisteredDatabase,
  registeredPaths,
  registeredRefusal,
} from './manager/registeredDatabase';
import { DatabaseTreeProvider, DatabaseNode } from './manager/databaseTreeProvider';
import {
  bringUpDatabase,
  takeDownDatabase,
  clearSessionsForStop,
  goAheadWithStop,
  ServerTarget,
} from './manager/databaseLifecycle';
import {
  DatabaseAction,
  databaseAction,
  databaseStatus,
  inspectDatabaseProcesses,
} from './databaseServerStatus';
import { runLogicalBackup } from './backupManager';
import { runOnlineExtentBackup, resolveExtentBackupSession } from './manager/extentBackupManager';
import {
  runLogicalRestore,
  resolveRestoreSession,
  RestoreSession,
  BackupFileTarget,
} from './restoreManager';
import { hasFileControlPrivilege, serverBackupFilePaths } from './queries/backup';
import { backupFolderInServer } from './queries/extentBackup';
import { ProcessManager } from './manager/processManager';
import { openMcpInspector } from './openMcpInspector';
import {
  assistantSocketPath,
  McpSocketServer,
  proxyScriptPath,
  writeClaudeDesktopMcpConfig,
} from './mcpSocketServer';
import {
  AssistantPanel,
  AssistantPanelDeps,
  AskAbout,
  locateClaudeWith,
  showsResultsInJasper,
} from './assistant/assistantPanel';
import { type LoginShellAnswer, askLoginShell } from './assistant/findClaude';
import {
  CARRY_QUICK_ANSWER_COMMAND,
  type CarriedAnswer,
  QuickAsk,
  setQuickAsk,
} from './assistant/quickAsk';
import { registerEditorAsk } from './assistant/editorAsk';
import {
  ASK_ABOUT_COMMAND,
  EDIT_PROMPT_COMMAND,
  showAssistantResultsTab,
} from './omniSearch/assistantResultsView';
import { CLASSES_FROM_CODE_LIMIT } from './assistant/queries/classesFromCode';
import { readOmniConfig } from './omniSearch/omniConfig';
import type { McpUiHooks } from './mcpTools';
import {
  createSessionTransactions,
  refreshAroundExport,
  resyncExportFolder,
} from './sessionTransactions';
import {
  type SessionActionResult,
  abortConfirmMessage,
  createSessionCommitAbort,
  sessionDescription,
  unsavedTabsOn,
} from './sessionCommitAbort';
import { writeClaudeCodeUserMcpConfig } from './claudeCodeUserMcpConfig';
import { buildRefreshPromptDeps, promptClaudeCodeRefresh } from './claudeCodeRefreshPrompt';
import {
  buildUnreadablePromptDeps,
  promptAboutUnreadableDesktopConfig,
  reportClaudeDesktopRegistration,
} from './claudeDesktopUnreadablePrompt';
import { McpOwnership, McpServerTreeDeps, resolveOwnership } from './mcpServerTreeProvider';
import { mcpReport } from './mcpWindowStatus';
import { defaultReleaseRequestPath } from './mcpReleaseRequest';
import { McpOwnershipController } from './mcpOwnership';
import { McpPanel } from './mcpPanel';
import { DEFAULT_MCP_HTTP_PORT, McpHttpServer } from './mcpHttpServer';
import { readMcpSetting } from './mcpSettings';
import { ensureSelfSignedCert, trustCertCommand } from './tlsCert';
import { ProcessWatcher } from './manager/processWatcher';
import { OsConfigTreeProvider } from './sharedMemoryTreeProvider';
import { ensureStonePreconditions } from './stonePreconditions';
import {
  databaseOnThisMachine,
  isLocalHost,
  noDatabaseOnThisMachineReason,
  sessionsOnDatabase,
} from './databaseForLogin';
import { describeHolder, isExtentLocked, sessionHolders, ExtentHolder } from './extentHolders';
import { runQuickSetup } from './quickSetup';
import { fileInCommand, fileInUris } from './fileTransfer/fileIn';
import {
  isWindows,
  getWslInfoAsync,
  invalidateWslCache,
  ensureWslNetworkInfo,
  wslExec,
  wslExecSync,
} from './wslBridge';
import { isWslInstalledAsync } from './wslInstall';
import { recheckWsl } from './wslRecheck';
import {
  wslExistsSync,
  wslMkdirSync,
  wslImportFileSync,
  wslReaddirSync,
  wslUnlinkSync,
  wslChmodSync,
} from './wslFs';
import type { OutputChannel } from 'vscode';
import { initializeExtensionFolder } from './extensionPath';
import { initializeBundledGci } from './bundledGci';
import {
  discardEdits,
  type PutBack,
  saveEdits,
  type UnsavedEdit,
  unsavedEditsOn,
  unsavedEditsSummary,
  watchForStrandedEdits,
} from './unsavedSessionEdits';

let client: LanguageClient;
let sessionManager: SessionManager;
let exportManager: ExportManager;
let fileInManager: FileInManager;
let jasperChannel: OutputChannel;

function logLine(level: 'ERROR', scope: string, message: string, data: unknown) {
  jasperChannel?.appendLine(
    `${new Date().toISOString()} [${level}] [${scope}] ${message} | ${data && JSON.stringify(data)}`,
  );
}

async function logJasperError(message: string, scope: string, error: unknown) {
  logLine('ERROR', scope, message, {
    error: error instanceof Error ? error.message : String(error),
  });

  await vscode.window.showErrorMessage(message, 'Show Details').then((choice) => {
    if (choice === 'Show Details') {
      jasperChannel.show(true);
    }
  });
}

/**
 * Pre-logout guard for a session that may hold uncommitted work or `unsaved`
 * editors. Given the tri-state result of `sessionNeedsCommit` (true = pending,
 * false = clean, undefined = couldn't tell), returns:
 *  - `'proceed'` — nothing pending and nothing unsaved, or the user chose to log
 *    out (having optionally saved and committed first);
 *  - `'cancel'`  — the user backed out, or a requested save or commit failed.
 *
 * `commit` is injected so the flow is unit-testable without a live session, and
 * `undefined` is treated like `true`: a failed probe is not evidence of a clean
 * transaction, so we prompt rather than silently discard.
 *
 * `sessionLabel` is the login behind the number, for the same reason every other
 * Commit and Abort message carries it: a slot number says nothing about which
 * stone the commit that just failed was headed for.
 *
 * `inTransaction` decides which BUTTONS the prompt carries, not whether it is
 * shown: a session outside a transaction can still hold uncommitted work (see
 * `canCommit`), so the warning still fires, and what is dropped is "Commit &
 * Logout" (or "Save, Commit & Log Out"), which there could only fail. `undefined` keeps the button, on
 * `canCommit`'s terms. `runIgnoresStop` drops it too: a run that ignored every
 * stop holds the session, so neither the check nor a commit can reach it.
 */
export async function confirmLogoutWithUncommittedChanges(
  sessionId: number,
  sessionLabel: string,
  needsCommit: boolean | undefined,
  commit: (id: number) => { success: boolean; err: { number: number; message: string } },
  inTransaction?: boolean,
  runIgnoresStop = false,
  unsaved?: UnsavedEditsPrompt,
): Promise<'proceed' | 'cancel'> {
  const edits = unsaved && unsaved.labels.length > 0 ? unsavedEditsSummary(unsaved.labels) : null;
  if (needsCommit === false && !edits) return 'proceed';

  const commitIsPossible = !runIgnoresStop && canCommit(inTransaction);
  const title = !edits
    ? needsCommit === true
      ? `Session ${sessionId} has uncommitted changes.`
      : `Session ${sessionId} may have uncommitted changes.`
    : needsCommit === false
      ? `Session ${sessionId} has ${edits}.`
      : needsCommit === true
        ? `Session ${sessionId} has uncommitted changes and ${edits}.`
        : `Session ${sessionId} has ${edits} and may have uncommitted changes.`;
  // One unsaved edit and nothing else at stake is "it"; anything more is "them".
  const oneEdit = unsaved?.labels.length === 1;
  const stake =
    needsCommit === undefined
      ? edits
        ? `Logging out discards the unsaved ${oneEdit ? 'edit' : 'edits'}, and may discard uncommitted work: its commit state could not be checked.`
        : 'Its commit state could not be checked; logging out may discard uncommitted work.'
      : `Logging out discards ${oneEdit && needsCommit === false ? 'it' : 'them'}.`;
  // Outside a transaction the work cannot be saved at all, so say that rather
  // than "commit first" over a button the dialog is not offering.
  const detail = runIgnoresStop
    ? edits
      ? `Its run ignored every stop and still holds the session, so its ${oneEdit ? 'edit' : 'edits'} cannot be saved or committed. ${oneEdit ? 'Its text stays in its tab' : 'Their text stays in their tabs'} after logging out, to copy if you want to keep it; any uncommitted work is discarded.`
      : 'Its run ignored every stop and still holds the session, so its changes cannot be checked or committed. Logging out discards any uncommitted work.'
    : commitIsPossible
      ? `${stake} ${edits ? 'Save and commit' : 'Commit'} first to keep your work.`
      : `${stake} This session is not in a transaction, so the changes cannot be committed — begin a transaction before making them, or let them go.`;
  // Saving alone would only compile into the session, and the logout discards
  // whatever is uncommitted: the one button that keeps the edits also commits.
  const keepLabel = edits ? SAVE_COMMIT_AND_LOG_OUT : 'Commit & Logout';
  const choice = await vscode.window.showWarningMessage(
    title,
    { modal: true, detail },
    ...(commitIsPossible ? [keepLabel] : []),
    'Logout Anyway',
  );

  if (choice === keepLabel && commitIsPossible) {
    if (edits) {
      const failedAt = await unsaved!.save();
      if (failedAt !== undefined) {
        const failed = unsaved!.labels[failedAt];
        // Saved in order, so those before it compiled: their tabs look saved, but
        // only a commit keeps them.
        const saved = unsaved!.labels.slice(0, failedAt);
        const savedNote =
          saved.length === 0
            ? ''
            : ` ${saved.join(' and ')} did save, but ${saved.length === 1 ? 'is' : 'are'} not committed.`;
        vscode.window.showErrorMessage(
          `Session ${sessionId} — ${sessionLabel}: ${failed} could not be saved, so nothing was committed.${savedNote} Not logging out.`,
        );
        return 'cancel';
      }
    }
    try {
      const { success, err } = commit(sessionId);
      if (!success) {
        // Same refused/failed split the session Commit draws, minus the conflict
        // set: this flow is handed a `commit` callback rather than a session, so
        // there is nothing here to read `System transactionConflicts` with.
        const { verb, reason } = commitFailureMessage(err, undefined);
        vscode.window.showErrorMessage(
          `Session ${sessionId} — ${sessionLabel}: Commit ${verb} — ${reason} Not logging out.`,
        );
        return 'cancel';
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      vscode.window.showErrorMessage(
        `Session ${sessionId} — ${sessionLabel}: Commit failed — ${msg}. Not logging out.`,
      );
      return 'cancel';
    }
    return 'proceed';
  }

  return choice === 'Logout Anyway' ? 'proceed' : 'cancel';
}

export const STOP_AND_LOG_OUT = 'Stop and Log Out';
export const SAVE_COMMIT_AND_LOG_OUT = 'Save, Commit & Log Out';

/** A session's unsaved editors, as the logout question needs them: their names, and how to save them. */
export interface UnsavedEditsPrompt {
  labels: string[];
  /**
   * Saves every edit in order; answers where in `labels` the first that would not
   * save is, since two edits can share a label.
   */
  save(): Promise<number | undefined>;
}

/**
 * Ask what logging `session` out needs asked, stopping its run only once the
 * user has said to: Cancel at either question leaves the session as it was,
 * except that a run already stopped stays stopped. The run is stopped before the
 * uncommitted-changes question, which it would otherwise block.
 */
export async function decideLogout(
  session: ActiveSession,
  manager: Pick<SessionManager, 'hasRun' | 'stopRun'> & {
    commit: Parameters<typeof confirmLogoutWithUncommittedChanges>[3];
  },
  needsCommit: (session: ActiveSession) => boolean | undefined,
  unsavedOf: (session: ActiveSession) => UnsavedEditsPrompt | undefined = () => undefined,
): Promise<{ logOut: boolean; runIgnoresStop: boolean }> {
  const label = loginLabel(session.login);
  if (manager.hasRun(session.id)) {
    const choice = await vscode.window.showWarningMessage(
      `A run is still going on session ${session.id} — ${label}. Stop it and log out?`,
      { modal: true },
      STOP_AND_LOG_OUT,
    );
    if (choice !== STOP_AND_LOG_OUT) return { logOut: false, runIgnoresStop: false };
  }
  const runIgnoresStop = await manager.stopRun(session.id);
  const decision = await confirmLogoutWithUncommittedChanges(
    session.id,
    label,
    runIgnoresStop ? undefined : needsCommit(session),
    (id) => manager.commit(id),
    session.inTransaction,
    runIgnoresStop,
    unsavedOf(session),
  );
  return { logOut: decision === 'proceed', runIgnoresStop };
}

/** How the Logout command finds, saves and discards a session's unsaved editors. */
export interface SessionEdits {
  of(sessionId: number): UnsavedEdit[];
  /** Answers where in `edits` the first that would not save is. */
  save(edits: readonly UnsavedEdit[]): Promise<number | undefined>;
  discard(edits: readonly UnsavedEdit[]): Promise<PutBack>;
}

const sessionEdits: SessionEdits = {
  of: (id) => unsavedEditsOn(id),
  save: saveEdits,
  discard: discardEdits,
};

/**
 * The Logout command, once it has a session: ask what {@link decideLogout} asks,
 * then log out. Answers whether this call logged the session out.
 */
export async function logOutAsking(
  session: ActiveSession,
  manager: Parameters<typeof decideLogout>[1] & Pick<SessionManager, 'logout'>,
  needsCommit: (session: ActiveSession) => boolean | undefined,
  edits: SessionEdits = sessionEdits,
): Promise<boolean> {
  const { logOut, runIgnoresStop } = await decideLogout(session, manager, needsCommit, (s) => {
    const unsaved = edits.of(s.id);
    return { labels: unsaved.map((e) => e.label), save: () => edits.save(unsaved) };
  });
  if (!logOut) return false;
  // What is still unsaved, the user chose to log out without. Reverted while the
  // session can still serve the stored source, so the tabs then close without a
  // "save?" whose Save could only fail; not when a run holds the session, and the
  // question then said the text stays in its tab.
  const left = runIgnoresStop ? [] : edits.of(session.id);
  const putBack = left.length > 0 ? await edits.discard(left) : undefined;
  // The session's views close only once it is gone: GemStone can refuse the
  // logout, and the session then stays open with its views intact.
  try {
    // A second click, or a stale tree item, finds the work already done.
    return await manager.logout(session.id, runIgnoresStop);
  } catch (e) {
    // Still logged in, so the edits can still be saved.
    await putBack?.();
    vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    return false;
  }
}

export { SHOW_CONFLICTS };

/**
 * The detail line of the confirmation shown before a transaction-mode switch.
 *
 * Switching modes aborts — GemStone does that as part of switching, and there is
 * no way to ask it not to — so the dialog always says that, and then says what
 * {@link abortConfirmMessage} would say about the same abort, on the same terms.
 * Unlike the abort, the switch always asks, so it says so when nothing is lost.
 *
 * Exported, like {@link abortConfirmMessage}, so the wording is testable without
 * a live session behind a modal.
 */
export function transactionModeSwitchDetail(
  needsCommit: boolean | undefined,
  tabs: readonly string[],
): string {
  const stake =
    abortConfirmMessage(needsCommit, tabs) ??
    'This session has no uncommitted changes, so nothing is lost.';
  return `Changing the transaction mode aborts the current transaction.\n\n${stake}`;
}

/**
 * What the user is shown once a Commit, Abort or Begin has actually run: an
 * information toast on success, an error toast on failure, both headed by the
 * session — `Session 3 — DataCurator on gs64stone (localhost): Commit
 * succeeded.` A commit that says nothing is indistinguishable from a commit
 * that never happened, which is the whole reason the toast is not optional.
 *
 * Shared by the commit, the abort and the begin, and by both of their failure
 * routes (the GCI call answering `success: false`, and the call throwing — a
 * session that has gone answers "Session not found" from the throw path), so the
 * messages cannot drift into different shapes. Exported so the contract is testable
 * without standing up an activation, like `abortConfirmMessage` and
 * `sessionActionConfirmation` above.
 */
export function announceSessionAction(
  action: 'Commit' | 'Abort' | 'Begin Transaction',
  sessionDescription: string,
  result: SessionActionResult,
): void {
  if (result.success) {
    vscode.window.showInformationMessage(`${sessionDescription}: ${action} succeeded.`);
    return;
  }
  const message = `${sessionDescription}: ${action} ${result.verb ?? 'failed'} — ${result.reason}`;
  const { details, inspect } = result;
  const heading = `${sessionDescription}: ${action} ${result.verb ?? 'failed'}.`;
  const showReport = details ? () => showConflictReport(heading, details) : undefined;
  if (!details && !inspect) {
    vscode.window.showErrorMessage(message);
    return;
  }
  const buttons = [...(details ? [SHOW_CONFLICTS] : []), ...(inspect ? [INSPECT_CONFLICT] : [])];
  // `Promise.resolve` rather than `.then` on the return value: a toast that has
  // no one to answer it resolves to undefined, and so does a stub in a test that
  // never set one.
  void Promise.resolve(vscode.window.showErrorMessage(message, ...buttons)).then((choice) => {
    if (choice === INSPECT_CONFLICT) {
      void inspect?.(showReport);
      return;
    }
    if (choice === SHOW_CONFLICTS) showReport?.();
  });
}

/** What Show Conflicts does: the report, under its heading, in the GemStone GCI channel. */
function showConflictReport(heading: string, details: string): void {
  // Show BEFORE appending. The channel holds routine GCI traffic, so opening it
  // first and writing second is what puts the report on screen: VS Code scrolls
  // the Output view on new content, and there is no command to scroll it after
  // the fact — only a toggle that would risk turning the user's auto-scroll off.
  getGciLog().show(true);
  logWarning(`${heading}\n${details}`);
}

/**
 * The Refresh Browser command: drops everything read from the stone and held client-side.
 * The Explorer's Refresh and the compile hooks keep these caches fresh, so this is the
 * blunt instrument, not the only one.
 */
export async function dropStoneCaches(deps: {
  symbolProvider: { invalidateCache(): void };
  completionProvider: { invalidateCache(): void };
  exportManager: { refreshSession(session: ActiveSession): Promise<void> };
  sessionManager: { getSelectedSession(): ActiveSession | undefined };
}): Promise<void> {
  deps.symbolProvider.invalidateCache();
  deps.completionProvider.invalidateCache();
  announceMethodsChanged();
  const session = deps.sessionManager.getSelectedSession();
  if (session) await deps.exportManager.refreshSession(session);
}

/** Whether `uri` is open in an editor tab, the proposed side of a diff included. A save made
 *  without one (the Jasper Assistant's Apply) opens nothing afterwards: it would take the user
 *  away from what they were doing, and its reads would hold the session the next save needs. */
function isOpenInTab(uri: vscode.Uri): boolean {
  const target = uri.toString();
  return vscode.window.tabGroups.all.some((group) =>
    group.tabs.some(
      (tab) =>
        (tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === target) ||
        (tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === target),
    ),
  );
}

export async function handleMethodCompiled(event: MethodCompiledEvent) {
  if (event.uri.toString() === event.previousUri.toString()) {
    return;
  }
  if (!isOpenInTab(event.previousUri)) return;

  await openTextEditorOn(event.uri);

  if (event.previousUriIsTemplate) {
    await closeTextEditorOn(event.previousUri);
  }
}

export async function handleClassDefinitionCompiled(event: ClassDefinitionCompiledEvent) {
  if (!isOpenInTab(event.previousUri)) return;
  if (event.uri.toString() !== event.previousUri.toString()) {
    await openTextEditorOn(event.uri);
  }
  if (event.previousUriIsTemplate) {
    await closeTextEditorOn(event.previousUri);
  }
}

/** The key for how the Assistant's proposed changes are listed; proposals in parts keep their own. */
const proposalOrderKey = (inParts: boolean) =>
  inParts ? 'jasper.assistant.proposalOrderInParts' : 'jasper.assistant.proposalOrder';

// Getting Started onboarding. The walkthrough auto-opens once per machine the
// first time the extension activates; this globalState key records that it has
// been shown. Clear it via the `gemstone.resetGettingStarted` command to make it
// auto-open again on the next startup.
const GETTING_STARTED_SEEN_KEY = 'gemstone.hasSeenGettingStarted';

// Open the Getting Started walkthrough on the first activation after install.
// Keyed off activation (the extension declares onStartupFinished) rather than a
// specific view's visibility, so no sidebar-layout change — e.g. marking a view
// `"visibility": "collapsed"` — can silently disable onboarding. Gated by
// GETTING_STARTED_SEEN_KEY so it fires once per machine; the flag is set before
// opening so a re-entrant call can't double-open. Idempotent — safe to call on
// every activation.
export function maybeOpenGettingStarted(context: vscode.ExtensionContext): void {
  // The acceptance harness reveals the GemStone view every run from a throwaway
  // profile, so without this the first-run walkthrough pops over every test.
  if (process.env.GEMSTONE_SUPPRESS_WALKTHROUGH) return;
  if (context.globalState.get<boolean>(GETTING_STARTED_SEEN_KEY)) return;
  void context.globalState.update(GETTING_STARTED_SEEN_KEY, true);
  void vscode.commands.executeCommand(
    'workbench.action.openWalkthrough',
    GETTING_STARTED_WALKTHROUGH_ID,
    false,
  );
}

// How long a connect target stays reserved after a login attempt settles, so
// clicks queued behind a slow (blocking) login are dropped when they replay.
// Long enough to outlast the replay, short enough to be imperceptible on retry.
const LOGIN_GUARD_COOLDOWN_MS = 1000;

// Wrap a connect command handler so re-clicks for the same login target, while a
// connection attempt for it is in flight (or cooling down), are dropped instead
// of starting another login. See InFlightGuard. Exported for testing.
export function withLoginGuard(
  guard: InFlightGuard,
  handler: (item: GemStoneLoginItem) => Promise<void>,
): (item: GemStoneLoginItem) => Promise<void> {
  return async (item) => {
    await guard.run(loginTargetKey(item.login), () => handler(item));
  };
}

// Where a tracked Rowan repository is checked out: a folder named `name` in the
// open workspace, so the source is visible and editable in the Explorer.
// Returns undefined (and warns) when no folder is open.
//
// TODO: make the location configurable (workspace vs the extension's global
// storage vs tracking a folder in place). FOR NOW everything lands in the open
// workspace — git clones and copied-in local folders alike.
function rowanWorkspaceDest(name: string): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage(
      'Open a folder or workspace first — Rowan repositories live inside it.',
    );
    return undefined;
  }
  return path.join(folder.uri.fsPath, name);
}

// Live feedback for the "Rowan repository URL" input box: warn on input that
// isn't a git URL, and otherwise preview the normalized URL that will be cloned
// (so pasting a browser URL like `…/owner/repo/tree/main` visibly resolves to
// `…/owner/repo.git`).
function validateRowanGitUrl(value: string): vscode.InputBoxValidationMessage | undefined {
  const v = value.trim();
  if (!v) return undefined;
  if (!/^(https?:\/\/|git@|ssh:\/\/|git:\/\/|file:\/\/|\/|~|\.)/.test(v)) {
    return {
      message: 'Expected a git URL, e.g. https://github.com/owner/repo',
      severity: vscode.InputBoxValidationSeverity.Warning,
    };
  }
  const normalized = normalizeGitUrl(v);
  return normalized === v
    ? undefined
    : { message: `Will clone: ${normalized}`, severity: vscode.InputBoxValidationSeverity.Info };
}

// True when `p` is already inside one of the open workspace folders.
function isInsideWorkspace(p: string): boolean {
  return (vscode.workspace.workspaceFolders ?? []).some(
    (f) => p === f.uri.fsPath || p.startsWith(f.uri.fsPath + path.sep),
  );
}

// Load a Rowan project from an on-disk directory: find its load spec (picking
// among several) and load it on the working session. Shared by the
// local-directory and git-clone load commands.
//
// It loads as the user who asked, because Rowan's registry is per-user:
// `System myUserProfile symbolList objectNamed: #'Rowan'` answers a different
// Rowan for SystemUser than for DataCurator. Loading over a privileged session
// therefore registers the project where the user's own session will never look
// for it — the project loads, commits, reports success, and is invisible in the
// view. No privilege is needed: the working user loads and commits this itself.
async function loadRowanFromDirectory(
  session: ActiveSession,
  dir: string,
  onLoaded: () => void,
): Promise<void> {
  const specs = findRowanLoadSpecs(dir);
  if (specs.length === 0) {
    vscode.window.showErrorMessage(`No Rowan load specification (.ston) found under ${dir}.`);
    return;
  }
  let spec = specs[0];
  if (specs.length > 1) {
    const picked = await vscode.window.showQuickPick(
      specs.map((s) => ({ label: s.name, description: path.relative(dir, s.path), spec: s })),
      { placeHolder: 'Which project spec to load?' },
    );
    if (!picked) return;
    spec = picked.spec;
  }

  // If the project declares it needs more gem temp-object cache than this stone
  // has, the load will overflow ("VM temporary object memory is full"). Warn
  // with the fix before spending minutes on a doomed load — but let the user
  // proceed, since the requirement is a conservative author estimate.
  if (spec.minTempObjCacheKB !== undefined) {
    let gemKB: number | undefined;
    try {
      gemKB = queries.getGemCacheKB(session);
    } catch {
      gemKB = undefined;
    }
    if (gemKB !== undefined && gemKB < spec.minTempObjCacheKB) {
      const needMB = Math.round(spec.minTempObjCacheKB / 1000);
      const haveMB = Math.round(gemKB / 1000);
      const choice = await vscode.window.showWarningMessage(
        `"${spec.name}" needs about ${needMB} MB of gem temp-object cache, but this stone's gems have ${haveMB} MB — the load will likely run out of memory.`,
        {
          modal: true,
          detail:
            `To fix: set GEM_TEMPOBJ_CACHE_SIZE = ${spec.minTempObjCacheKB}; in the stone's ` +
            `gem.conf and restart it (a Jasper-created stone does this automatically on its next start).`,
        },
        'Load Anyway',
      );
      if (choice !== 'Load Anyway') return;
    }
  }

  // Runs over the non-blocking execute: big projects load for minutes, and the
  // nb runner keeps the extension responsive and shows a cancellable progress
  // notification. The load commits only at its end, so a cancelled load commits
  // nothing, though what it loaded so far stays uncommitted in the session.
  let result;
  try {
    result = await queries.loadRowanProjectNb(session, spec.path, dir, `Loading ${spec.name}…`);
  } catch (e: unknown) {
    if (e instanceof NbCancelledError) {
      vscode.window.showInformationMessage(`Load of "${spec.name}" cancelled.`);
    } else {
      vscode.window.showErrorMessage(
        `Load of "${spec.name}" failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return;
  }

  if (!result.success) {
    vscode.window.showErrorMessage(`Load of "${spec.name}" failed: ${result.detail}`);
    return;
  }
  // Loaded and committed on this very session, so it is already visible — no
  // session to reconcile, and nothing for the user to be asked about.
  onLoaded();
  vscode.window.showInformationMessage(`Rowan project "${result.detail}" loaded.`);
}

// List a git remote's branches and tags (via `git ls-remote`), newest-looking
// first isn't attempted — Rowan just needs the ref name. Returns [] when the
// remote can't be reached (private without auth, offline, bad URL).
function listRemoteRefs(url: string): Promise<{ branches: string[]; tags: string[] }> {
  return new Promise((resolve) => {
    execFile('git', ['ls-remote', '--heads', '--tags', url], { timeout: 20_000 }, (err, stdout) => {
      if (err) {
        resolve({ branches: [], tags: [] });
        return;
      }
      const branches: string[] = [];
      const tags: string[] = [];
      for (const line of stdout.split('\n')) {
        // `<sha>\trefs/heads/<branch>` or `refs/tags/<tag>` (skip `^{}` peels).
        const m = /^[0-9a-f]+\s+refs\/(heads|tags)\/(.+?)(\^\{\})?$/.exec(line.trim());
        if (!m || m[3]) continue;
        (m[1] === 'heads' ? branches : tags).push(m[2]);
      }
      resolve({ branches, tags });
    });
  });
}

// Ask the user which revision of a git dependency to pin. Lists the remote's
// branches and tags to pick from; falls back to free text when it can't reach
// the remote. Returns undefined if the user cancels.
async function pickGitRevision(url: string): Promise<string | undefined> {
  const name = dependencyNameFromGitUrl(url);
  const { branches, tags } = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Fetching refs for ${name}…` },
    () => listRemoteRefs(url),
  );
  if (branches.length === 0 && tags.length === 0) {
    return (
      await vscode.window.showInputBox({
        title: `Revision for ${name}`,
        prompt: `Couldn't list refs for ${url}. Enter a branch, tag, or commit`,
        ignoreFocusOut: true,
      })
    )?.trim();
  }
  // A branch moves, so pinning to one isn't really pinning. `git ls-remote`
  // only lists refs, never commits, so offer a way to name one: a project is
  // reproducible only when it records the exact commit it was built against.
  const ENTER_REVISION = 'Enter a commit or other revision…';
  const items: vscode.QuickPickItem[] = [
    { label: ENTER_REVISION, description: 'exact commit', alwaysShow: true },
  ];
  if (branches.length) items.push({ label: 'Branches', kind: vscode.QuickPickItemKind.Separator });
  for (const b of branches) items.push({ label: b, description: 'branch' });
  if (tags.length) items.push({ label: 'Tags', kind: vscode.QuickPickItemKind.Separator });
  for (const t of tags) items.push({ label: t, description: 'tag' });
  const picked = await vscode.window.showQuickPick(items, {
    title: `Revision for ${name}`,
    placeHolder: 'Pick a branch or tag, or name an exact commit',
  });
  if (!picked) return undefined;
  if (picked.label !== ENTER_REVISION) return picked.label;

  return (
    await vscode.window.showInputBox({
      title: `Revision for ${name}`,
      prompt: 'Enter a commit, branch, or tag',
      placeHolder: '88835be',
      ignoreFocusOut: true,
    })
  )?.trim();
}

export function activate(context: vscode.ExtensionContext) {
  // Set when GemStone Search registers (below); the class-compile and commit/abort handlers call its
  // hooks so an open search re-primes/folds in changes instead of going stale.
  let omniSearch: OmniSearchRegistration | undefined;
  // Set when the SUnit controller is built (below, after the Explorer). The Explorer
  // asks it which classes are test classes and how each last ran, so its rows can
  // offer to run them and show the outcome.
  let sunitTests: SunitTestController | undefined;
  // Relays the controller's result changes to the Explorer, which is registered first.
  const sunitResultsChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(sunitResultsChanged);
  // Regex search's match marks in the editor: a style and listeners created on first use.
  context.subscriptions.push({ dispose: disposeMatchHighlights });
  // Create every output channel up front — not lazily on first use — so the
  // full set is discoverable in the Output view's channel dropdown from
  // activation. (The Class Sync channel is created just after ExportManager is
  // constructed; the LSP channel by client.start(); the Enhanced Inspector Perf
  // channel with the perf tracker.) See docs/output-channels.md.
  jasperChannel = vscode.window.createOutputChannel('Jasper');
  context.subscriptions.push(
    jasperChannel,
    getGciLog(),
    getTranscriptChannel(),
    getSysadminChannel(),
    getLogpointChannel(),
  );

  const finishTelemetry = startActivationTelemetry(context);
  registerCopyTelemetryIdCommand(context);
  registerSymbolGuideCommands(context);

  initializeBundledGci(context.extensionPath);

  // Reap any companion debugger source tab a prior session left open when its
  // window was closed with the Enhanced Debugger still up (it restores orphaned
  // and broken — no session to resolve gemstone://). See DebuggerPanel.
  DebuggerPanel.initSourceTabCleanup(context.workspaceState, context.extensionPath);

  // Inline-value overlay (#5): a source-pane CodeLens toggles it. The lens is
  // emitted only for source docs a live debugger is showing; the command it fires
  // carries that doc's URI so the right panel toggles.
  const inlineValuesLens = new InlineValuesCodeLensProvider();
  DebuggerPanel.setSourceCodeLensProvider(inlineValuesLens);
  context.subscriptions.push(
    vscode.commands.registerCommand('gemstone.toggleInlineValues', (uri?: unknown) =>
      DebuggerPanel.toggleInlineValuesForUri(typeof uri === 'string' ? uri : undefined),
    ),
    vscode.commands.registerCommand('gemstone.toggleInlineValuesPerLine', (uri?: unknown) =>
      DebuggerPanel.toggleInlineValuesPerLineForUri(typeof uri === 'string' ? uri : undefined),
    ),
    vscode.languages.registerCodeLensProvider(
      [{ scheme: 'gemstone' }, { scheme: 'gemstone-debug' }],
      inlineValuesLens,
    ),
    // The inline-value hover (#5): serves each variable's full printString for a
    // hovered line, plus a hint that editable ones are set by clicking the name.
    vscode.languages.registerHoverProvider([{ scheme: 'gemstone' }, { scheme: 'gemstone-debug' }], {
      provideHover(doc, pos) {
        const md = DebuggerPanel.provideInlineHover(doc.uri.toString(), pos.line);
        return md ? new vscode.Hover(md) : undefined;
      },
    }),
  );

  try {
    initializeExtensionFolder();
  } catch (error) {
    void logJasperError(
      `Jasper could not set up its local folder. Please check folder permissions and reload VS Code.`,
      'initialization',
      error,
    );
    throw error;
  }

  // Populated by the async cert-generation step below; read by the
  // `jasper.openMcpInspector` command so Node trusts our self-signed cert
  // (macOS keychain trust doesn't extend to Node's TLS stack).
  let certPathForTrust: string | undefined;

  // ── LSP Client ───────────────────────────────────────────
  const serverModule = context.asAbsolutePath(path.join('server', 'out', 'server.js'));

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ['--nolazy', '--inspect=6009'] },
    },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'gemstone-topaz' },
      { scheme: 'file', language: 'gemstone-tonel' },
      { scheme: 'gemstone', language: SMALLTALK_LANGUAGE },
      { scheme: 'gemstone', language: METHOD_LANGUAGE },
    ],
    // Class definitions are the one document in this selector the formatter declines,
    // and an LSP server cannot say so per URI. See formattingMiddleware.ts.
    middleware: {
      provideDocumentFormattingEdits,
      // Read at request time: the session manager is made after the client.
      provideCompletionItem: completionMiddleware(
        (document) =>
          sessionManager !== undefined &&
          sessionForDocument(sessionManager, document) !== undefined,
      ),
    },
    synchronize: {
      configurationSection: 'gemstoneSmalltalk',
    },
  };

  client = new LanguageClient(
    'gemstone-smalltalk',
    'GemStone Smalltalk Language Server',
    serverOptions,
    clientOptions,
  );

  // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
  client.start();

  // ── Login Management ─────────────────────────────────────
  const storage = new LoginStorage(context.secrets);
  const sysadminStorage = new SysadminStorage();
  // SessionManager is created early so the Logins panel can mark the connected
  // login row (and swap its inline Login action for Logout) in single-session mode.
  sessionManager = new SessionManager();
  // Every stone's session list, shown in the Databases & Versions panel.
  const stoneSessions = new StoneSessions({
    read: (through) => listStoneSessions(transientLoginOn(through)),
    signalableGems: (sessions) =>
      signalableGems(sessions, (command, timeout) => wslExecSync(command, undefined, { timeout })),
    isThisMachine,
    stuck: stoppedRunHolds,
    loginSerialOf,
    transientLogin: (through) => transientLoginOn(through),
    stop: stopStoneSession,
    kill: (target, login) => killStoneSession(target, login, (command) => wslExec(command)),
    logout: (id, why) => sessionManager.logout(id, true, why),
  });
  function transientLoginOn(through: ActiveSession) {
    return () => sessionManager.loginTransient(through.login, through);
  }
  setStillRunningHandler((session) => {
    // The session's row in the panel gains its flag.
    DatabasesPanel.refreshIfOpen();
    void showStillRunning(session, {
      isRegistered: (id) => sessionManager.getSession(id) !== undefined,
      cleaningUp: clearHolds,
      forceStop: (s) =>
        forceStop(s, { loginTransient: (from) => sessionManager.loginTransient(from.login, from) }),
      // Force Stop has just failed: the logout need not try it again.
      logout: (id, why) => sessionManager.logout(id, true, why),
      showInSessions: (s) => DatabasesPanel.showStoneSession(databasesPanelDeps(), s.id),
    });
  });
  setRunInProgressHandler((session) => {
    void showRunInProgress(session, {
      isRegistered: (id) => sessionManager.getSession(id) !== undefined,
      stop: cancelRunOn,
    });
  });
  setStoppedRunCollectedHandler((session) => {
    rearmAfterForceStop(session);
    // The session's row in the panel loses its flag.
    DatabasesPanel.refreshIfOpen();
  });

  // De-duplicates connect clicks: the blocking GciTsLogin freezes the extension
  // host while it runs, so extra clicks during a slow login queue up and replay
  // once it returns. The cooldown keeps the target reserved briefly past the
  // call's return so those late replays are dropped too. See InFlightGuard.
  const loginGuard = new InFlightGuard(LOGIN_GUARD_COOLDOWN_MS);

  // Sessions don't survive a window reload, so any gemstone:// method/class tab
  // VS Code restored from the previous window is unservable and shows a broken
  // "could not be opened" editor. Reap such stale tabs — both those already
  // present and (winning the async-restore race) those that appear afterward.
  // Must run after sessionManager exists (the reaper checks for a live session).
  context.subscriptions.push(installStaleGemstoneTabReaper(sessionManager));
  context.subscriptions.push(watchForStrandedEdits(sessionManager));

  // Answers "is this window serving MCP, and for which session" for the session
  // rows. Assigned by the MCP block later in activate(); until then — and for
  // the whole run when `jasper.mcp.enabled` is off — it returns undefined and
  // the rows show no MCP state at all.
  let mcpOwnership: () => McpOwnership | undefined = () => undefined;
  const treeProvider = new LoginTreeProvider(storage, sessionManager, () => mcpOwnership());
  context.subscriptions.push(treeProvider);
  // The acceptance harness seeds a plain-text login into most runs, and this
  // toast would sit over every one of them.
  if (!process.env.GEMSTONE_SUPPRESS_PASSWORD_OFFER) {
    void offerToMovePlainTextPasswords(storage, context.globalState);
  }

  // MCP is a property of this window, so its readout goes on the Databases
  // section header — of which there is exactly one — and the detail goes in the
  // MCP Server tab. The header is created further down, after the MCP block, so
  // the view is held here and the redraw is a no-op until it exists.
  const databases: { view?: vscode.TreeView<DatabaseNode> } = {};
  const refreshMcpSurfaces = () => {
    treeProvider.refresh();
    if (databases.view) {
      databases.view.description = mcpReport(mcpOwnership()).headline;
    }
    McpPanel.refreshIfOpen();
  };
  // Claim, Stop and the release request, as the MCP Server tab calls them.
  // Replaced by the MCP block when the surface is running; until then they
  // explain why nothing is going to happen rather than failing silently.
  const mcpUnavailable = async () => {
    vscode.window.showWarningMessage(
      'MCP is not running in this window. Set jasper.mcp.enabled to true, then reload the window.',
    );
  };
  let mcpClaim: () => Promise<void> = mcpUnavailable;
  let mcpStop: () => Promise<void> = mcpUnavailable;
  let mcpRequestRelease: () => Promise<void> = mcpUnavailable;

  // Extensions cannot focus another window, so this opens VS Code's own window
  // list; the MCP surfaces say which entry to pick (see ownerLookFor). Unlike
  // reopening the owner's folder, it reaches multi-root and folderless windows.
  const revealMcpOwner = async () => {
    await vscode.commands.executeCommand('workbench.action.switchWindow');
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('jasper.showMcpServer', () =>
      McpPanel.show({
        report: () => mcpReport(mcpOwnership()),
        claim: () => mcpClaim(),
        stop: () => mcpStop(),
        requestRelease: () => mcpRequestRelease(),
        revealOwner: revealMcpOwner,
      }),
    ),
  );

  const treeView = vscode.window.createTreeView('gemstoneLogins', {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  });
  context.subscriptions.push(
    treeView,
    vscode.window.registerFileDecorationProvider(new AutoCommitDecorationProvider()),
  );

  // Auto-open the Getting Started walkthrough on the first activation after
  // install (see maybeOpenGettingStarted). Fires once per machine; reset via the
  // gemstone.resetGettingStarted command.
  maybeOpenGettingStarted(context);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.logins')) {
        treeProvider.refresh();
      }
      if (e.affectsConfiguration('gemstone.maxEnvironment')) {
        // maxEnvironment changes are picked up on next browser refresh
      }
      if (e.affectsConfiguration('gemstone.sessionMode')) {
        applySessionModeContext();
      }
    }),
  );

  // Drive the `gemstone.multipleSessions` context key (used to show/hide the
  // Sessions panel) from the gemstone.sessionMode preference.
  const applySessionModeContext = () => {
    const mode = vscode.workspace.getConfiguration('gemstone').get<string>('sessionMode', 'single');
    vscode.commands.executeCommand('setContext', 'gemstone.multipleSessions', mode === 'multiple');
  };
  applySessionModeContext();

  // A login may not be edited or deleted while it has a live session, which also
  // guarantees every active session keeps a matching login row to nest under.
  const loginHasActiveSession = (login: GemStoneLogin): boolean =>
    sessionManager.getSessions().some((s) => sameLoginTarget(s.login, login));

  // ── Session Management ───────────────────────────────────
  // Active sessions are shown as children of their login in the Logins &
  // Sessions tree (treeProvider above); there is no separate Sessions view.
  exportManager = new ExportManager({
    defaultMirrorDir: path.join(context.globalStorageUri.fsPath, 'mirror'),
  });
  context.subscriptions.push(
    sessionManager.onDidRemoveSession((id) => exportManager.releaseSession(id)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.mirrorFolder')) {
        void exportManager.mirrorFolderChanged(sessionManager.getSessions());
      }
    }),
  );
  // Create the Class Sync channel now so it joins the others in the dropdown.
  const classSyncChannel = exportManager.ensureLogChannel();
  if (classSyncChannel) context.subscriptions.push(classSyncChannel);
  SystemBrowser.setExportManager(exportManager);
  fileInManager = new FileInManager(sessionManager, exportManager);
  fileInManager.register(context);

  // ── GemStone Explorer (cascading navigation panes) ───────────
  // The selector-at-position resolver lets the editor-triggered Rename Method
  // target a SENT selector under the cursor (LSP AST-based, so multi-part keyword
  // selectors resolve whole). Reads `client` lazily — it is created above but
  // starts asynchronously; until it answers, the rename falls back to the edited
  // method.
  const explorer = registerGemStoneExplorer(
    context,
    sessionManager,
    async (document, position) => {
      // Distinguish "no selector at this position" (LSP answers null → rename the
      // edited method) from "lookup unavailable" (throw → the command aborts rather
      // than guess): a not-yet-started client or a request failure THROWS; only a
      // live "no selector here" answers null.
      if (!client) throw new Error('language server not started');
      return await client.sendRequest<string | null>('gemstone/selectorAtPosition', {
        textDocument: { uri: document.uri.toString() },
        position,
      });
    },
    // A dictionary add/remove/rename changes the symbol list — refresh an open GemStone Search so the
    // new/renamed dictionary shows up without waiting for a commit. The class list the hover and
    // Go to Definition read goes too: a removed dictionary takes its classes with it.
    (sid) => {
      omniSearch?.notifySessionSynced(sid);
      completionProvider?.invalidateNames();
    },
    // A removed class has to leave GemStone Search's cached class corpus the same way, but one class at a
    // time — Remove Class takes the whole subtree with it. Move Class reports here too.
    (sid, className) => {
      omniSearch?.notifyClassRemoved(sid, className);
      completionProvider?.invalidateNames();
    },
    {
      isTestClass: (dictName, className) => sunitTests?.isTestClass(dictName, className) ?? false,
      isTestItemUri: (uri) => sunitTests?.isTestItemUri(uri) ?? false,
      resultFor: (dictName, className, selector) =>
        sunitTests?.resultFor(dictName, className, selector),
      // The controller is built after this one, so subscribe through a forwarder
      // rather than handing over an event that does not exist yet.
      onDidChangeResults: (listener) => sunitResultsChanged.event(listener),
      revealInTestExplorer: async (dictName, className, selector) =>
        (await sunitTests?.revealInTestExplorer(dictName, className, selector)) ?? false,
    },
    // A class the Explorer refiles into another class category has a new category line in
    // its definition source, so an editor open on that definition is stale — and saving it
    // would file the class back. The file system is built just below, so this forwards
    // rather than handing over an object that does not exist yet.
    (uri) => gemstoneFs.notifyChanged(uri),
    // Selecting a class is the strongest signal its methods are about to be read, so
    // warm that class's completions instead of making the first Ctrl+Space pay for
    // them inline. The session id goes through with it — the prime is debounced, so
    // a session switch inside that quarter-second would otherwise warm the class in
    // whatever session had become selected by the time it fired. Forwarded for the
    // same reason as its neighbours above: the completion provider is built below
    // this call.
    (sid, className) => completionProvider?.primeClass(sid, className),
    // Refresh GemStone Explorer used to leave completion serving whatever it fetched on
    // the session's first request: invalidateCache had exactly one caller, the
    // palette-only "Refresh Browser" command, named after a browser Jasper no longer
    // uses and reachable from no Explorer surface at all.
    () => completionProvider?.invalidateCache(),
    // A reshape can rename a class or add one (Rename Class, Insert or Extract Superclass).
    () => completionProvider?.invalidateNames(),
  );

  // ── GemStone FileSystem Provider ─────────────────────────
  const gemstoneFs = new GemStoneFileSystemProvider(sessionManager, exportManager);
  context.subscriptions.push(gemstoneFs, registerGemStoneFileSystem(gemstoneFs));

  // ── Method-history side-by-side diff provider ───────────
  // Serves the read-only virtual documents behind "Diff ⇄ current" in the method
  // history viewer.
  registerMethodHistoryDiff(context);

  // ── Workspace Symbol Provider (Cmd+T class search) ──────
  const symbolProvider = new GemStoneWorkspaceSymbolProvider(sessionManager);
  context.subscriptions.push(vscode.languages.registerWorkspaceSymbolProvider(symbolProvider));

  // Set language mode for gemstone:// documents
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme !== 'gemstone') return;
      // Three languages behind one scheme: a class comment is prose, so it gets
      // gemstone-class-comment and word-wraps (see configurationDefaults); the
      // source of a compiled method gets gemstone-method, the one language
      // `contributes.breakpoints` names; everything else is plain Smalltalk
      // source. See gemstoneDocumentLanguage for the rule and why it exists. A document opened
      // with its language already set (gemstone.openDocument, the Explorer) is left alone.
      void withGemstoneLanguage(doc);
    }),
  );

  // Lock editors for read-only .gs files (e.g. Globals for non-SystemUser)
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return;
      const { uri } = editor.document;
      if (uri.scheme !== 'file' || !uri.fsPath.endsWith('.gs')) return;
      try {
        const stat = fs.statSync(uri.fsPath);
        if ((stat.mode & 0o200) === 0) {
          vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
        }
      } catch {
        /* ignore */
      }
    }),
  );

  // ── GCI-backed providers (Definition + References + Hover + Completion) ─
  const selectorResolver = {
    getSelector: (uri: string, position: vscode.Position) =>
      client.sendRequest<string | null>('gemstone/selectorAtPosition', {
        textDocument: { uri },
        position,
      }),
  };
  const completionProvider = new GemStoneCompletionProvider(sessionManager);
  const selectorLookups = createSelectorLookupProviders(
    sessionManager,
    selectorResolver,
    completionProvider,
  );
  const completionLanguages = [...new Set(COMPLETION_SELECTORS.map((f) => f.language!))];
  syncWordSuggestionRecordAcrossMachines(context.globalState);
  void syncWordSuggestions(context.globalState, completionLanguages);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.autoCompletion.enabled')) {
        void syncWordSuggestions(context.globalState, completionLanguages);
      }
    }),
  );
  const codeLensProvider = new GemStoneCodeLensProvider(sessionManager);
  const workspaceSessionLens = new WorkspaceSessionLensProvider(sessionManager);
  context.subscriptions.push(
    vscode.languages.registerDefinitionProvider(GCI_PROVIDER_SELECTORS, selectorLookups.definition),
    vscode.languages.registerReferenceProvider(
      GCI_PROVIDER_SELECTORS,
      new GemStoneReferenceProvider(sessionManager, selectorResolver),
    ),
    vscode.languages.registerHoverProvider(GCI_PROVIDER_SELECTORS, selectorLookups.hover),
    ...selectorLookups.disposables,
    vscode.languages.registerCompletionItemProvider(COMPLETION_SELECTORS, completionProvider),
    completionProvider, // dispose() cancels a prime still waiting out its debounce
    vscode.languages.registerCodeLensProvider(CODE_LENS_SELECTORS, codeLensProvider),
    codeLensProvider, // dispose() cancels pending count lookups, stops listening for method changes
    vscode.languages.registerCodeLensProvider(WORKSPACE_SESSION_SELECTORS, workspaceSessionLens),
    workspaceSessionLens,
    // Hosts the RB family under the native "Refactor…" menu in a saved
    // (scheme:gemstone) method editor — and there alone; see
    // REFACTOR_CODE_ACTION_SELECTOR for why that is narrower than it was.
    vscode.languages.registerCodeActionsProvider(
      REFACTOR_CODE_ACTION_SELECTOR,
      new RefactorCodeActionProvider(
        () => sessionManager.getSelectedSession()?.rbSupportAvailable === true,
      ),
      { providedCodeActionKinds: RefactorCodeActionProvider.providedCodeActionKinds },
    ),
  );

  // ── Breakpoints + Debugger ───────────────────────────────
  const stepPointModel = new StepPointModel(sessionManager);
  const breakpointManager = new BreakpointManager(sessionManager, stepPointModel);
  breakpointManager.register(context);
  // Every run that meets a breakpoint consults these rules: Execute It's, and
  // the debugger's Resume.
  setBreakpointRuleSource(breakpointManager);

  const stepPointHints = new StepPointHintsProvider(stepPointModel);
  stepPointHints.register(context);

  context.subscriptions.push(
    registerSessionTeardown(sessionManager, breakpointManager, stepPointHints),
  );

  // A GemStone breakpoint lives in the gem, so it dies with the session. VS Code
  // persists its breakpoint list across restarts regardless, so anything it just
  // restored belongs to a gem that no longer exists — drop it rather than show a
  // marker that cannot stop execution.
  breakpointManager.pruneOrphans();

  const breakpointTree = new BreakpointTreeProvider(sessionManager, breakpointManager);
  breakpointTree.register(context);

  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      [{ scheme: 'gemstone' }],
      new StepPointHoverProvider(stepPointModel, breakpointManager),
    ),
    // Step point offsets come from the stone, so they only line up with a saved
    // buffer — redraw the numbers once an edit is saved or reverted.
    vscode.workspace.onDidSaveTextDocument(() => stepPointHints.refresh()),
  );

  // Re-apply breakpoints and refresh browser method list after method recompilation
  context.subscriptions.push(
    gemstoneFs.onDidChangeFile((events) => {
      for (const event of events) {
        if (event.type === vscode.FileChangeType.Changed) {
          breakpointManager.invalidateForUri(event.uri);
          stepPointHints.refresh();

          const uri = event.uri;
          if (uri.scheme === 'gemstone') {
            const parts = uri.path.split('/');
            // parts: ['', dictName, className, side, category, selector] for a method.
            // A class comment is recognised by isClassCommentUri instead — it has two
            // path shapes, and that predicate lives beside the builder that emits them.
            // A comment save is not a method compile. Forwarding it as one cost a
            // getClassEnvironments round trip that redrew the Methods pane — the one
            // pane a comment cannot change — while leaving the Classes pane, whose row
            // really did change, alone. The 📖 button is updated from the provider's
            // own onClassCommentSaved event instead, which carries the saved text's
            // verdict. Asked of the module that owns the URI format rather than by
            // path index, because a comment URI has two shapes.
            if (isClassCommentUri(uri)) continue;
            if (parts.length >= 3) {
              const sessionId = parseInt(uri.authority, 10);
              const className = parts[2];
              SystemBrowser.methodCompiled(sessionId, className);
              // Keep the GemStone Explorer's method list in sync too (new-class URIs
              // carry no real class name, so skip those — the class-definition
              // event below handles class creation).
              if (className !== 'new-class') {
                // The selector, when the URI names a method, lets the explorer refresh
                // only that method's history panel instead of every panel open for the
                // class. parseMethodUri, not parts[5]: the raw segment still carries the
                // slash escape, so a `/` method's panel would never match.
                explorer.onMethodCompiled(sessionId, className, parseMethodUri(uri)?.selector);
              }
            }
          }
        }
      }
    }),
  );

  context.subscriptions.push(
    gemstoneFs.onMethodCompiled(handleMethodCompiled),
    gemstoneFs.onClassDefinitionCompiled(handleClassDefinitionCompiled),
    // Refresh the GemStone Explorer's class list when a class is created/redefined
    // (the definition event carries the real class name; the new-class URI
    // doesn't).
    gemstoneFs.onClassDefinitionCompiled((e) => {
      // Pass the dictName so the explorer can jump to the dictionary the class was actually
      // created in (which may differ from the selected one for a new-class inDictionary:),
      // and its position, since two dictionaries can share a name.
      const t = classCompiledTarget(e.uri);
      if (t) {
        explorer.onClassCompiled(
          t.sessionId,
          t.className,
          t.dictName,
          t.dictIndex,
          e.previousUriIsTemplate,
        );
        // Keep an open GemStone Search current: fold the freshly compiled class into its cache.
        omniSearch?.notifyClassCompiled(t.sessionId, t.className, t.dictName);
      }
    }),
    // A comment save changes one thing in the Explorer — whether the class's row
    // offers the 📖 button — and no compile event reports it.
    gemstoneFs.onClassCommentSaved((e) =>
      explorer.onClassCommentSaved(e.sessionId, e.dictName, e.className, e.hasComment),
    ),
  );

  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory('gemstone', {
      createDebugAdapterDescriptor() {
        return new vscode.DebugAdapterInlineImplementation(
          new GemStoneDebugSession(sessionManager),
        );
      },
    }),
    vscode.debug.registerDebugConfigurationProvider('gemstone', {
      resolveDebugConfiguration(_folder, config) {
        if (!config.type) config.type = 'gemstone';
        if (!config.request) config.request = 'attach';
        if (!config.name) config.name = 'GemStone Debug';
        return config;
      },
    }),
  );

  // ── Code Execution ─────────────────────────────────────
  // Constructed before the SUnit controller, which borrows its debug-enabled
  // execution path to run a single test under the debugger.
  const codeExecutor = new CodeExecutor(sessionManager);
  context.subscriptions.push(codeExecutor);

  // ── SUnit Test Controller ────────────────────────────────
  // Assigned through `sunitTests` so the Explorer's late-bound predicate (declared
  // at the top of activate) can reach it; the Explorer is registered before this.
  const sunitTestController = (sunitTests = new SunitTestController(sessionManager, codeExecutor));
  context.subscriptions.push(
    sunitTestController,
    sunitTestController.onDidChangeResults(() => sunitResultsChanged.fire()),
  );

  // Completion caches a class's selectors and instance variables, method names by
  // prefix, and the image-wide list of class and global names, none of which the stone
  // announces a change to. A compile is the commonest way they go stale — a new method
  // is exactly a selector completion did not know about — so it is dropped here, per
  // class rather than wholesale: throwing away the name list on every method save would
  // refetch much the most expensive of them. A class-definition compile can also
  // introduce a name the list has never seen, so that drops the list too. Commit and
  // anything that replaces the view drops it as well (refreshAfterCommit, refreshAfterViewReplaced).
  context.subscriptions.push(
    gemstoneFs.onMethodCompiled((e) => completionProvider.invalidateForCompiledUri(e.uri)),
    gemstoneFs.onClassDefinitionCompiled((e) =>
      completionProvider.invalidateForCompiledUri(e.uri, true),
    ),
  );

  // Keep the pass/fail indicators honest. A compiled method or class definition
  // means the outcome shown beside it predates the code now in the stone: the
  // recompiled thing's own result is dropped, and everything still showing a
  // result is marked stale (see SunitTestController.invalidateForMethod).
  context.subscriptions.push(
    gemstoneFs.onMethodCompiled((e) => {
      const method = parseMethodUri(e.uri);
      if (method) {
        sunitTestController.invalidateForMethod(method.dictName, method.className, method.selector);
      }
    }),
    gemstoneFs.onClassDefinitionCompiled((e) => {
      // parts: ['', dictName, className, 'definition', …]
      const parts = e.uri.path.split('/');
      if (parts.length >= 3) sunitTestController.invalidateForClass(parts[1], parts[2]);
    }),
  );

  // A test class lists its methods lazily, but VS Code only draws a gutter run
  // icon for a test item it already knows about. Someone who opens a test method
  // from the Explorer never expands the Testing view's class row, so resolve on
  // open instead of leaving them with no icon.
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      void sunitTestController.ensureTestsForDocument(editor?.document.uri);
    }),
  );

  // In-editor entry to Method History: a title-bar button + context-menu item on a
  // gemstone method editor, so the history is reachable from the source being
  // edited without hunting for the row in the Explorer. The context key gates the
  // menus to method editors only (not class-definition/comment/workspace editors).
  const updateMethodEditorContext = (editor?: vscode.TextEditor): void => {
    void vscode.commands.executeCommand(
      'setContext',
      'gemstone.methodEditorActive',
      isMethodEditorUri(editor?.document.uri),
    );
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(updateMethodEditorContext),
    vscode.commands.registerCommand('gemstone.methodHistoryFromEditor', () => {
      const uri = vscode.window.activeTextEditor?.document.uri;
      if (!uri) return;
      void explorer.openMethodHistoryForUri(uri).catch((e: unknown) => {
        void vscode.window.showErrorMessage(
          `Method history failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
    }),
  );
  updateMethodEditorContext(vscode.window.activeTextEditor);

  // ── Jupyter Notebook Kernels (Grail Python + Smalltalk) ─
  const grailNotebookController = new GrailNotebookController(sessionManager);
  context.subscriptions.push(grailNotebookController);
  const smalltalkNotebookController = new SmalltalkNotebookController(sessionManager);
  context.subscriptions.push(smalltalkNotebookController);
  context.subscriptions.push(
    new SessionKernels(sessionManager, [smalltalkSessionKernel, grailSessionKernel]),
  );

  // ── Status Bar: Active Session ─────────────────────────
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'gemstone.selectSession';
  context.subscriptions.push(statusBarItem);

  function updateStatusBar() {
    const session = sessionManager.getSelectedSession();
    if (session) {
      // The login alone in single-session mode; in multiple, the number too, which
      // is what tells two logins to the same stone as the same user apart.
      const label = multipleSessionMode() ? describeSession(session) : loginLabel(session.login);
      statusBarItem.text = `$(database) ${label}`;
      statusBarItem.tooltip = 'GemStone: click to change session';
      statusBarItem.show();
    } else if (sessionManager.getSessions().length > 0) {
      statusBarItem.text = '$(database) No session selected';
      statusBarItem.tooltip = 'Click to select a GemStone session';
      statusBarItem.show();
    } else {
      statusBarItem.hide();
    }
  }

  context.subscriptions.push(
    onDidChangeActiveSession(sessionManager, () => updateStatusBar()),
    onDidChangeSessionMode(() => updateStatusBar()),
  );
  updateStatusBar();

  // ── Status Bar: Connect Feedback (left) ────────────────
  // A dedicated left-aligned item carries the connecting/failed states — that is
  // where the user's eyes already are during a connect. It is separate from the
  // right-hand Active Session item, which stays the calm persistent state.
  //   • connecting: a spinner while the attempt (which may start the stone) runs.
  //   • success: the spinner is simply cleared. The connected stone is already
  //     named in the right-hand Active Session item, so a second, temporary
  //     announcement of the same fact was noise.
  //   • failure: the item turns red and becomes a click-through to the failure
  //     reason, since the toast that first reported it may already be gone. It
  //     persists until the next attempt.
  const connectStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  context.subscriptions.push(connectStatusItem);
  let lastLoginError: string | undefined;

  // A "Start Here" status-bar button pointing a new user at the basics (browse a
  // class, search, open a workspace, take the tour). Shown on connect below; stays
  // until the user hides it from its own menu (issue #468).
  const startHereStatusBar = new StartHereStatusBar(context);
  context.subscriptions.push(
    ...startHereStatusBar.register(),
    // When the last session goes away, hide the button until the next connect.
    sessionManager.onDidRemoveSession(() => {
      if (sessionManager.getSessions().length === 0) startHereStatusBar.hideForDisconnection();
    }),
  );

  function showConnecting(stone: string): void {
    lastLoginError = undefined;
    connectStatusItem.color = undefined;
    connectStatusItem.backgroundColor = undefined;
    connectStatusItem.command = undefined;
    connectStatusItem.text = `$(${SYMBOLS.connecting.icon}) GemStone: connecting to ${stone}…`;
    connectStatusItem.tooltip = undefined;
    connectStatusItem.show();
  }

  function onConnected(): void {
    lastLoginError = undefined;
    connectStatusItem.hide();
    // Deliberately does not switch the sidebar to the Explorer, or announce the
    // connection anywhere of its own. Logging in is not a statement about what
    // you want to look at next — it threw away whatever you were reading, and a
    // user logging in from the Databases section watched the section they were
    // working in disappear. The Active Session item already names the stone.
    startHereStatusBar.showForConnection();
  }

  function showLoginError(message: string): void {
    lastLoginError = message;
    connectStatusItem.color = undefined;
    connectStatusItem.backgroundColor = new vscode.ThemeColor(SYMBOLS.loginFailed.color);
    connectStatusItem.command = 'gemstone.showLastLoginError';
    connectStatusItem.text = `$(${SYMBOLS.loginFailed.icon}) GemStone: login failed`;
    connectStatusItem.tooltip = 'Click to see why the connection failed';
    connectStatusItem.show();
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('gemstone.showLastLoginError', () => {
      void vscode.window.showErrorMessage(lastLoginError ?? 'No recent GemStone login error.');
    }),
  );

  // Drive the `gemstone.enhancedInspectorSupported` context key off the selected
  // session's version, so the "Install Enhanced Inspector Support" command is
  // only offered where it can actually work (see package.json commandPalette
  // when-clause). Recomputed on every selection change.
  function updateEnhancedInspectorSupportedContext(): void {
    const selected = sessionManager.getSelectedSession();
    vscode.commands.executeCommand(
      'setContext',
      'gemstone.enhancedInspectorSupported',
      !!selected && supportsEnhancedInspector(selected.stoneVersion),
    );
  }
  context.subscriptions.push(
    sessionManager.onDidChangeSelection(() => updateEnhancedInspectorSupportedContext()),
    // The assistant's status line names the session its tools act on, or says there is none.
    sessionManager.onDidChangeSelection(() => AssistantPanel.refreshIfOpen()),
  );
  updateEnhancedInspectorSupportedContext();

  // Drive the `gemstone.rbSupportAvailable` context key off the selected
  // session's latched refactoring-engine probe, so refactoring commands (e.g.
  // the Explorer's rename-instance-variable pencil) can gate on it. Recomputed
  // on selection change and refreshed after login (and any future engine
  // install). Unlike the Enhanced Inspector, this is not version-gated.
  function updateRefactoringSupportContext(): void {
    const selected = sessionManager.getSelectedSession();
    vscode.commands.executeCommand(
      'setContext',
      'gemstone.rbSupportAvailable',
      !!selected && selected.rbSupportAvailable === true,
    );
    // Drives the "Uninstall Server Support" menu visibility: it appears only when
    // at least one optional support (any feature) is actually installed on the
    // selected stone. The install/uninstall commands refresh this via
    // `optionalSupportOffer` after they change the latches.
    vscode.commands.executeCommand(
      'setContext',
      'gemstone.serverSupportInstalled',
      !!selected &&
        (selected.rbSupportAvailable === true ||
          selected.enhancedInspectorAvailable === true ||
          selected.regexSupportAvailable === true),
    );
  }
  context.subscriptions.push(
    sessionManager.onDidChangeSelection(() => updateRefactoringSupportContext()),
  );
  updateRefactoringSupportContext();

  // Drive `gemstone.tonelAvailable` the same way (issue #616). Unlike the two
  // above it is not a latch the user can install: it asks the stone whether the
  // Rowan classes the feature drives are reachable, so switching to a base-extent
  // session hides the Tonel entries and switching back shows them again.
  context.subscriptions.push(watchTonelAvailability(sessionManager));

  // ── Transaction mode ───────────────────────────────────
  // Drive `gemstone.canCommit` / `gemstone.canBegin` off the selected session's
  // transaction state, for the command-palette entries that act on it. The
  // Sessions tree does NOT use these: its rows each carry their own answer in
  // their contextValue, because a context key is global and would describe the
  // selected session on every row.
  function updateTransactionContextKeys(): void {
    const selected = sessionManager.getSelectedSession();
    vscode.commands.executeCommand(
      'setContext',
      'gemstone.canCommit',
      !!selected && canCommit(selected.inTransaction),
    );
    vscode.commands.executeCommand(
      'setContext',
      'gemstone.canBegin',
      !!selected && canBegin(selected.transactionMode, selected.inTransaction),
    );
  }
  context.subscriptions.push(
    sessionManager.onDidChangeSelection(() => updateTransactionContextKeys()),
    sessionManager.onDidAddSession(() => updateTransactionContextKeys()),
    sessionManager.onDidChangeTransactionState(() => updateTransactionContextKeys()),
  );
  updateTransactionContextKeys();
  registerTransactionStatusBar(context, sessionManager);

  // Drive `gemstone.undoAvailable` / `gemstone.revertAvailable` the same way. The undo stack is per session, so
  // switching sessions switches which undo (if any) is on offer.
  context.subscriptions.push(
    sessionManager.onDidChangeSelection(() => refreshUndoUi(sessionManager.getSelectedSession())),
  );
  // A session's stack goes with the session: its entries name source in a transaction that
  // no longer exists, and a later session reusing the id must not inherit them.
  context.subscriptions.push(
    sessionManager.onDidRemoveSession((id: number) => {
      clearUndoStack(id);
      refreshUndoUi(sessionManager.getSelectedSession());
    }),
  );
  // Every recording site pushes onto the stack and nothing else; this is what turns a
  // push into a live button, so no site has to remember to update the UI.
  context.subscriptions.push(
    new vscode.Disposable(
      onUndoStackChanged(() => refreshUndoUi(sessionManager.getSelectedSession())),
    ),
  );
  // The other half of the same idea for the stone's side: an entry leaving the stack releases
  // whatever it had pinned in SessionTemps, so a class version or a removed dictionary is not
  // held live for the rest of the session by an entry nothing can reach any more.
  context.subscriptions.push(registerStashRelease(sessionManager));
  refreshUndoUi(sessionManager.getSelectedSession());

  // ── Auto-commit (issue #254) ───────────────────────────────────────────
  // Per session, seeded from the window-wide default at login and dropped at logout, so a
  // later session reusing the id never inherits an armed state nobody asked for.
  context.subscriptions.push(...registerAutoCommitSessionHooks(sessionManager));
  // The runner is deliberately free of `vscode` so the write path can call it; these hand it
  // the workbench it needs — how to tell the user a commit failed, how to run the real Abort
  // and Commit when they are chosen from a prompt, and what a landed auto-commit refreshes.
  setAutoCommitFailureHandler((session, reason, kind) =>
    reportAutoCommitFailure(sessionManager, session, reason, kind),
  );
  setAutoCommitAbortHandler((session) =>
    abortSession(session, { uncommittedAlreadyConfirmed: true }),
  );
  setAutoCommitCommitHandler((session) => commitSession(session));
  // An auto-commit moves the view as a manual Commit does, so it drops the same two caches —
  // not the export refresh, which is far too heavy to run after every save.
  setAutoCommitCommittedHandler((session) => {
    dropCachedClassOrganizer(session);
    omniSearch?.notifySessionSynced(session.id);
    completionProvider.invalidateNames();
  });
  context.subscriptions.push(
    new vscode.Disposable(() => {
      setAutoCommitFailureHandler(undefined);
      setAutoCommitAbortHandler(undefined);
      setAutoCommitCommitHandler(undefined);
      setAutoCommitCommittedHandler(undefined);
    }),
  );

  // ── Enhanced Inspector Perf Tracking ───────────────────────────────────
  const enhancedInspectorPerfChannel = vscode.window.createOutputChannel(
    'GemStone Enhanced Inspector Perf',
  );
  context.subscriptions.push(enhancedInspectorPerfChannel);

  const enhancedInspectorPerfCountItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    98,
  );
  enhancedInspectorPerfCountItem.tooltip = 'Enhanced Inspector Perf: click to see breakdown';
  enhancedInspectorPerfCountItem.command = 'gemstone.showEnhancedInspectorPerfDetails';
  context.subscriptions.push(enhancedInspectorPerfCountItem);

  const enhancedInspectorPerfResetItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    97,
  );
  enhancedInspectorPerfResetItem.text = '$(debug-restart)';
  enhancedInspectorPerfResetItem.tooltip = 'Reset Enhanced Inspector Perf Counter';
  enhancedInspectorPerfResetItem.command = 'gemstone.resetEnhancedInspectorPerfCounter';
  context.subscriptions.push(enhancedInspectorPerfResetItem);

  function updateEnhancedInspectorPerfStatusBar() {
    if (enhancedInspectorPerfTracker.enabled) {
      enhancedInspectorPerfCountItem.text = buildEnhancedInspectorPerfStatusBarText(
        enhancedInspectorPerfTracker.count,
      );
      enhancedInspectorPerfCountItem.show();
      enhancedInspectorPerfResetItem.show();
    } else {
      enhancedInspectorPerfCountItem.hide();
      enhancedInspectorPerfResetItem.hide();
    }
  }

  enhancedInspectorPerfTracker.onCountChanged = updateEnhancedInspectorPerfStatusBar;

  const applyEnhancedInspectorPerfSetting = () => {
    const enabled = vscode.workspace
      .getConfiguration('gemstone')
      .get<boolean>('enhancedInspectorPerfTracking', false);
    enhancedInspectorPerfTracker.setEnabled(enabled);
    vscode.commands.executeCommand('setContext', 'gemstone.enhancedInspectorPerfTracking', enabled);
    updateEnhancedInspectorPerfStatusBar();
  };
  applyEnhancedInspectorPerfSetting();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.enhancedInspectorPerfTracking')) {
        applyEnhancedInspectorPerfSetting();
      }
    }),
    vscode.commands.registerCommand('gemstone.enableEnhancedInspectorPerfTracking', async () => {
      await vscode.workspace
        .getConfiguration('gemstone')
        .update('enhancedInspectorPerfTracking', true, vscode.ConfigurationTarget.Workspace);
    }),
    vscode.commands.registerCommand('gemstone.disableEnhancedInspectorPerfTracking', async () => {
      await vscode.workspace
        .getConfiguration('gemstone')
        .update('enhancedInspectorPerfTracking', false, vscode.ConfigurationTarget.Workspace);
    }),
    vscode.commands.registerCommand('gemstone.resetEnhancedInspectorPerfCounter', () => {
      const sorted = [...enhancedInspectorPerfTracker.methodCounts.entries()].sort(
        (a, b) => b[1] - a[1],
      );
      enhancedInspectorPerfChannel.appendLine(
        `[reset] ${enhancedInspectorPerfTracker.count} total GCI calls`,
      );
      for (const [method, count] of sorted) {
        enhancedInspectorPerfChannel.appendLine(`  ${method}: ${count}`);
      }
      enhancedInspectorPerfTracker.reset();
    }),
    vscode.commands.registerCommand('gemstone.showEnhancedInspectorPerfDetails', async () => {
      const clipboardText = buildEnhancedInspectorPerfClipboardText(enhancedInspectorPerfTracker);
      const items: vscode.QuickPickItem[] = buildEnhancedInspectorPerfQuickPickItems(
        enhancedInspectorPerfTracker,
      ).map((item) =>
        item.isSeparator
          ? { label: '', kind: vscode.QuickPickItemKind.Separator }
          : { label: item.label, description: item.description },
      );
      const selected = await vscode.window.showQuickPick(items, {
        title: `Enhanced Inspector Perf: ${enhancedInspectorPerfTracker.count} total GCI calls`,
        placeHolder: 'Choose an action, or press Escape to dismiss',
      });
      if (selected?.label === RESET_LABEL) {
        vscode.commands.executeCommand('gemstone.resetEnhancedInspectorPerfCounter');
      } else if (selected?.label === COPY_LABEL) {
        await vscode.env.clipboard.writeText(clipboardText);
        vscode.window.showInformationMessage(
          'Enhanced Inspector Perf breakdown copied to clipboard.',
        );
      }
    }),
  );

  // ── Shared Helpers ─────────────────────────────────────

  async function resolveSelector(): Promise<string | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (editor) {
      if (!editor.selection.isEmpty) {
        return editor.document.getText(editor.selection).trim();
      }
      // Ask LSP for selector at cursor position
      if (client) {
        try {
          const selector = await client.sendRequest<string | null>('gemstone/selectorAtPosition', {
            textDocument: { uri: editor.document.uri.toString() },
            position: editor.selection.active,
          });
          if (selector) return selector;
        } catch {
          // LSP not ready or request not supported
        }
      }
    }

    return await vscode.window.showInputBox({
      prompt: 'Enter selector',
      placeHolder: 'e.g. at:put:',
    });
  }

  // Thin adapter over the shared picker (methodResultsPicker.ts), which the safe-delete
  // confirmation shares: every caller here has the session, not just its id. Returns the
  // picker's promise directly rather than awaiting it — these callers ignore whether
  // anything was opened, and an async wrapper would add a tick for nothing.
  function showMethodResults(
    session: { id: number },
    results: queries.MethodSearchResult[],
    title: string,
  ): Promise<boolean> {
    return showMethodResultsFor(session.id, results, title);
  }

  const refreshAfterCommit = async (
    session: ActiveSession,
    waitForExport = true,
  ): Promise<void> => {
    // Before the resync, which can take seconds: the hover and Go to Definition read this list.
    completionProvider.invalidateNames();
    await resyncExportFolder(exportManager, session, waitForExport);
    SystemBrowser.refresh(session.id);
    // A sync can surface classes/globals/dicts added elsewhere (incl. other sessions) — rebuild
    // an open GemStone Search's cached corpora so they show up, and drop the
    // cached ClassOrganizer whose class list they would otherwise be searched
    // against.
    dropCachedClassOrganizer(session);
    omniSearch?.notifySessionSynced(session.id);
  };

  /**
   * Bring every view back in line with a session whose transaction view has just
   * been replaced wholesale.
   *
   * Three things do that, and they all need the same cascade: an abort, a
   * transaction-mode switch (which aborts as part of switching), and a begin from
   * outside a transaction (which moves the session onto a newer view of the
   * repository, so commits landed elsewhere become visible).
   *
   * One function so the three cannot drift apart — a browser left showing a view
   * that no longer exists is the same bug however it got there. An abort reaches
   * it as the shared abort's refresh (sessionTransactions.ts), from the Abort
   * button and from an agent's MCP `abort` alike.
   */
  // Set once the Jasper Assistant's proposal tabs exist: an abort reads them again too.
  let proposalPanels: ProposalPanels | undefined;
  const refreshAfterViewReplaced = async (
    session: ActiveSession,
    // False when the caller cannot be sure the view moved (a mode switch that threw).
    viewReplaced = true,
    waitForExport = true,
  ): Promise<void> => {
    // The transaction a failed auto-commit was stuck on is gone with the old view,
    // so auto-commit has something to work with again.
    if (viewReplaced) autoCommitTransactionSettled(session.id);
    await refreshAroundExport(
      exportManager,
      session,
      waitForExport,
      async () => {
        // Before the resync, which can take seconds: the hover and Go to Definition read this list.
        completionProvider.invalidateNames();
        void GlobalsBrowser.refreshForSession(session.id);
        void BasicInspector.refreshForSession(session.id);
        explorer.onSessionAborted(session.id);
        void proposalPanels?.refresh(session.id);
        // The view moved underneath every recorded undo, so each entry now describes a
        // "before" state that never existed in the transaction the session is now in.
        // Offering them would put back source this view never had.
        clearUndoStack(session.id);
        refreshUndoUi(sessionManager.getSelectedSession());
        // Behind its own guard. A tab left over a method the new view does not have stays
        // editable, and saving it compiles the method straight back into a transaction that
        // no longer holds it. The view has already moved and cannot be moved back, so a
        // failure here must not reach a caller's catch, which would report a failure over an
        // operation that succeeded and was already announced.
        try {
          await resyncEditorsAfterAbort(session);
        } catch (e: unknown) {
          logError(
            session.id,
            `Could not resync open editors after the view moved: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      },
      () => {
        SystemBrowser.refresh(session.id);
        // The new view can hold classes/globals/dicts committed by other sessions — rebuild an
        // open GemStone Search's cached corpora so they show up, and drop the cached
        // ClassOrganizer whose class list they would be searched against.
        dropCachedClassOrganizer(session);
        omniSearch?.notifySessionSynced(session.id);
      },
    );
  };

  context.subscriptions.push(
    handleGemAutoAborts(sessionManager, refreshAfterViewReplaced, sessionDescription),
  );

  /**
   * Begin a transaction on a session that is outside one — the manualBegin mode's
   * way back in.
   *
   * `GciTsBegin` is `System beginTransaction`, which moves the session onto a
   * newer view: it discards whatever the session wrote while it was outside a
   * transaction (such writes are allowed — see `canCommit`), and the refresh that
   * follows rewrites the exported `.gs` mirror. Both losses are an abort's, so it
   * asks with the abort's wording, via {@link abortConfirmMessage}. Nothing to
   * lose means no modal, as before.
   */
  const beginSession = async (session: ActiveSession): Promise<void> => {
    const warning = abortConfirmMessage(
      queries.sessionNeedsCommit(session),
      unsavedTabsOn(session),
    );
    if (warning) {
      const choice = await vscode.window.showWarningMessage(
        `Begin a transaction on session ${session.id}?`,
        { modal: true, detail: `${loginLabel(session.login)}\n\n${warning}` },
        'Begin Transaction',
      );
      if (choice !== 'Begin Transaction') return;
    }
    try {
      const { success, err } = sessionManager.begin(session.id);
      if (!success) {
        announceSessionAction('Begin Transaction', sessionDescription(session), {
          success: false,
          reason: explainGciError(err) || `error ${err.number}`,
        });
        return;
      }
      announceSessionAction('Begin Transaction', sessionDescription(session), { success: true });
      await refreshAfterViewReplaced(session);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      announceSessionAction('Begin Transaction', sessionDescription(session), {
        success: false,
        reason: msg,
      });
    }
  };

  /**
   * Change a session's transaction mode, warning about the abort first.
   *
   * The mode is re-read from the stone before the list is drawn rather than
   * trusted from the cache: another tool sharing the session could have changed
   * it, and a picker that marks the wrong entry as current is worse than no
   * marking at all.
   *
   * Switching aborts — GemStone does that as part of switching, and there is no
   * way to ask it not to — so the confirmation says so, and says how much is at
   * stake when the session holds uncommitted work. Cancelling changes nothing.
   */
  const setTransactionModeFor = async (
    session: ActiveSession,
    target?: TransactionMode,
  ): Promise<void> => {
    sessionManager.refreshTransactionState(session.id);
    const current = session.transactionMode;

    const pick = target
      ? { mode: target }
      : await vscode.window.showQuickPick(
          TRANSACTION_MODES.map((mode) => ({
            label: mode === current ? `$(check) ${modeLabel(mode)}` : modeLabel(mode),
            description: mode === current ? 'current' : undefined,
            detail: modeDescription(mode),
            mode,
          })),
          {
            placeHolder: `Session ${session.id}: transaction mode (currently ${modeLabel(current)})`,
            matchOnDetail: true,
          },
        );
    if (!pick || pick.mode === current) return;

    const choice = await vscode.window.showWarningMessage(
      `Switch session ${session.id} to ${modeLabel(pick.mode)}?`,
      {
        modal: true,
        detail: `${loginLabel(session.login)}\n\n${transactionModeSwitchDetail(
          queries.sessionNeedsCommit(session),
          unsavedTabsOn(session),
        )}${
          getAutoCommitStatus(session.id) !== 'off' && autoCommitBlockedByMode(pick.mode)
            ? `\n\nAuto-commit will be turned off. ${AUTO_COMMIT_NEEDS_AUTO_BEGIN}`
            : ''
        }`,
      },
      'Switch Mode',
    );
    if (choice !== 'Switch Mode') return;

    try {
      sessionManager.setTransactionMode(session.id, pick.mode);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      vscode.window.showErrorMessage(
        `${sessionDescription(session)}: could not switch mode — ${msg}`,
      );
      // The switch may have got part-way — GemStone aborts as part of switching,
      // so a switch that lands in the wrong mode has usually still replaced the
      // view. Ask the stone rather than leave the cached mode describing a session
      // that is no longer in it, and bring the browsers along while it is still
      // logged in.
      sessionManager.refreshTransactionState(session.id);
      // Only a switch that changed the mode is known to have aborted; one that threw before
      // that left the conflicting transaction in place, and re-arming over it would just fail
      // again on the next write.
      if (sessionManager.getSession(session.id)) {
        await refreshAfterViewReplaced(session, session.transactionMode !== current);
      }
      return;
    }
    await refreshAfterViewReplaced(session);
    vscode.window.showInformationMessage(
      `${sessionDescription(session)}: ${transactionStateLabel(session.transactionMode, session.inTransaction)}.`,
    );
  };

  // The Commit and Abort buttons end a transaction, and refresh after it, through this one; an
  // agent's MCP commit and abort through `agentTransactions`, which differs only in not waiting
  // for the export folder.
  const transactions = createSessionTransactions({
    sessionManager,
    refreshAfterAbort: refreshAfterViewReplaced,
    refreshAfterCommit,
  });

  const agentTransactions = createSessionTransactions({
    sessionManager,
    refreshAfterAbort: (session) => refreshAfterViewReplaced(session, true, false),
    refreshAfterCommit: (session) => refreshAfterCommit(session, false),
  });

  const { commit: commitSession, abort: abortSession } = createSessionCommitAbort({
    sessionManager,
    transactions,
    announce: announceSessionAction,
    unsavedTabs: (session) => unsavedTabsOn(session),
  });

  const sessionTransactionDeps = {
    sessionManager,
    commit: commitSession,
    abort: abortSession,
  };

  /**
   * The session a Begin Transaction or Set Transaction Mode should act in: the
   * one the row named, or the current one when nothing named a row — the Command
   * Palette and the status bar both invoke these with no argument.
   *
   * A row's session is read back by id rather than taken off the item, the rule
   * {@link sessionTransactionCommand} writes down for Commit and Abort: a tree
   * item outlives the session it was built from, and a mode switch aborts, so a
   * stale row would otherwise raise a confirmation naming what is at stake and
   * then fail with "Session not found".
   */
  const sessionForBeginOrModeCommand = (item?: GemStoneSessionItem) =>
    resolveCommandSession(sessionManager, item, {
      gone: (id) => `Session ${id} is no longer logged in.`,
      none: 'No active GemStone session.',
    })?.session;

  // ── Commands ───────────────────────────────────────────
  // The connect half of gemstone.login (see attemptLogin): undefined when the
  // login failed, after the failure has been shown.
  async function connectWithFeedback(
    itemLogin: GemStoneLogin,
    login: GemStoneLogin,
    gciPath: string,
  ): Promise<ActiveSession | undefined> {
    // Spin the login's own row and a status bar item for the whole attempt.
    // A connect is no longer just a login: it may start the stone and its
    // NetLDI first, which takes seconds, so the progress notification alone
    // is not enough to explain why nothing is happening.
    treeProvider.setConnecting(itemLogin, true);
    // Drive the left-hand connect-status item through this attempt. showConnecting
    // also clears any leftover red "login failed" state from a prior attempt.
    showConnecting(login.stone);

    // Captured across the recovery flow so the failure feedback (toast + red
    // status bar) can report the reason even when the retry path swallowed the
    // original throw.
    let failureMessage: string | undefined;
    let session: ActiveSession | undefined;
    try {
      session = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Connecting to ${login.stone} on ${login.gem_host} as ${login.gs_user}…`,
          cancellable: false,
        },
        // loginAsync uses the non-blocking GciTsNbLogin path (yielding between
        // polls) so the notification animates and the window stays responsive
        // during a slow connect; it falls back to the blocking login on
        // Windows / older libraries.
        async (progress) => {
          try {
            return await sessionManager.loginAsync(login, gciPath);
          } catch (e: unknown) {
            // The login may have failed only because its database is not
            // running. maybeStartDatabaseAndRetry decides whether that is
            // the case, offers to start it, and reports the outcome —
            // including re-showing this error untouched when it cannot help.
            const msg = e instanceof Error ? e.message : String(e);
            failureMessage = `Login failed: ${msg}`;
            let recovered: ActiveSession | undefined;
            await maybeStartDatabaseAndRetry(login, `Login failed: ${msg}`, {
              getDatabases: () => sysadminStorage.getDatabases(),
              refreshProcesses: () => processManager.refreshProcesses(),
              getExternalServers: (db) => processManager.getExternalServers(db),
              describeExternalServers: (db, finding) =>
                describeExternalServers(db, finding, sysadminStorage.getRootPath()),
              reconcile: {
                confirm: confirmReconcileExternalServers,
                stopExternal: (db, server) => processManager.stopExternalServer(db, server),
                killExternal: (server) => processManager.killHostServer(server),
              },
              // Quiet: the connect's own progress notification and the
              // spinner on the login row are the feedback here. Revealing
              // the Admin panel mid-login would yank focus off the editor.
              startStone: (db) => processManager.startStone(db, { reveal: false }),
              startNetldi: (db) => processManager.startNetldi(db, { reveal: false }),
              getMode: getAutoStartMode,
              setMode: async (mode) => {
                await setAutoStartMode(mode);
              },
              confirm: confirmStartDatabase,
              showError: (m) => {
                failureMessage = m;
                vscode.window.showErrorMessage(m);
              },
              report: (m) => progress.report({ message: m }),
              retryLogin: async () => {
                recovered = await sessionManager.loginAsync(login, gciPath);
              },
              refreshViews: () => refreshAdminViews(),
            });
            return recovered;
          }
        },
      );
    } catch (e: unknown) {
      // The recovery flow reports its own outcome, so reaching here means
      // something outside it failed. Keep the net anyway: a command handler
      // that rejects shows only "command failed", with nothing about which
      // login or why.
      const msg = e instanceof Error ? e.message : String(e);
      failureMessage = `Login failed: ${msg}`;
      vscode.window.showErrorMessage(failureMessage);
      showLoginError(failureMessage);
      return undefined;
    } finally {
      treeProvider.setConnecting(itemLogin, false);
      // The connect-status item is not cleared here: the outcome code (showLoginError
      // below, onConnected in afterConnected) sets its final connected/failed state.
    }

    // Undefined when the login failed and the recovery flow could not (or
    // was not allowed to) rescue it. It has already shown a toast; mirror that
    // in the status bar so the reason survives after the toast dismisses.
    if (!session) {
      showLoginError(failureMessage ?? 'Login failed');
      return undefined;
    }
    return session;
  }

  function afterConnected(login: GemStoneLogin, session: ActiveSession): void {
    refreshEnhancedInspectorAvailable(session);
    refreshRefactoringSupportAvailable(session);
    refreshRegexSupportAvailable(session);
    updateRefactoringSupportContext();
    refreshUndoUi(session);
    treeProvider.refresh();
    vscode.window.showInformationMessage(
      `Connected to ${login.stone} (${session.stoneVersion}) on ${login.gem_host} as ${login.gs_user}`,
    );
    onConnected();
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
    exportManager.exportSession(session, true);
    // We no longer auto-open a workspace on every connect (it left a dirty,
    // hot-exit-restored buffer behind), nor the Getting Started walkthrough —
    // that now opens on the first activation after install (see
    // maybeOpenGettingStarted), so its "how to connect" step arrives before the
    // user connects rather than after. The workspace stays available via the
    // gemstone.openWorkspace command and the Logins & Sessions welcome view.

    // The "Start Here" status-bar button (shown from onConnected above) points
    // a new user at the basics; see StartHereStatusBar (issue #468).

    // Offer the server support this stone lacks as one bundle, per
    // gemstone.serverSupport.autoInstall: `always` installs silently, `ask`
    // shows one Install/Always/Never modal, `never` does nothing. Then deal with
    // support that isn't this Jasper's: `always` replaces it, otherwise a warning.
    void checkServerSupportAtLogin(
      () =>
        maybeOfferServerSupport(
          session,
          sessionManager,
          context.extensionPath,
          context.globalState,
        ),
      () =>
        noticeDifferentServerSupport(
          session,
          context.extensionPath,
          context.globalState,
          getAutoInstallMode() === 'always'
            ? (ids) => updateServerSupport(session, sessionManager, context.extensionPath, ids)
            : undefined,
        ),
    );
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'gemstone.openDocument',
      (uri: vscode.Uri, opts?: OpenDocumentOptions) =>
        openDocumentAndSyncExplorer(explorer, uri, opts),
    ),

    vscode.commands.registerCommand('gemstone.addLogin', () => {
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
      LoginEditorPanel.show(storage, context.secrets, treeProvider, undefined, sysadminStorage);
    }),

    vscode.commands.registerCommand('gemstone.editLogin', (item: GemStoneLoginItem) => {
      // A connected login opens read-only so its config can still be viewed;
      // the settings are only consumed at login, so editing a live one is
      // disabled (log out first) to avoid disturbing the session's tree row.
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
      LoginEditorPanel.show(
        storage,
        context.secrets,
        treeProvider,
        item.login,
        sysadminStorage,
        loginHasActiveSession(item.login),
      );
    }),

    vscode.commands.registerCommand('gemstone.deleteLogin', async (item: GemStoneLoginItem) => {
      if (loginHasActiveSession(item.login)) {
        vscode.window.showWarningMessage(
          `"${loginLabel(item.login)}" has an active session. Log out before deleting it.`,
        );
        return;
      }
      const confirmed = await vscode.window.showWarningMessage(
        `Delete login "${loginLabel(item.login)}"?`,
        { modal: true },
        'Delete',
      );
      if (confirmed === 'Delete') {
        await storage.deleteLogin(loginLabel(item.login));
        treeProvider.refresh();
      }
    }),

    vscode.commands.registerCommand('gemstone.duplicateLogin', async (item: GemStoneLoginItem) => {
      const stored = item.login.password_in_keychain
        ? await getLoginPasswords(context.secrets, item.login, 'The copy opens without them.')
        : undefined;
      await LoginEditorPanel.show(
        storage,
        context.secrets,
        treeProvider,
        duplicateOf(item.login, stored),
        sysadminStorage,
      );
    }),

    vscode.commands.registerCommand('gemstone.openWalkthrough', (step?: unknown) => {
      void openGettingStarted(step);
    }),

    vscode.commands.registerCommand('gemstone.runWorkspaceSample', (command: unknown) =>
      runWorkspaceSample(command),
    ),

    vscode.commands.registerCommand('gemstone.openWalkthroughPage', (page: unknown) =>
      openWalkthroughPage(context.extensionUri, page),
    ),

    vscode.commands.registerCommand('gemstone.openWorkspace', async () => {
      await openWorkspace();
    }),

    vscode.commands.registerCommand('gemstone.switchSession', () =>
      chooseActiveSession(sessionManager),
    ),

    vscode.commands.registerCommand('gemstone.openNotebook', async () => {
      await openScratchNotebook();
    }),

    registerStartHere(),

    vscode.commands.registerCommand('gemstone.openTutorial', async () => {
      await openTutorialNotebook();
    }),
    registerTutorialContext(),

    vscode.commands.registerCommand('gemstone.installServerSupport', async () => {
      await runInstallServerSupport(sessionManager, context.extensionPath);
    }),

    vscode.commands.registerCommand('gemstone.uninstallServerSupport', async () => {
      await runUninstallServerSupport(sessionManager);
    }),

    vscode.commands.registerCommand('gemstone.showServerSupportStatus', async () => {
      await runShowServerSupportStatus(sessionManager, context.extensionPath);
    }),

    vscode.commands.registerCommand('gemstone.renameTemporary', async (position?: unknown) => {
      await renameTemporaryCommand(
        sessionManager,
        position instanceof vscode.Position ? position : undefined,
      );
    }),

    // Convert the temporary at the cursor into an instance variable (V5).
    vscode.commands.registerCommand('gemstone.convertTempToInstVar', async (position?: unknown) => {
      await convertTempToInstVarCommand(
        sessionManager,
        position instanceof vscode.Position ? position : undefined,
      );
    }),

    vscode.commands.registerCommand('gemstone.explorer.extractMethod', async () => {
      await extractMethodCommand(sessionManager);
    }),

    // Undo the last thing done in this session -- a method edit or an applied refactoring
    // (#434). Reached four ways: the Undo button on the notice that follows the action, the
    // Actions & Navigation pane's button, the palette entry and the Ctrl+K U chord -- all of
    // which land in the one dispatcher.
    vscode.commands.registerCommand('gemstone.undoLast', async () => {
      await undoLastCommand(sessionManager);
      // An undo can take back a change a proposal tab shows as applied.
      void proposalPanels?.refresh();
    }),

    // The same dispatcher under a second name, so the palette entry and the keybinding can
    // say "Revert" for a class edit (#434). A contributed entry's title is fixed text, so the
    // only way for those two to name the VERB is one command per verb, gated on the pair of
    // context keys `refreshUndoUi` keeps mutually exclusive. The pane's own button needs no
    // such trick -- it writes its tooltip per state -- so it runs `undoLast` whatever the
    // verb. Nothing else differs: whichever is invoked reverses whatever is on top.
    vscode.commands.registerCommand('gemstone.revertLast', async () => {
      await undoLastCommand(sessionManager);
      // An undo can take back a change a proposal tab shows as applied.
      void proposalPanels?.refresh();
    }),

    // An undo binds and unbinds classes behind GemStone Search's cached corpora, so without
    // this a class the undo removed goes on being offered as a hit and opening it lands on
    // "Class not found" (#434). Internal -- not contributed in package.json -- and called by
    // every reverser through `refreshSearch`.
    vscode.commands.registerCommand(SEARCH_RESYNC_COMMAND, (sessionId: number) => {
      omniSearch?.notifySessionSynced(sessionId);
    }),

    // An undo recompiles over GCI rather than through the file system provider, so VS Code is
    // never told the resource changed and a clean editor keeps showing the discarded source
    // (#434). Internal -- not contributed in package.json.
    vscode.commands.registerCommand(FS_CHANGED_COMMAND, (uris: vscode.Uri[]) => {
      gemstoneFs.notifyChanged(uris);
    }),

    vscode.commands.registerCommand(
      'gemstone.explorer.inlineMethod',
      async (position?: unknown) => {
        await inlineMethodCommand(
          sessionManager,
          position instanceof vscode.Position ? position : undefined,
        );
      },
    ),

    vscode.commands.registerCommand('gemstone.explorer.extractTemporary', async () => {
      await extractTemporaryCommand(sessionManager);
    }),

    vscode.commands.registerCommand(
      'gemstone.explorer.inlineTemporary',
      async (position?: unknown) => {
        await inlineTemporaryCommand(
          sessionManager,
          position instanceof vscode.Position ? position : undefined,
        );
      },
    ),

    vscode.commands.registerCommand('gemstone.configureAutoStartDatabase', async () => {
      await configureAutoStartDatabase();
    }),

    vscode.commands.registerCommand('gemstone.resetGettingStarted', async () => {
      await context.globalState.update(GETTING_STARTED_SEEN_KEY, undefined);
      // Also un-retire the "Start Here" status-bar button, so one reset restores
      // every first-run onboarding surface.
      await resetStartHere(context);
      const openNow = 'Open Walkthrough Now';
      const choice = await vscode.window.showInformationMessage(
        'Getting Started reset — the walkthrough will open automatically the next time VS Code starts, ' +
          'and the "Start Here" button will show again on your next connect.',
        openNow,
      );
      if (choice === openNow) {
        void vscode.commands.executeCommand(
          'workbench.action.openWalkthrough',
          GETTING_STARTED_WALKTHROUGH_ID,
          false,
        );
      }
    }),

    vscode.commands.registerCommand(
      'gemstone.login',
      withLoginGuard(loginGuard, async (item: GemStoneLoginItem) => {
        // Run after the event is sent, so a throw in the UI wiring can't count
        // an attempt whose session is already open as failed.
        let afterReported: (() => void) | undefined;
        await reportingLoginAttempt(item.login, () =>
          attemptLogin(item.login, {
            keychainPasswords: (login) =>
              getLoginPasswords(context.secrets, login, "You'll be asked for them."),
            getGciLibraryPath: (version) => storage.getGciLibraryPath(version),
            setGciLibraryPath: (version, gciPath) => storage.setGciLibraryPath(version, gciPath),
            removeGciLibraryPath: (version) => storage.removeGciLibraryPath(version),
            getGemstonePath: (version) => sysadminStorage.getGemstonePath(version),
            getClientGciPath: (version) => sysadminStorage.getClientGciPath(version),
            getRootPath: () => sysadminStorage.getRootPath(),
            downloadAndExtractClient: (version, progress, token) =>
              versionManager.downloadAndExtractClient(version, progress, token),
            refreshVersions: () => refreshVersions(),
            connect: (login, gciPath) => connectWithFeedback(item.login, login, gciPath),
            connected: (login, session) => {
              afterReported = () => afterConnected(login, session);
            },
          }),
        );
        afterReported?.();
      }),
    ),

    vscode.commands.registerCommand('gemstone.serveSeaside', async () => {
      const session = sessionManager.getSelectedSession();
      if (!session) {
        vscode.window.showErrorMessage('Connect to a GemStone session before serving Seaside.');
        return;
      }
      const host = session.login.gem_host;
      if (!isLocalHost(host)) {
        vscode.window.showErrorMessage(
          'Serve Seaside currently supports a local stone (the server runs where the stone does).',
        );
        return;
      }
      const version = session.login.version;
      const gciPath = storage.getGciLibraryPath(version);
      const gemstonePath =
        sysadminStorage.getGemstonePath(version) ??
        (gciPath ? path.dirname(path.dirname(gciPath)) : undefined);
      if (!gemstonePath) {
        vscode.window.showErrorMessage(
          `Could not locate the GemStone ${version} install for this session.`,
        );
        return;
      }
      const globalDir = sysadminStorage.getRootPath();
      try {
        const url = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Starting Seaside server…' },
          () => startSeasideServer({ session, gemstonePath, globalDir }),
        );
        // Prefer the integrated browser; fall back to the external one if this
        // editor build has no Simple Browser.
        try {
          await vscode.commands.executeCommand('simpleBrowser.show', url);
        } catch {
          await vscode.env.openExternal(vscode.Uri.parse(url));
        }
        vscode.window.showInformationMessage(`Seaside is serving at ${url}`);
      } catch (e) {
        vscode.window.showErrorMessage(
          `Serve Seaside failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }),

    vscode.commands.registerCommand('gemstone.stopSeaside', async () => {
      if (stopSeasideServer(SEASIDE_DEFAULT_PORT)) {
        vscode.window.showInformationMessage(
          `Stopped the Seaside server on port ${SEASIDE_DEFAULT_PORT}.`,
        );
      } else {
        vscode.window.showInformationMessage(
          `No Seaside server is running on port ${SEASIDE_DEFAULT_PORT}.`,
        );
      }
    }),

    // A session row names the session to act in; the Command Palette hands over
    // nothing, so a session is resolved for it and named before anything is
    // committed or discarded. Both live in sessionTransactionCommand, where that
    // dispatch can be tested without an activation. These are the palette's
    // GemStone: Commit and GemStone: Abort.
    vscode.commands.registerCommand('gemstone.sessionCommit', (item?: GemStoneSessionItem) =>
      sessionTransactionCommand(sessionTransactionDeps, 'Commit', item),
    ),

    vscode.commands.registerCommand('gemstone.sessionAbort', (item?: GemStoneSessionItem) =>
      sessionTransactionCommand(sessionTransactionDeps, 'Abort', item),
    ),

    // Begin and Set Transaction Mode go through sessionForBeginOrModeCommand
    // instead, not through sessionTransactionCommand: that one's job is the modal
    // naming the session before work is committed or discarded, and neither of
    // these needs it. A begin has nothing at stake, and a mode switch raises a
    // confirmation of its own that already names what the abort behind it costs.
    // The mode is reachable from a session row, from the status bar (which names
    // no row) and from the palette.
    vscode.commands.registerCommand('gemstone.sessionBegin', (item?: GemStoneSessionItem) => {
      const session = sessionForBeginOrModeCommand(item);
      if (!session) return;
      return beginSession(session);
    }),

    // A mode name second skips the picker; auto-commit's "Switch to Auto-Begin" passes one.
    // Checked, because a tree's context menu passes its selected rows there.
    vscode.commands.registerCommand(
      'gemstone.setTransactionMode',
      (item?: GemStoneSessionItem, mode?: unknown) => {
        const session = sessionForBeginOrModeCommand(item);
        if (!session) return;
        const target = typeof mode === 'string' && isTransactionMode(mode) ? mode : undefined;
        return setTransactionModeFor(session, target);
      },
    ),

    // Explorer toolbar variants: act on the currently selected session so Commit /
    // Abort are reachable without switching to the Sessions view. They carry the
    // same titles as the commands above, so package.json keeps them out of the
    // Command Palette — two identical GemStone: Commit entries is a coin toss,
    // not a choice. Begin has no variant of its own: gemstone.sessionBegin
    // already falls back to the selected session when no row named one.
    vscode.commands.registerCommand('gemstone.explorer.commit', () => {
      const session = sessionManager.getSelectedSession();
      if (!session) {
        vscode.window.showErrorMessage('No active GemStone session to commit.');
        return;
      }
      return commitSession(session);
    }),

    vscode.commands.registerCommand('gemstone.explorer.abort', () => {
      const session = sessionManager.getSelectedSession();
      if (!session) {
        vscode.window.showErrorMessage('No active GemStone session to abort.');
        return;
      }
      return abortSession(session);
    }),

    // Auto-commit's switch (issue #254). One handler, three ids: see sessionContextValue.
    ...[
      TOGGLE_AUTO_COMMIT_COMMAND,
      'gemstone.autoCommit.turnOn',
      'gemstone.autoCommit.turnOff',
    ].map((id) =>
      vscode.commands.registerCommand(id, (item?: GemStoneSessionItem) => {
        const session = sessionForBeginOrModeCommand(item);
        if (session) return toggleAutoCommit(sessionManager, session);
      }),
    ),
    vscode.commands.registerCommand('gemstone.autoCommit.recover', (item?: GemStoneSessionItem) => {
      const session = sessionForBeginOrModeCommand(item);
      if (session) return recoverAutoCommit(sessionManager, session);
    }),

    vscode.commands.registerCommand('gemstone.openBrowser', async (item?: GemStoneSessionItem) => {
      const session = item ? item.activeSession : await sessionManager.resolveSession();
      if (!session) return;
      SystemBrowser.show(session, exportManager);
    }),

    // Open the standalone Session Configuration panel for a session. Registered on
    // session rows, because configuration is session-scoped and only a session row
    // names one session; with no row it falls back to the selected session, so the
    // command palette works too.
    vscode.commands.registerCommand(
      'gemstone.showSessionConfiguration',
      (item?: GemStoneSessionItem | { sessionId: number; filter?: string }) =>
        showConfigurationCommand({ sessionManager, sysadminStorage }, item),
    ),

    vscode.commands.registerCommand('gemstone.rowanFindClassPackage', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const editor = vscode.window.activeTextEditor;
      const selected =
        editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection).trim() : '';
      const className =
        selected ||
        (await vscode.window.showInputBox({
          prompt: 'Class name to locate in Rowan',
          placeHolder: 'e.g. STONReader',
        }));
      if (!className) return;

      const owners = queries.findRowanClassOwners(session, className);
      const parts = [
        ...owners.defined.map((o) => `defined in ${o.project} / ${o.package}`),
        ...owners.extended.map((o) => `extended by ${o.project} / ${o.package}`),
      ];
      if (parts.length === 0) {
        vscode.window.showInformationMessage(`"${className}" is not in any loaded Rowan package.`);
      } else {
        vscode.window.showInformationMessage(`${className}: ${parts.join('; ')}`);
      }
    }),

    vscode.commands.registerCommand('gemstone.searchRowanClasses', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      let classes: queries.RowanClassLocation[];
      try {
        classes = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Loading Rowan classes…',
            cancellable: false,
          },
          () => Promise.resolve(queries.listAllRowanClasses(session)),
        );
      } catch (e: unknown) {
        vscode.window.showErrorMessage(
          `Failed to load Rowan classes: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
      if (classes.length === 0) {
        vscode.window.showInformationMessage('No Rowan classes found (is Rowan installed?).');
        return;
      }

      const picked = await vscode.window.showQuickPick(
        classes.map((c) => ({ label: c.name, description: `${c.project} / ${c.package}`, cls: c })),
        { placeHolder: 'Search Rowan classes…', matchOnDescription: true },
      );
      if (!picked) return;

      // Reveal the class's source in the System Browser (opens one if needed).
      SystemBrowser.navigateBeside(session, {
        dictName: picked.cls.symbolDict,
        className: picked.cls.name,
        isMeta: false,
        selector: '',
        category: '',
        environmentId: 0,
      });
    }),

    vscode.commands.registerCommand('gemstone.loadRowanProject', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const folder = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Load Project',
        title: 'Select a Rowan project directory to load',
      });
      if (!folder || folder.length === 0) return;

      await loadRowanFromDirectory(session, folder[0].fsPath, () => {
        rowanProvider.refresh();
        refreshRowanProjectView();
      });
      void vscode.commands.executeCommand('gemstone.rowanRefreshView');
    }),

    vscode.commands.registerCommand('gemstone.loadRowanProjectFromGit', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const raw = (
        await vscode.window.showInputBox({
          prompt: 'Git repository URL of the Rowan project',
          placeHolder: 'https://github.com/owner/repo.git',
          ignoreFocusOut: true,
          validateInput: validateRowanGitUrl,
        })
      )?.trim();
      if (!raw) return;
      const url = normalizeGitUrl(raw);

      // Clone into the open workspace folder.
      const dest = rowanWorkspaceDest(deriveRepoName(url));
      if (!dest) return;
      if (!fs.existsSync(dest)) {
        try {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Cloning ${url}…`,
              cancellable: false,
            },
            () => cloneGitRepo(url, dest),
          );
        } catch (e: unknown) {
          vscode.window.showErrorMessage(
            `git clone failed: ${e instanceof Error ? e.message : String(e)}`,
          );
          return;
        }
      }

      await loadRowanFromDirectory(session, dest, () => {
        rowanProvider.refresh();
        refreshRowanProjectView();
      });
      void vscode.commands.executeCommand('gemstone.rowanRefreshView');
    }),

    vscode.commands.registerCommand(
      'gemstone.unloadRowanProject',
      async (nameArg?: string | RowanLoadedProjectItem) => {
        const session = await sessionManager.resolveSession();
        if (!session) return;

        // Invoked from the palette (no arg → pick), programmatically (string), or
        // the Rowan view's context menu (tree item).
        let projectName = typeof nameArg === 'string' ? nameArg : nameArg?.project.name;
        if (!projectName) {
          const projects = queries.listRowanProjects(session).projects;
          projectName = await vscode.window.showQuickPick(
            projects.map((p) => p.name),
            { placeHolder: 'Unload which Rowan project?' },
          );
        }
        if (!projectName) return;

        const confirm = await vscode.window.showWarningMessage(
          `Unload Rowan project "${projectName}"?`,
          {
            modal: true,
            detail:
              'This removes its classes and methods from the image. The on-disk source is left untouched.',
          },
          'Unload',
        );
        if (confirm !== 'Unload') return;

        // Unloads as the user who asked, for the same reason loading does:
        // Rowan's registry is per-user, so a privileged session would be
        // unloading from a registry this project was never in.
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Unloading ${projectName}…`,
            cancellable: false,
          },
          () => Promise.resolve(queries.unloadRowanProject(session, projectName)),
        );

        if (!result.success) {
          vscode.window.showErrorMessage(`Unload of "${projectName}" failed: ${result.detail}`);
          return;
        }
        vscode.window.showInformationMessage(`Rowan project "${projectName}" unloaded.`);
        void vscode.commands.executeCommand('gemstone.rowanRefreshView');
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.sessionLogout',
      async (item?: GemStoneSessionItem) => {
        const session = item ? item.activeSession : sessionManager.getSelectedSession();
        if (!session) {
          vscode.window.showInformationMessage('No GemStone session to log out of.');
          return;
        }
        if (!(await logOutAsking(session, sessionManager, (s) => queries.sessionNeedsCommit(s)))) {
          return;
        }
        // Its panels, breakpoints and gemstone:// tabs go on the session's
        // removal: see registerSessionTeardown and the stale-tab reaper.
        // Keep the class mirror on disk: it's keyed by connection target and is
        // re-synced incrementally on the next login, which is far cheaper than
        // rebuilding it from scratch (especially for large, remote images).
        treeProvider.refresh();
        vscode.window.showInformationMessage(`Session ${session.id}: Logged out.`);
      },
    ),

    vscode.commands.registerCommand('gemstone.sessionPing', async (item?: GemStoneSessionItem) => {
      const session = item ? item.activeSession : sessionManager.getSelectedSession();
      if (!session) {
        vscode.window.showInformationMessage('No GemStone session to ping.');
        return;
      }
      try {
        const { success, err } = sessionManager.ping(session.id);
        if (success) {
          vscode.window.showInformationMessage(`Session ${session.id} is active and responsive.`);
        } else {
          vscode.window.showErrorMessage(
            `Session ${session.id}: Ping failed — ${explainGciError(err) || `error ${err.number}`}`,
          );
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        vscode.window.showErrorMessage(`Ping failed: ${msg}`);
      }
    }),

    vscode.commands.registerCommand(
      'gemstone.selectSession',
      async (item?: GemStoneSessionItem) => {
        if (item) {
          sessionManager.selectSession(item.activeSession.id);
        } else {
          await chooseActiveSession(sessionManager);
        }
        treeProvider.refresh();
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.exportClasses',
      async (item?: GemStoneSessionItem) => {
        const session = item ? item.activeSession : await sessionManager.resolveSession();
        if (!session) return;
        await exportManager.exportSession(session);
      },
    ),

    vscode.commands.registerCommand('gemstone.refreshBrowser', () =>
      dropStoneCaches({ symbolProvider, completionProvider, exportManager, sessionManager }),
    ),

    vscode.commands.registerCommand('gemstone.refreshTests', () => {
      sunitTestController.refresh();
    }),

    // Read a Topaz `.gs` file on this machine back into the session (issue #539).
    // The palette entry picks the file; the resource entry (gemstone.fileInFile, below)
    // takes the one(s) already selected in VS Code's Explorer, the one an open editor
    // names from its title bar or context menu, or the one whose "File In to GemStone"
    // lens was clicked (gemstoneCodeLensProvider).
    // Also the ⤓ on a session row in Logins & Sessions, and the one on the GemStone
    // Explorer's Dictionaries pane (gemstone.explorer.fileIn): both already name a
    // session, so they file straight into it instead of asking. From the palette
    // (no row) the usual "which session?" applies.
    vscode.commands.registerCommand('gemstone.fileIn', async (item?: GemStoneSessionItem) => {
      await fileInCommand(sessionManager, context.globalState, item?.activeSession);
    }),

    vscode.commands.registerCommand(
      'gemstone.fileInFile',
      async (uri?: vscode.Uri, selected?: vscode.Uri[]) => {
        // VS Code hands an Explorer context command the clicked resource AND the whole
        // selection; the editor title bar, the editor context menu and the code lens
        // each pass a single resource. Every route this command is wired to therefore
        // arrives with a URI — the manifest keeps it out of the Command Palette
        // (`"when": "false"`), since there it would have no file to act on. The
        // active-editor fallback and the warning below are defence for a call from
        // somewhere else — a user keybinding, or another extension's
        // `executeCommand` — not for a palette entry.
        const active = vscode.window.activeTextEditor?.document.uri;
        const uris =
          selected && selected.length > 0
            ? selected
            : uri
              ? [uri]
              : active?.scheme === 'file'
                ? [active]
                : [];
        if (uris.length === 0) {
          void vscode.window.showWarningMessage('Open or select a .gs file to file in.');
          return;
        }
        await fileInUris(sessionManager, uris, context.globalState);
      },
    ),

    vscode.commands.registerCommand('gemstone.displayIt', async () => {
      await codeExecutor.displayIt();
    }),

    vscode.commands.registerCommand('gemstone.executeIt', async () => {
      await codeExecutor.executeIt();
    }),

    vscode.commands.registerCommand('gemstone.debugIt', async () => {
      await codeExecutor.debugIt();
    }),

    // Some expressions never return — a web server's listen loop, say — so they
    // can't run on this session without wedging it. Give them a gem of their own.
    vscode.commands.registerCommand('gemstone.runInNewGem', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showErrorMessage('No active text editor.');
        return;
      }
      const selection = editor.selection.isEmpty
        ? editor.document.lineAt(editor.selection.active.line).range
        : editor.selection;
      const code = editor.document.getText(selection).trim();
      if (!code) {
        vscode.window.showWarningMessage('No code to run.');
        return;
      }

      try {
        if (!queries.canForkGem(session)) {
          vscode.window.showErrorMessage(
            `This database (GemStone ${session.stoneVersion}) cannot start a gem this way — ` +
              'it needs one-time password logins, which arrived in a later release.',
          );
          return;
        }
        const gemSession = queries.forkGemRunning(session, code);
        // Say plainly that it is now unmanaged: nothing lists or stops a gem
        // started this way, so the id is all the user has to go on.
        vscode.window.showInformationMessage(
          `Running in gem session ${gemSession}. It keeps running until the database stops — Jasper cannot stop it for you yet.`,
        );
      } catch (e: unknown) {
        vscode.window.showErrorMessage(
          `Could not start a gem: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }),

    vscode.commands.registerCommand('gemstone.copyDisplayItResult', () => {
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
      codeExecutor.copyLastResult();
    }),

    vscode.commands.registerCommand('gemstone.outputDisplayItResult', () => {
      codeExecutor.outputLastResult();
    }),

    vscode.commands.registerCommand('gemstone.dismissDisplayResult', () => {
      codeExecutor.dismissDisplayResult();
    }),

    vscode.commands.registerCommand('gemstone.expandDisplayResultInPlace', () => {
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
      codeExecutor.expandResultInPlace();
    }),

    vscode.commands.registerCommand('gemstone.inspectIt', async () => {
      await codeExecutor.inspectIt();
    }),

    // The palette shows only the switch to the Inspector you are not on (see
    // the `when` clauses in package.json); the plain toggle is for keybindings.
    vscode.commands.registerCommand('gemstone.switchInspector', toggleInspector),
    vscode.commands.registerCommand('gemstone.switchToEnhancedInspector', () =>
      chooseInspector('auto'),
    ),
    vscode.commands.registerCommand('gemstone.switchToBasicInspector', () =>
      chooseInspector('basic'),
    ),

    vscode.commands.registerCommand('gemstone.showTranscript', () => {
      showTranscript();
    }),

    // Offered on a row in the Testing view. A plain click there deliberately does
    // not move the Explorer (the two navigations are independent, and the activity
    // bar shows one container at a time, so a click that took the sidebar would
    // have to be clicked back before the next test), so this is how you ask for
    // it — and asking brings the Explorer's container up as well as cascading its
    // panes, the mirror of revealInTestExplorer focusing the Testing view first.
    vscode.commands.registerCommand(
      'gemstone.revealTestInExplorer',
      async (item?: { uri?: vscode.Uri }) => {
        if (item?.uri) await explorer.revealDocument(item.uri);
      },
    ),

    // Offered from menus rather than as a button, so it takes no room from the rows
    // it is about. Two stores hold outcomes and both have to go: ours, which paints
    // the Explorer rows, and VS Code's own run history, which paints the Testing
    // view — clearing only ours leaves the tester still showing the old verdicts.
    // Shift+Enter in GemStone Search, and anywhere else that knows a class/selector
    // but not a test item. Says so when the Testing view has nothing for it, rather
    // than appearing to do nothing.
    vscode.commands.registerCommand(
      'gemstone.revealTestInTestingView',
      async (dictName: string, className: string, selector?: string) => {
        if (!(await sunitTestController.revealInTestExplorer(dictName, className, selector))) {
          void vscode.window.showInformationMessage(
            `The Testing view has no test for ${className}${selector ? `>>${selector}` : ''}.`,
          );
        }
      },
    ),

    // The ■ that replaces a row's ▶ while its test is running. Stops the run the
    // way the progress toast's Cancel does.
    vscode.commands.registerCommand('gemstone.explorer.stopTest', () => {
      if (!sunitTestController.cancelActiveRun()) {
        void vscode.window.showInformationMessage('No GemStone test run to stop.');
      }
    }),

    vscode.commands.registerCommand('gemstone.clearTestResults', async () => {
      sunitTestController.clearResults();
      try {
        await vscode.commands.executeCommand('testing.clearTestResults');
      } catch {
        // A built-in command id we don't own. If a VS Code release renames it, the
        // Explorer icons still clear rather than the whole command failing.
      }
    }),

    vscode.commands.registerCommand(
      'gemstone.runSunitClass',
      async (args: { dictName: string; className: string }) => {
        await sunitTestController.runClassByName(args.dictName, args.className);
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.runSunitClasses',
      async (dictName: string, classNames: string[]) => {
        await sunitTestController.runClassesByName(dictName, classNames);
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.runSunitMethods',
      async (dictName: string, className: string, selectors: string[]) => {
        await sunitTestController.runTestsByName(dictName, className, selectors);
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.runSunitMethodCategory',
      async (dictName: string, className: string, category: string) => {
        await sunitTestController.runMethodCategoryByName(dictName, className, category);
      },
    ),

    GlobalsBrowser.registerCommands({
      reveal: revealInspect,
      inspect: (session, code, label) => codeExecutor.inspectExpressionIn(session, code, label),
    }),
    vscode.commands.registerCommand('gemstone.explorer.inspect', (node?: unknown) => {
      const found = explorer.inspectTargetFor(node);
      if (!found) return;
      const { session, target } = found;
      void codeExecutor.inspectExpressionIn(session, target.code, target.label);
    }),

    vscode.commands.registerCommand(
      'gemstone.sendersOfSelector',
      async (args: { selector: string; sessionId: number }) => {
        const session = sessionManager.getSession(args.sessionId);
        if (!session) return;
        const maxEnv = vscode.workspace
          .getConfiguration('gemstone')
          .get<number>('maxEnvironment', 0);
        const all: queries.MethodSearchResult[] = [];
        for (let env = 0; env <= maxEnv; env++) {
          all.push(...queries.sendersOf(session, args.selector, env));
        }
        const results = dedupeMethodResults(all);
        await showMethodResults(session, results, `Senders of #${args.selector}`);
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.implementorsOfSelector',
      async (args: { selector: string; sessionId: number }) => {
        const session = sessionManager.getSession(args.sessionId);
        if (!session) return;
        const maxEnv = vscode.workspace
          .getConfiguration('gemstone')
          .get<number>('maxEnvironment', 0);
        const all: queries.MethodSearchResult[] = [];
        for (let env = 0; env <= maxEnv; env++) {
          all.push(...queries.implementorsOf(session, args.selector, env));
        }
        const results = dedupeMethodResults(all);
        await showMethodResults(session, results, `Implementors of #${args.selector}`);
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.hierarchyImplementorsOf',
      async (args: {
        selector: string;
        className: string;
        dictIndex: number;
        isMeta: boolean;
        direction: 'up' | 'down';
        sessionId: number;
      }) => {
        const session = sessionManager.getSession(args.sessionId);
        if (!session) return;
        const maxEnv = vscode.workspace
          .getConfiguration('gemstone')
          .get<number>('maxEnvironment', 0);
        const all: queries.MethodSearchResult[] = [];
        for (let env = 0; env <= maxEnv; env++) {
          all.push(
            ...queries.hierarchyImplementorsOf(
              session,
              args.dictIndex,
              args.className,
              args.selector,
              args.isMeta,
              args.direction,
              env,
            ),
          );
        }
        const results = dedupeMethodResults(all);
        const side = args.isMeta ? ' class' : '';
        const title =
          args.direction === 'up'
            ? `${args.className}${side} >> #${args.selector} — superclass implementors`
            : `${args.className}${side} >> #${args.selector} — subclass overrides`;
        await showMethodResults(session, results, title);
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.browseReferences',
      async (args: { objectName: string; sessionId: number }) => {
        const session = sessionManager.getSession(args.sessionId);
        if (!session) return;
        const maxEnv = vscode.workspace
          .getConfiguration('gemstone')
          .get<number>('maxEnvironment', 0);
        const all: queries.MethodSearchResult[] = [];
        for (let env = 0; env <= maxEnv; env++) {
          all.push(...queries.referencesToObject(session, args.objectName, env));
        }
        const results = dedupeMethodResults(all);
        await showMethodResults(session, results, `References to ${args.objectName}`);
      },
    ),

    vscode.commands.registerCommand('gemstone.searchMethods', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const term = await vscode.window.showInputBox({
        prompt: 'Search method source code',
        placeHolder: 'Enter search term',
      });
      if (!term) return;

      await vscode.commands.executeCommand('gemstone.searchMethodsFor', {
        term,
        sessionId: session.id,
      });
    }),

    // Search method source for a term in a specific session (no prompt). Used by
    // the browser's "Browse Methods Containing…" context command, which supplies
    // the term; gemstone.searchMethods prompts and then delegates here.
    vscode.commands.registerCommand(
      'gemstone.searchMethodsFor',
      async (args: { term: string; sessionId: number }) => {
        const session = sessionManager.getSession(args.sessionId);
        if (!session) return;

        let results: queries.MethodSearchResult[];
        try {
          const search = queries.searchMethodSourceAsync(
            session,
            args.term,
            true,
            'substring',
            `GemStone: Searching methods for "${args.term}"…`,
          );
          // From the start: the notification only shows once a search runs past ~2s.
          vscode.window.setStatusBarMessage(
            `$(${SYMBOLS.statusWorking.icon}) Searching methods for "${args.term}"…`,
            search,
          );
          results = await search;
        } catch (e: unknown) {
          if (e instanceof NbCancelledError) return;
          // The busy notice has already said what holds the session.
          if (
            e instanceof queries.BrowserQueryError &&
            e.gciErrorNumber === GCI_ERR_OP_IN_PROGRESS
          ) {
            return;
          }
          const msg = e instanceof Error ? e.message : String(e);
          vscode.window.showErrorMessage(`Search failed: ${msg}`);
          return;
        }

        await showMethodResults(session, results, `Methods containing "${args.term}"`);
      },
    ),

    vscode.commands.registerCommand('gemstone.sendersOf', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const selector = await resolveSelector();
      if (!selector) return;

      const maxEnv = vscode.workspace.getConfiguration('gemstone').get<number>('maxEnvironment', 0);

      let results: queries.MethodSearchResult[];
      try {
        results = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Finding senders of #${selector}...`,
            cancellable: false,
          },
          () => {
            const all: queries.MethodSearchResult[] = [];
            for (let env = 0; env <= maxEnv; env++) {
              all.push(...queries.sendersOf(session, selector, env));
            }
            return Promise.resolve(dedupeMethodResults(all));
          },
        );
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        vscode.window.showErrorMessage(`Senders search failed: ${msg}`);
        return;
      }

      await showMethodResults(session, results, `Senders of #${selector}`);
    }),

    vscode.commands.registerCommand('gemstone.implementorsOf', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const selector = await resolveSelector();
      if (!selector) return;

      const maxEnv = vscode.workspace.getConfiguration('gemstone').get<number>('maxEnvironment', 0);

      let results: queries.MethodSearchResult[];
      try {
        results = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Finding implementors of #${selector}...`,
            cancellable: false,
          },
          () => {
            const all: queries.MethodSearchResult[] = [];
            for (let env = 0; env <= maxEnv; env++) {
              all.push(...queries.implementorsOf(session, selector, env));
            }
            return Promise.resolve(dedupeMethodResults(all));
          },
        );
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        vscode.window.showErrorMessage(`Implementors search failed: ${msg}`);
        return;
      }

      await showMethodResults(session, results, `Implementors of #${selector}`);
    }),

    vscode.commands.registerCommand('gemstone.classHierarchy', () =>
      showClassHierarchy(sessionManager),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.toggleAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) breakpointManager.toggleAtCursor(editor);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.enableAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) breakpointManager.setEnabledAtCursor(editor, true);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.disableAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) breakpointManager.setEnabledAtCursor(editor, false);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.clearMethod', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) breakpointManager.clearMethodBreakpoints(editor);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.showLogpointOutput', () =>
      showLogpointChannel(),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.editConditionAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) void breakpointManager.editConditionAtCursor(editor);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.editTriggerAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) void breakpointManager.editTriggerAtCursor(editor);
    }),

    // A line in the gutter menu, under VS Code's own Add Triggered Breakpoint,
    // which no extension can change or hide: it says that item does nothing here.
    vscode.commands.registerCommand('gemstone.breakpoints.triggeredNotSupported', () => {
      vscode.window.showInformationMessage(
        "VS Code's Add Triggered Breakpoint, and Wait for Breakpoint in Edit Breakpoint, " +
          "don't work in Jasper yet: the breakpoint stops every time. To make a " +
          'breakpoint wait for another one, use the Break Only After… icon on its row in the GemStone ' +
          "Breakpoints view, or Edit Breakpoint Trigger at Cursor in the editor's right-click menu.",
      );
    }),

    // The step-point commands take their target from the click that fired them —
    // an inlay hint number or a hover link — rather than from the caret, so they
    // act on the step point the developer actually pointed at.
    vscode.commands.registerCommand(
      'gemstone.breakpoints.toggleAtStepPoint',
      (arg: { uri: string; stepPoint: number }) =>
        breakpointManager.toggleAtStepPoint(vscode.Uri.parse(arg.uri), arg.stepPoint),
    ),

    vscode.commands.registerCommand(
      'gemstone.breakpoints.enableAtStepPoint',
      (arg: { uri: string; stepPoint: number }) =>
        breakpointManager.setEnabledAtStepPoint(vscode.Uri.parse(arg.uri), arg.stepPoint, true),
    ),

    vscode.commands.registerCommand(
      'gemstone.breakpoints.disableAtStepPoint',
      (arg: { uri: string; stepPoint: number }) =>
        breakpointManager.setEnabledAtStepPoint(vscode.Uri.parse(arg.uri), arg.stepPoint, false),
    ),

    vscode.commands.registerCommand(
      'gemstone.breakpoints.clearAtStepPoint',
      (arg: { uri: string; stepPoint: number }) =>
        breakpointManager.clearAtStepPoint(vscode.Uri.parse(arg.uri), arg.stepPoint),
    ),

    vscode.commands.registerCommand(
      'gemstone.breakpoints.editConditionAtStepPoint',
      (arg: { uri: string; stepPoint: number }) =>
        breakpointManager.editConditionAtStepPoint(vscode.Uri.parse(arg.uri), arg.stepPoint),
    ),

    vscode.commands.registerCommand(
      'gemstone.breakpoints.editTriggerAtStepPoint',
      (arg: { uri: string; stepPoint: number }) =>
        breakpointManager.editTriggerAtStepPoint(vscode.Uri.parse(arg.uri), arg.stepPoint),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.enableAll', () =>
      breakpointManager.setAllEnabled(true),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.disableAll', () =>
      breakpointManager.setAllEnabled(false),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.removeAll', () =>
      breakpointManager.removeAll(),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.refresh', () => breakpointTree.refresh()),

    vscode.commands.registerCommand('gemstone.breakpoints.toggleStepPoints', () =>
      stepPointHints.toggle(),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.reveal', (node?: BreakpointNode) =>
      revealBreakpoint(sessionManager, breakpointManager, node),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.editCondition', (node?: BreakpointNode) =>
      editBreakpointCondition(sessionManager, breakpointManager, node),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.editTrigger', (node?: BreakpointNode) =>
      editBreakpointTrigger(sessionManager, breakpointManager, node),
    ),

    vscode.commands.registerCommand('gemstone.breakpoints.remove', (node?: BreakpointNode) => {
      if (node?.kind === 'breakpoint') breakpointManager.removeStoneBreakpoint(node.bp);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.enable', (node?: BreakpointNode) => {
      if (node?.kind === 'breakpoint')
        breakpointManager.setEnabledForStoneBreakpoint(node.bp, true);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.disable', (node?: BreakpointNode) => {
      if (node?.kind === 'breakpoint')
        breakpointManager.setEnabledForStoneBreakpoint(node.bp, false);
    }),

    vscode.commands.registerCommand('gemstone.breakpoints.clearClass', (node?: BreakpointNode) => {
      if (node?.kind !== 'class') return;
      for (const bp of node.breakpoints) breakpointManager.removeStoneBreakpoint(bp);
    }),

    vscode.commands.registerCommand('gemstone.findClass', async () => {
      const session = await sessionManager.resolveSession();
      if (!session) return;

      const picked = await pickClass(session);
      if (!picked) return;

      if (
        !SystemBrowser.navigateToClass(
          session.id,
          picked.entry.dictName,
          picked.entry.className,
          picked.entry.dictIndex,
        )
      ) {
        // ?dict=<index> scopes the definition to the exact dictionary the entry
        // came from, so aliases sharing a key (or dictionaries sharing a name)
        // resolve to the class the user picked.
        const uri = vscode.Uri.parse(
          `gemstone://${session.id}` +
            `/${encodeURIComponent(picked.entry.dictName)}` +
            `/${encodeURIComponent(picked.entry.className)}` +
            `/definition?dict=${picked.entry.dictIndex}`,
        );
        vscode.commands.executeCommand('gemstone.openDocument', uri);
      }
    }),

    (omniSearch = registerOmniSearch(sessionManager, context)),
    vscode.commands.registerCommand('gemstone.findMethodInClass', () =>
      findMethodInClass(sessionManager),
    ),
  );

  // ── SysAdmin ──────────────────────────────────────────────
  // WSL detection runs asynchronously so it never blocks activation and so a
  // cold-start WSL2 VM (not yet running when VS Code launches) doesn't produce
  // a false negative that sticks for the whole session. If WSL is installed
  // but the first probe reports unavailable, we wait briefly and retry once
  // before concluding WSL is unusable. When it is not installed at all there is
  // no VM to wait for (see wslInstall.ts for how that is checked without
  // opening WSL's install prompt). Refresh in the Databases & Versions panel
  // looks again — giving the user a recovery path without reloading. Not on window focus: on a machine that
  // never installs WSL, that would launch `wsl --status` on every alt-tab.
  if (isWindows()) {
    vscode.commands.executeCommand('setContext', 'gemstone.isWindows', true);
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
    (async () => {
      let wslInfo = await getWslInfoAsync();
      if (!wslInfo.available && (await isWslInstalledAsync())) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        invalidateWslCache();
        wslInfo = await getWslInfoAsync();
      }
      vscode.commands.executeCommand('setContext', 'gemstone.wslAvailable', wslInfo.available);
      if (wslInfo.available) {
        // Allow the extension host to access the WSL filesystem via \\wsl$\... UNC
        // paths. VS Code blocks unknown UNC hosts by default; the Node-side
        // allowlist is read at extension-host startup, so when we add a host we
        // must prompt the user to reload the window before any fs operation on
        // \\wsl$\... will succeed.
        const secConfig = vscode.workspace.getConfiguration('security');
        const allowedHosts = secConfig.get<string[]>('allowedUNCHosts', []);
        const toAdd = ['wsl$', 'wsl.localhost'].filter((h) => !allowedHosts.includes(h));
        if (toAdd.length > 0) {
          await secConfig.update(
            'allowedUNCHosts',
            [...allowedHosts, ...toAdd],
            vscode.ConfigurationTarget.Global,
          );
          const choice = await vscode.window.showWarningMessage(
            'GemStone added the WSL filesystem to security.allowedUNCHosts. Reload the window to enable access to \\\\wsl$\\... paths.',
            'Reload Window',
          );
          if (choice === 'Reload Window') {
            vscode.commands.executeCommand('workbench.action.reloadWindow');
          }
        }
      } else {
        const choice = await vscode.window.showWarningMessage(
          'GemStone system administration features require Windows Subsystem for Linux (WSL2). ' +
            'Install WSL with: wsl --install',
          'Learn More',
        );
        if (choice === 'Learn More') {
          vscode.env.openExternal(
            vscode.Uri.parse('https://learn.microsoft.com/en-us/windows/wsl/install'),
          );
        }
      }
    })();
  }

  const processManager = new ProcessManager(sysadminStorage);
  const inspectorTerminal: { terminal: vscode.Terminal | undefined } = { terminal: undefined };
  context.subscriptions.push(
    vscode.window.onDidCloseTerminal((closed) => {
      if (inspectorTerminal.terminal === closed) {
        inspectorTerminal.terminal = undefined;
      }
    }),
  );

  // A repository scan (Show References, Show Path to Root, a graph's class click) aborts the
  // session itself, so Jasper's views need the same refresh as after an Abort.
  const afterReferenceScan = (session: ActiveSession): Promise<void> =>
    refreshIfScanMoved(queries.queuedNbQueryExecutorUsing(session), () =>
      refreshAfterViewReplaced(session),
    );
  // Set once the Jasper Assistant exists (jasper.mcp.enabled): a chart's Edit Prompt puts the
  // prompt in its box, and its Ask about this asks there.
  let draftAssistantPrompt: ((prompt: string) => void) | undefined;
  // Set with it: what answers the questions asked in a diagram's Ask pop-up.
  let quickAsk: QuickAsk | undefined;
  // The graphs Show References and Show Path to Root open from the Inspectors, with or without
  // the Assistant; the Assistant opens its charts here too.
  const charts = new ChartPanels({
    openRow: (row) => omniSearch.openAnswerRow(row),
    openWorkspace: (name, code, prompt) =>
      openCodeWorkspace(
        name,
        `"Profiled by the Jasper Assistant: ${name}"\n${promptComment(prompt)}\n${code.trim()}\n`,
      ),
    editPrompt: (prompt) => draftAssistantPrompt?.(prompt),
    canAsk: () => draftAssistantPrompt !== undefined,
    quickAsk: () => quickAsk,
    store: context.globalState,
    showStep: (title, index) => omniSearch.showAnswerRow(title, index),
    measure: async (sessionId, methods) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) throw new Error('the session that graph came from has logged out');
      return await readMethodMeasures(classDiagramExecutor(session), methods);
    },
    openProposal: async (title, className) => {
      if (!(await proposalPanels?.showClass(title, className))) {
        throw new Error(`"${title}" is no longer held. Ask the assistant to propose it again.`);
      }
    },
    inspect: async (sessionId, what, label) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) throw new Error('The session that graph came from has logged out.');
      await inspectFromGraph(
        {
          executor: scanExecutor,
          afterScan: afterReferenceScan,
          inspect: revealOrInspect,
          reveal: revealInspectorOn,
        },
        session,
        what,
        label,
      );
    },
  });
  omniSearch.onAnswerRowPicked((title, index) => charts.lightStep(title, index));
  const cardSession = (sessionId: number) => {
    const session = sessionManager.getSession(sessionId);
    if (!session) throw new Error('The session these cards came from has logged out.');
    return session;
  };
  const cardPanels = new CardPanels({
    openMethod: (sessionId, method) =>
      omniSearch.openAnswerRow(
        { cells: [], opens: { kind: 'method', method } },
        cardSession(sessionId).id,
      ),
    implementors: (sessionId, selector, near) =>
      implementorsNear(methodCardsExecutor(cardSession(sessionId)), selector, near),
    readCard: (sessionId, method) => readCard(methodCardsExecutor(cardSession(sessionId)), method),
    quickAsk: () => quickAsk,
  });
  setReferenceScanRunner((session, scan, oop, label) =>
    showReferenceScan(
      {
        executor: scanExecutor,
        isImmediate: (s, target) => s.GciTsOopIsSpecial(target),
        commit: (s) => commitSession(s),
        abort: (s) => abortSession(s, { uncommittedAlreadyConfirmed: true }),
        describe: async (s, target) => {
          const header = await fetchObjectHeaderAsync(
            queries.queuedNbQueryExecutorUsing(s),
            target,
          );
          const print = header?.printString ?? '';
          return {
            className: header?.className ?? '',
            printString:
              print.length > INSPECTED_PRINT_LIMIT
                ? `${print.slice(0, INSPECTED_PRINT_LIMIT)}...`
                : print,
          };
        },
        show: (chart, s, subject) => charts.show(chart, loginLabel(s.login), undefined, subject),
        afterScan: afterReferenceScan,
      },
      session,
      scan,
      oop,
      label,
    ),
  );
  context.subscriptions.push({ dispose: () => setReferenceScanRunner(undefined) });

  // ── Claude Code & Claude Desktop MCP integration ─────────────────────────
  // Jasper exposes a single global MCP server at a fixed socket path. The
  // server name (`gemstone`) and socket path are written into each client's
  // user-scope config on every activation — the configs always point at the
  // same well-known socket, regardless of which Jasper window owns it.
  //
  // The whole surface is off when `jasper.mcp.enabled` is false: no socket is
  // claimed, no HTTPS listener starts, no client config is written, and the MCP
  // commands are not registered. The setting is read once here, so changing it
  // takes effect on the next window reload — matching how a claimed socket
  // behaves anyway (it stays bound for the rest of the VS Code run).
  //
  // Ownership of the live socket (and the HTTPS port) is claimed eagerly at
  // activation — see tryClaimMcpOwnership below for why it cannot wait for a
  // login.
  //
  // Once claimed, the socket stays bound for the rest of this VS Code run,
  // even if the user logs out. That keeps Claude Code's MCP connection alive
  // across logout/login cycles — tools just return "no session selected"
  // during the gap and resume working when the user logs back in. The one
  // thing that releases it is Stop MCP, which exists because a socket held by
  // one window cannot be taken by another.
  //
  // Claude Code:    user-scope `mcpServers.jasper` in `~/.claude.json`.
  // Claude Desktop: `mcpServers.jasper` in `claude_desktop_config.json`.
  const mcpEnabled = readMcpSetting<boolean>('enabled', true);
  // Gates the MCP commands that would fail — Claim, Stop, the copy pair, the
  // cert install and the inspector — which are registered only when the
  // setting is on. Show MCP Server is deliberately not gated on it: with MCP
  // off, that tab is the thing that says so.
  void vscode.commands.executeCommand('setContext', 'jasper.mcpAvailable', mcpEnabled);
  context.subscriptions.push(
    AssistantPanel.registerSerializer(),
    AssistantPanel.loadConversation(context.workspaceState),
  );
  if (mcpEnabled) {
    // Only labels this window for the others; without a folder the sidecar
    // records NO_WORKSPACE_RECORDED.
    const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    // The regex search is not held: the model needs its count, or its error, to answer.
    const heldDisplay = new HeldDisplay(
      (message) => void vscode.window.showWarningMessage(message),
    );
    // Showing an answer again from its chat card, after it is answered, keeps its question.
    let reshownQuestion: string | undefined;
    omniSearch.setQuestionSource(() => heldDisplay.question ?? reshownQuestion);
    const answers = new AnswerStore();
    draftAssistantPrompt = (prompt) => AssistantPanel.draft(assistantDeps(), prompt);
    // Asked once, as the chat does; again after an answer that ran out of time.
    let quickShell: Promise<LoginShellAnswer> | undefined;
    quickAsk = new QuickAsk({
      findClaude: async () => {
        const { found, shellTimedOut } = await locateClaudeWith(
          () => (quickShell ??= askLoginShell()),
        );
        if (shellTimedOut) quickShell = undefined;
        return found;
      },
      proxyScriptPath: proxyScriptPath(context.extensionPath),
      socketPath: () => assistantDeps().socketPath(),
    });
    setQuickAsk(quickAsk);
    context.subscriptions.push(quickAsk);
    context.subscriptions.push(registerEditorAsk(() => quickAsk));
    context.subscriptions.push(AssistantPanel.reviveWith(() => assistantDeps()));
    // A proposal's changes were read from one session, and are applied to that one alone.
    const proposalSession = (sessionId: number) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) throw new Error(proposalSessionGone(sessionId));
      return session;
    };
    const proposals = new ProposalPanels({
      // One undo entry, and one auto-commit at the end: committed save by save, a reshaped
      // class would be committed before the methods copied onto its new version.
      applyAsOne: async (sessionId, p, label, apply) => {
        const session = proposalSession(sessionId);
        const { result, entry } = await recordAsOne(session.id, label, (collector) =>
          runWithAutoCommitDeferred(session, 'apply', () =>
            apply(proposalApplyDeps(session, collector, p)),
          ),
        );
        return { result, undo: entry };
      },
      reread: async (sessionId, p) => await rereadWhenFree(proposalSession(sessionId), p),
      sessionName: (sessionId) => {
        const session = sessionManager.getSession(sessionId);
        return session && describeSession(session);
      },
      openRow: (row) => omniSearch.openAnswerRow(row),
      listOrder: (inParts) =>
        context.globalState.get(proposalOrderKey(inParts), inParts ? 'byClass' : 'classes'),
      setListOrder: (inParts, order) =>
        void context.globalState.update(proposalOrderKey(inParts), order),
      showDiagram: async (sessionId, p, others) => {
        const session = proposalSession(sessionId);
        const execute = classDiagramExecutor(session);
        const read = await whileFree(
          session,
          async () =>
            await readClassDiagram(execute, {
              classNames: [],
              proposals: await Promise.all(
                [p, ...others].map((each) => rereadProposalNb(execute, each)),
              ),
            }),
        );
        const diagram = connectedTo(read.diagram, proposalClasses(p));
        const chart = answerChart(
          {
            kind: 'classDiagram',
            title: proposalDiagramTitle(p.title),
            subtitle: diagram.links.some((l) => l.kind === 'holds')
              ? undefined
              : 'ask the Assistant for a class diagram to see what each variable holds',
            ...diagram,
          },
          'classDiagram',
        );
        if (chart) charts.show(chart, describeSession(session), answers.promptFor(p.title));
      },
      afterApply: async (sessionId, p, applied) => {
        const session = proposalSession(sessionId);
        await showWhatApplyCreated(
          (code) => queries.executeFetchString(session, code),
          {
            ...mcpUi,
            whenFree: (read) => whileFree(session, read),
            showsResults: () => showsResultsInJasper(context.globalState),
            refreshExplorer: () => void vscode.commands.executeCommand('gemstone.explorer.refresh'),
            revealMovedClass: async (className, dictName, category) => {
              await vscode.commands.executeCommand(
                'gemstone.explorer.revealMovedClass',
                className,
                dictName,
                category,
              );
            },
            revealMethod: async (className, selector, isMeta, dictName) => {
              await vscode.commands.executeCommand(
                'gemstone.explorer.revealMethodByName',
                className,
                selector,
                isMeta,
                dictName,
              );
            },
          },
          p,
          applied,
        );
      },
      openExample: async (sessionId, p) => {
        const session = proposalSession(sessionId);
        await showProposalExample(
          (code) => queries.executeFetchString(session, code),
          {
            showExample: (className, code) => mcpUi.showExample(className, code),
            whenFree: (read) => whileFree(session, read),
          },
          p,
        );
      },
    });
    proposals.register(context);
    const codeHighlights = new CodeHighlights();
    const stepHighlights = (forward: boolean) => () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) codeHighlights.step(editor, forward);
    };
    context.subscriptions.push(
      codeHighlights,
      vscode.languages.registerCodeLensProvider({ scheme: 'gemstone' }, codeHighlights),
      vscode.window.registerFileDecorationProvider(codeHighlights),
      vscode.commands.registerCommand('gemstone.assistantHighlights.next', stepHighlights(true)),
      vscode.commands.registerCommand(
        'gemstone.assistantHighlights.previous',
        stepHighlights(false),
      ),
      vscode.commands.registerCommand('gemstone.assistantHighlights.clear', () => {
        const editor = vscode.window.activeTextEditor;
        if (editor) codeHighlights.clear(editor);
      }),
    );
    const showHighlights = async (data: Extract<AnswerData, { kind: 'highlights' }>) => {
      const session = sessionManager.getSession(data.sessionId);
      if (!session) throw new Error('The session that method was read from has logged out.');
      await codeHighlights.showAnswer(session.id, data, (method) =>
        omniSearch.openAnswerRow({ cells: [], opens: { kind: 'method', method } }),
      );
    };
    const showFrames = (data: Extract<AnswerData, { kind: 'frames' }>) =>
      DebuggerPanel.showMarks(data.sessionId, data.stopId, {
        title: data.title,
        marks: data.frames,
      });
    proposalPanels = proposals;
    // The object is held in the session it came from (objectFromCode.ts), so its OOP is still
    // that object there, and means nothing in any other.
    const openInspected = (data: Extract<AnswerData, { kind: 'object' }>) => {
      const session = sessionManager.getSession(data.sessionId);
      if (!session) throw new Error('The session that object came from has logged out.');
      routeInspect(session, BigInt(data.oop), data.title);
    };
    const openMethodHistoryPanel = async (
      className: string,
      selector: string,
      isMeta: boolean,
      dictName?: string,
    ): Promise<string> => {
      const label = `${className}${isMeta ? ' class' : ''}>>${selector}`;
      const problem = await vscode.commands.executeCommand<string | undefined>(
        'gemstone.explorer.showMethodHistoryForAssistant',
        className,
        selector,
        isMeta,
        dictName,
      );
      if (problem) throw new Error(problem);
      return `Opened the Method History of ${label}.`;
    };
    // Only the tests can be shown again, not an answer's results: the Testing view keeps each
    // test's latest outcome, which may be newer than the answer.
    const revealTestsShown = async (at: {
      dictName: string;
      className: string;
      selector?: string;
    }): Promise<void> => {
      if (!(await sunitTests?.revealInTestExplorer(at.dictName, at.className, at.selector))) {
        throw new Error(`${at.className} is no longer listed in the Test Explorer.`);
      }
    };
    const openConfigurationPanel = async (filter?: string): Promise<void> => {
      const session = sessionManager.getSelectedSession();
      if (!session) throw new Error('Log in to GemStone to see its configuration.');
      await vscode.commands.executeCommand('gemstone.showSessionConfiguration', {
        sessionId: session.id,
        filter,
      });
    };
    const chartSource = () => {
      const session = sessionManager.getSelectedSession();
      return session ? loginLabel(session.login) : '';
    };
    const assistantDeps = (): AssistantPanelDeps => ({
      extensionPath: context.extensionPath,
      socketPath: () => {
        // Listening takes milliseconds; the proxy connects only once claude has started.
        assistantMcpStarted ??= assistantMcpServer.start().catch((err: unknown) => {
          assistantMcpStarted = undefined;
          appendSysadmin(`Jasper Assistant MCP socket failed: ${(err as Error).message}`);
          return false;
        });
        return assistantMcpServer.socketPath;
      },
      proxyScriptPath: proxyScriptPath(context.extensionPath),
      toolSession: () => {
        const session = sessionManager.getSelectedSession();
        return session ? `${loginLabel(session.login)} (id ${session.id})` : undefined;
      },
      memento: context.globalState,
      workspaceMemento: context.workspaceState,
      heldDisplay,
      answers,
      selectAnswerTab: (title) => void omniSearch.selectAnswerTab(title),
      revealChart: (title, format) => {
        if (format === 'changes') return proposals.reveal(title);
        if (format === 'methodCards') return cardPanels.reveal(title);
        const ofProposal = format === 'classDiagram' && answers.get(title)?.kind === 'changes';
        return charts.reveal(ofProposal ? proposalDiagramTitle(title) : title);
      },
      showAnswerAs: async (data, format) => {
        const prompt = answers.promptFor(data.title);
        const panel = data.kind === 'table' ? data.panel : undefined;
        if (format === 'historyPanel' && panel?.kind === 'methodHistory') {
          await openMethodHistoryPanel(
            panel.className,
            panel.selector,
            panel.isMeta,
            panel.dictName,
          );
          return;
        }
        if (format === 'configPanel' && panel?.kind === 'configuration') {
          return await openConfigurationPanel(panel.filter);
        }
        if (format === 'testPanel' && panel?.kind === 'testExplorer') {
          return await revealTestsShown(panel.reveal);
        }
        if (format === 'inspector' && data.kind === 'object') return openInspected(data);
        if (format === 'highlights' && data.kind === 'highlights') {
          return await showHighlights(data);
        }
        if (format === 'frames' && data.kind === 'frames') return showFrames(data);
        if (format === 'methodCards' && data.kind === 'cards') {
          const { kind: _kind, ...shown } = data;
          return cardPanels.show(shown, chartSource());
        }
        if (format === 'changes' && data.kind === 'changes') {
          return proposals.show(
            rereadProposal(
              queries.defaultQueryExecutorUsing(proposalSession(data.sessionId)),
              data,
            ),
            data.sessionId,
          );
        }
        if (format === 'classDiagram' && data.kind === 'changes') {
          return await proposals.drawDiagram(data, data.sessionId);
        }
        const chart = answerChart(data, format);
        if (chart) return charts.show(chart, chartSource(), prompt);
        let chains: ClassChain[] | undefined;
        if (format === 'hierarchy' && !(data.kind === 'classes' && data.chains)) {
          const session = sessionManager.getSelectedSession();
          if (!session) throw new Error('Log in to GemStone to see the hierarchy.');
          const classes = answerClasses(data);
          if (classes.length > HIERARCHY_LIMIT) {
            void vscode.window.showInformationMessage(
              `The hierarchy shows the first ${HIERARCHY_LIMIT} of ${classes.length} classes.`,
            );
          }
          chains = await superclassChains(queries.queuedNbQueryExecutorUsing(session), classes);
        }
        reshownQuestion = prompt;
        try {
          const outcome = await omniSearch.showAnswer(data, format, true, chains);
          if ('error' in outcome) throw new Error(outcome.error);
        } finally {
          reshownQuestion = undefined;
        }
      },
    });
    const whenAnswered = 'when your answer is finished';
    const assistantActs = assistantActions({
      selectedSessionId: () => sessionManager.getSelectedSession()?.id,
      held: heldDisplay,
      whenAnswered,
      run: (command, ...args) => vscode.commands.executeCommand(command, ...args),
      showError: (message) => void vscode.window.showErrorMessage(message),
      peekUndo: (sessionId) => peekUndoEntry(sessionId),
    });
    const mcpUi: McpUiHooks = {
      showRegexSearch: async (pattern) => {
        const outcome = await omniSearch.showRegexSearch(pattern);
        if ('error' in outcome) throw new Error(outcome.error);
        const count = outcome.exact ? `${outcome.shownCount}` : `at least ${outcome.shownCount}`;
        return (
          `Showing ${count} matching methods in the GemStone Search pane.` +
          (outcome.notice ? ` ${outcome.notice}` : '')
        );
      },
      showClassList: async (title, classes, methods, notes) => {
        const capped = classes.length >= CLASSES_FROM_CODE_LIMIT ? ' (the most it shows)' : '';
        const where = `in a new tab of the Assistant Results panel, titled "${title}"`;
        const data: AnswerData = { kind: 'classes', title, classes, methods, notes };
        answers.remember(data, heldDisplay.question);
        return await heldDisplay.show(async () => {
          const outcome = await omniSearch.showAnswer(data);
          if ('error' in outcome) throw new Error(outcome.error);
          return `Showing ${outcome.shownCount} classes${capped} ${where}.`;
        }, `Will show ${classes.length} classes${capped} ${where}, ${whenAnswered}.`);
      },
      showHierarchy: async (title, classes, chains) => {
        const where = `in a new tab of the Assistant Results panel, titled "${title}"`;
        const data: AnswerData = { kind: 'classes', title, classes, chains };
        answers.remember(data, heldDisplay.question);
        return await heldDisplay.show(async () => {
          const outcome = await omniSearch.showAnswer(data);
          if ('error' in outcome) throw new Error(outcome.error);
          return `Showing ${outcome.shownCount} classes in their hierarchy ${where}.`;
        }, `Will show ${classes.length} classes in their hierarchy ${where}, ${whenAnswered}.`);
      },
      showMethodList: async (title, methods, highlight, notes) => {
        const where = `in a new tab of the Assistant Results panel, titled "${title}"`;
        const data: AnswerData = { kind: 'methods', title, methods, highlight, notes };
        answers.remember(data, heldDisplay.question);
        return await heldDisplay.show(async () => {
          const outcome = await omniSearch.showAnswer(data);
          if ('error' in outcome) throw new Error(outcome.error);
          return `Showing ${outcome.shownCount} methods ${where}.`;
        }, `Will show ${methods.length} methods ${where}, ${whenAnswered}.`);
      },
      showTrail: async (title, steps) => {
        const where = `in a new tab of the Assistant Results panel, titled "${title}"`;
        const data: AnswerData = { kind: 'trail', title, steps };
        answers.remember(data, heldDisplay.question);
        return await heldDisplay.show(async () => {
          const outcome = await omniSearch.showAnswer(data);
          if ('error' in outcome) throw new Error(outcome.error);
          return `Showing ${outcome.shownCount} steps ${where}.`;
        }, `Will show ${steps.length} steps ${where}, ${whenAnswered}.`);
      },
      showTable: async (title, columns, rows, chart, layout) => {
        const where = `in a new tab of the Assistant Results panel, titled "${title}"`;
        const data: AnswerData = { kind: 'table', title, columns, rows, chart, ...layout };
        answers.remember(data, heldDisplay.question);
        const drawn = chart ? answerChart(data, defaultFormat(data)) : undefined;
        if (drawn) {
          const inTab = `in an editor tab titled "${title}"`;
          const what =
            chart === 'timeline'
              ? `a timeline of ${rows.length} events`
              : `a ${chart} chart of ${rows.length} rows`;
          return await heldDisplay.show(async () => {
            charts.show(drawn, chartSource(), heldDisplay.question);
            return `Showing ${what} ${inTab}.`;
          }, `Will show ${what} ${inTab}, ${whenAnswered}.`);
        }
        const missing = chart === 'timeline' ? 'times to place' : 'numbers to chart';
        const as = chart ? `as a table, since no column holds ${missing}` : 'as a table';
        return await heldDisplay.show(async () => {
          const outcome = await omniSearch.showAnswer(data, 'table');
          if ('error' in outcome) throw new Error(outcome.error);
          return `Showing ${outcome.shownCount} rows ${as} ${where}.`;
        }, `Will show ${rows.length} rows ${as} ${where}, ${whenAnswered}.`);
      },
      showProfile: async (title, subtitle, profile, code) => {
        const data: AnswerData = { kind: 'profile', title, subtitle, code, ...profile };
        answers.remember(data, heldDisplay.question);
        const inTab = `in an editor tab titled "${title}"`;
        const what = `a flame graph of ${profile.samples} samples (${profile.ms} ms)`;
        return await heldDisplay.show(async () => {
          const chart = answerChart(data, 'flameGraph');
          if (chart) charts.show(chart, chartSource(), heldDisplay.question);
          return `Showing ${what} ${inTab}.`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.`);
      },
      showProposal: async (proposal, sessionId) => {
        const data: AnswerData = { kind: 'changes', sessionId, ...proposal };
        answers.remember(data, heldDisplay.question);
        const n = proposal.changes.length;
        const what = `${n} proposed ${n === 1 ? 'change' : 'changes'}`;
        const inTab = `in an editor tab titled "${proposal.title}", for the user to review and apply`;
        return await heldDisplay.show(async () => {
          proposals.show(proposal, sessionId);
          return `Showing ${what} ${inTab}. Nothing has been compiled.`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}. Nothing has been compiled.`);
      },
      showCodeHighlights: async (title, method, source, highlights, sessionId) => {
        const data: AnswerData = {
          kind: 'highlights',
          title,
          sessionId,
          method,
          source,
          highlights,
        };
        answers.remember(data, heldDisplay.question);
        const name = `${method.className}${method.isMeta ? ' class' : ''}>>${method.selector}`;
        const { what, listed } = highlightsReply(name, highlights);
        return await heldDisplay.show(async () => {
          await showHighlights(data);
          return `Highlighting ${what}:\n${listed}`;
        }, `Will highlight ${what}, ${whenAnswered}:\n${listed}`);
      },
      readDebuggerStack: async (sessionId, stopId, frame) => {
        const session = sessionManager.getSession(sessionId);
        if (!session) throw new Error('That session has logged out.');
        return await DebuggerPanel.readForAssistant(sessionId, assistantCodeExecutor(session), {
          stopId,
          frame,
        });
      },
      markDebuggerFrames: async (title, stopId, marks, sessionId) => {
        const { found, missing } = DebuggerPanel.resolveMarks(sessionId, stopId, marks);
        const notThere = missing.length ? ` Not in the stack: frame ${missing.join(', ')}.` : '';
        if (found.length === 0) return `Nothing was marked.${notThere}`;
        const data: AnswerData = { kind: 'frames', title, sessionId, stopId, frames: found };
        answers.remember(data, heldDisplay.question);
        const what = `${found.length} ${found.length === 1 ? 'frame' : 'frames'} in the Debugger's stack`;
        return await heldDisplay.show(async () => {
          showFrames(data);
          return `Marked ${what}.${notThere}`;
        }, `Will mark ${what}, ${whenAnswered}.${notThere}`);
      },
      showReferences: async (title, found) => {
        const data: AnswerData = { kind: 'references', title, ...found };
        answers.remember(data, heldDisplay.question);
        const n = found.groups.length;
        const what = `a reference graph of the ${n} ${n === 1 ? 'class' : 'classes'} that point at it`;
        const inTab = `in an editor tab titled "${title}"`;
        return await heldDisplay.show(async () => {
          const chart = answerChart(data, 'referenceGraph');
          if (chart) charts.show(chart, chartSource(), heldDisplay.question);
          return `Showing ${what} ${inTab}.`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.`);
      },
      afterScan: afterReferenceScan,
      showRootPath: async (title, found) => {
        const data: AnswerData = { kind: 'rootPath', title, ...found };
        answers.remember(data, heldDisplay.question);
        const n = found.steps.length;
        const what = `a path of ${n} ${n === 1 ? 'step' : 'steps'} from a root to it`;
        const inTab = `in an editor tab titled "${title}"`;
        return await heldDisplay.show(async () => {
          const chart = answerChart(data, 'rootPath');
          if (chart) charts.show(chart, chartSource(), heldDisplay.question);
          return `Showing ${what} ${inTab}.`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.`);
      },
      showObject: async (title, object, sessionId) => {
        const data: AnswerData = { kind: 'object', title, sessionId, ...object };
        answers.remember(data, heldDisplay.question);
        const what = `the ${object.className} "${title}" in the Inspector`;
        return await heldDisplay.show(async () => {
          openInspected(data);
          return `Opened ${what}.`;
        }, `Will open ${what}, ${whenAnswered}.`);
      },
      showCallGraph: async (title, subtitle, graph, colouring) => {
        const data = { kind: 'callGraph' as const, title, subtitle, ...graph, ...colouring };
        answers.remember(data, heldDisplay.question);
        const inTab = `in an editor tab titled "${title}"`;
        const what = `a call graph of ${graph.methods.length} methods and ${graph.calls.length} calls${tourPhrase(graph.tour)}`;
        const measured = measuredText(data);
        return await heldDisplay.show(async () => {
          const chart = answerChart(data, 'callGraph');
          if (chart) charts.show(chart, chartSource(), heldDisplay.question);
          return `Showing ${what} ${inTab}.${measured}`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.${measured}`);
      },
      showSequence: async (title, subtitle, sequence) => {
        const data: AnswerData = { kind: 'sequence', title, subtitle, ...sequence };
        answers.remember(data, heldDisplay.question);
        const inTab = `in an editor tab titled "${title}", its steps listed in Assistant Results`;
        const n = sequence.steps.length;
        const where = sequence.steps.some((st) => st.answersQuestion)
          ? ', opened on the step where it happens, to step through'
          : '';
        const what = `a sequence diagram of ${n} ${n === 1 ? 'step' : 'steps'}${where}`;
        return await heldDisplay.show(async () => {
          // The list first: a click on an arrow selects its step there.
          const listed = await omniSearch.showAnswer(data, 'trail');
          const chart = answerChart(data, 'sequenceDiagram');
          if (chart) charts.show(chart, chartSource(), heldDisplay.question);
          if ('error' in listed) {
            return `Showing ${what} in an editor tab titled "${title}"; its steps could not be listed: ${listed.error}`;
          }
          return `Showing ${what} ${inTab}.`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.`);
      },
      showMethodCards: async (title, subtitle, cards, sessionId) => {
        const data: AnswerData = { kind: 'cards', title, subtitle, sessionId, ...cards };
        answers.remember(data, heldDisplay.question);
        const n = cards.cards.length;
        const what = `${n} ${n === 1 ? 'method' : 'methods'} as cards`;
        const inTab = `in an editor tab titled "${title}"`;
        return await heldDisplay.show(async () => {
          cardPanels.show({ title, subtitle, sessionId, ...cards }, chartSource());
          return `Showing ${what} ${inTab}.`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.`);
      },
      showClassDiagram: async (title, subtitle, diagram, colouring) => {
        const data = { kind: 'classDiagram' as const, title, subtitle, ...diagram, ...colouring };
        answers.remember(data, heldDisplay.question);
        const inTab = `in an editor tab titled "${title}"`;
        const n = diagram.classes.length;
        const what = `a class diagram of ${n} ${n === 1 ? 'class' : 'classes'}${tourPhrase(diagram.tour)}`;
        const measured = measuredText(data);
        return await heldDisplay.show(async () => {
          const chart = answerChart(data, 'classDiagram');
          if (chart) charts.show(chart, chartSource(), heldDisplay.question);
          return `Showing ${what} ${inTab}.${measured}`;
        }, `Will show ${what} ${inTab}, ${whenAnswered}.${measured}`);
      },
      proposals: (sessionId) => answers.proposals(sessionId),
      startRefactoring: (refactoring, sessionId) =>
        assistantActs.startRefactoring(refactoring, sessionId),
      undoLast: (sessionId) => assistantActs.undoLast(sessionId),
      showClass: async (className, dictName) => {
        const where = `${className} in the GemStone Explorer, with its definition open`;
        return await heldDisplay.show(async () => {
          const error = await vscode.commands.executeCommand<string | undefined>(
            'gemstone.explorer.showClassForAssistant',
            className,
            dictName,
          );
          if (error) throw new Error(error);
          return `Showing ${where}.`;
        }, `Will show ${where}, ${whenAnswered}.`);
      },
      showMethodHistory: async (className, selector, isMeta, dictName) => {
        const session = sessionManager.getSelectedSession();
        if (!session) throw new Error('Log in to GemStone to see a method history.');
        const label = `${className}${isMeta ? ' class' : ''}>>${selector}`;
        // Read now, so the answer can say what changed; only the panel waits for the answer.
        const versions = readMethodHistory(session, className, selector, isMeta, dictName);
        if (versions.length === 0) {
          return (
            `No recorded history for ${label} yet: history is recorded in this stone as ` +
            'methods are edited in Jasper.'
          );
        }
        const data: AnswerData = {
          kind: 'table',
          title: methodHistoryTitle(label),
          columns: ['Version', 'When', 'By', 'Category', 'Current'],
          rows: versions.map((v) => ({
            cells: [
              String(v.index),
              v.timeStamp,
              v.userId,
              v.category,
              v.notInHistory ? 'yes, changed outside Jasper' : v.isCurrent ? 'yes' : '',
            ],
          })),
          panel: {
            kind: 'methodHistory',
            className,
            selector,
            isMeta,
            dictName,
            sources: versions.map((v) => v.source),
          },
        };
        answers.remember(data, heldDisplay.question);
        const found = [
          `${versions.length} version${versions.length === 1 ? '' : 's'} of ${label}, newest first:`,
          ...methodHistoryLines(versions),
        ].join('\n');
        return await heldDisplay.show(
          async () =>
            `${await openMethodHistoryPanel(className, selector, isMeta, dictName)} ${found}`,
          `Will open the Method History of ${label} ${whenAnswered}. ${found}`,
        );
      },
      showConfiguration: async (filter) => {
        const session = sessionManager.getSelectedSession();
        if (!session) throw new Error('Log in to GemStone to see its configuration.');
        const execute = queries.defaultQueryExecutorUsing(session);
        const needle = filter?.trim().toLowerCase() ?? '';
        const params = [
          ...stoneConfiguration(execute).map((e) => ({ scope: 'Stone', ...e })),
          ...gemConfiguration(execute).map((e) => ({ scope: 'Gem', ...e })),
        ].filter((p) => p.key.toLowerCase().includes(needle));
        if (params.length === 0) return `No stone or gem parameter's name contains "${filter}".`;
        const data: AnswerData = {
          kind: 'table',
          title: configurationTitle(filter),
          columns: ['Scope', 'Parameter', 'Value'],
          rows: params.map((p) => ({ cells: [p.scope, p.key, p.value] })),
          panel: { kind: 'configuration', filter },
        };
        answers.remember(data, heldDisplay.question);
        const found = [
          `${params.length} parameter${params.length === 1 ? '' : 's'}:`,
          ...params.map((p) => `- ${p.scope} ${p.key} = ${p.value}`),
        ].join('\n');
        const which = filter ? `, showing the parameters named like "${filter}"` : '';
        return await heldDisplay.show(async () => {
          await openConfigurationPanel(filter);
          return `Opened the Session Configuration panel${which}. ${found}`;
        }, `Will open the Session Configuration panel${which} ${whenAnswered}. ${found}`);
      },
      runTests: async (title, tests) => {
        if (!sunitTests) throw new Error('Jasper cannot run tests in this window.');
        const { data, text } = testRunAnswer(title, await sunitTests.runForAssistant(tests));
        if (data?.kind !== 'table' || data.panel?.kind !== 'testExplorer') return text;
        const { reveal } = data.panel;
        answers.remember(data, heldDisplay.question);
        return await heldDisplay.show(async () => {
          await revealTestsShown(reveal);
          return `Showing the results in the Test Explorer. ${text}`;
        }, `Will show the results in the Test Explorer ${whenAnswered}. ${text}`);
      },
      debugTest: async (test) => {
        if (!sunitTests) throw new Error('Jasper cannot debug tests in this window.');
        return debugTestAnswer(test, await sunitTests.debugForAssistant(test));
      },
      showExample: async (className, code) => {
        const where = `a new Workspace, "${className} example"`;
        return await heldDisplay.show(async () => {
          await openExampleWorkspace(className, code, heldDisplay.question);
          return `Opened the example in ${where}.`;
        }, `Will open the example in ${where}, ${whenAnswered}.`);
      },
      maxMethods: () =>
        readOmniConfig(vscode.workspace.getConfiguration('gemstone.omniSearch')).maxServerScan,
    };
    // The Explorer shows the selected session: a class or method an MCP tool deleted there has to
    // drop out of its panes, as one deleted in the Explorer does.
    const refreshExplorerAfterMcpDelete = (sessionId: number) => {
      if (sessionManager.getSelectedSession()?.id === sessionId) {
        void vscode.commands.executeCommand('gemstone.explorer.refresh');
      }
    };
    // What every in-window MCP server shares with the window, so none of them drifts.
    const windowHooks = {
      getSession: () => sessionManager.getSelectedSession(),
      onTransactionStateMayHaveMoved: (id: number) => sessionManager.refreshTransactionState(id),
      onCodeChanged: refreshExplorerAfterMcpDelete,
      transactions: agentTransactions,
      ui: mcpUi,
    };
    const mcpSocketServer = new McpSocketServer({
      ...windowHooks,
      getSessionLabel: () => {
        const session = sessionManager.getSelectedSession();
        return session ? `${loginLabel(session.login)} (id ${session.id})` : undefined;
      },
      workspacePath,
      workspaceName: vscode.workspace.name,
      workspaceFile: vscode.workspace.workspaceFile?.fsPath,
    });
    // The Assistant's own connection, where what commits or aborts waits for approval
    // (assistant/assistantGuard.ts) and code is changed or deleted only by proposing it.
    const assistantMcpServer = new McpSocketServer({
      ...windowHooks,
      socketPath: assistantSocketPath(),
      assistant: { askApproval: (items) => AssistantPanel.askApproval(items) },
    });
    let assistantMcpStarted: Promise<boolean> | undefined;
    const registerDesktop = readMcpSetting<boolean>('registerWithClaudeDesktop', true);

    // Write the well-known configs unconditionally — they point at the fixed
    // socket path, which is correct regardless of which window owns it.
    try {
      const result = writeClaudeCodeUserMcpConfig(
        context.extensionPath,
        mcpSocketServer.socketPath,
      );
      if (result.skipped === 'missing') {
        appendSysadmin(
          `Claude Code config not found at ${result.path}; skipping user-scope MCP registration.`,
        );
      } else if (result.skipped === 'unreadable') {
        appendSysadmin(
          `Claude Code config at ${result.path} is unreadable; skipping user-scope MCP registration.`,
        );
      } else {
        appendSysadmin(
          `Claude Code MCP config: ${result.path}${result.updated ? ' (updated)' : ' (unchanged)'}`,
        );
        if (result.updated) {
          void promptClaudeCodeRefresh(buildRefreshPromptDeps(context));
        }
      }
    } catch (err) {
      appendSysadmin(`Failed to write Claude Code MCP config: ${(err as Error).message}`);
    }
    if (registerDesktop) {
      try {
        const result = writeClaudeDesktopMcpConfig(
          context.extensionPath,
          mcpSocketServer.socketPath,
        );
        reportClaudeDesktopRegistration(result, {
          log: appendSysadmin,
          warnUnreadable: (problem) =>
            void promptAboutUnreadableDesktopConfig(
              buildUnreadablePromptDeps(
                result.path,
                problem,
                context.extensionPath,
                mcpSocketServer.socketPath,
              ),
            ),
        });
      } catch (err) {
        appendSysadmin(`Failed to write Claude Desktop MCP config: ${(err as Error).message}`);
      }
    }

    // HTTPS/SSE surface for clients whose connector UI takes a URL (e.g.
    // Claude Desktop's "Add custom connector" dialog, which rejects http URLs).
    // Tied to socket ownership: the same window owns both, so MCP behavior is
    // consistent across stdio and SSE clients. Override the port per-workspace
    // via `jasper.mcp.httpPort` to run multiple Jasper windows simultaneously.
    const httpPort = readMcpSetting<number>('httpPort', DEFAULT_MCP_HTTP_PORT);
    let httpServer: McpHttpServer | undefined;
    let httpStarted = false;

    // Where a window asks the current owner to let go. Beside the sidecar, so
    // the directory watcher below already sees it appear.
    const releaseRequestPath = defaultReleaseRequestPath();

    // Who owns the MCP server, and which session it answers for. resolveOwnership
    // reads it on demand from the socket server + sidecar file, so redrawing is
    // all that's needed when either changes.
    const mcpDeps: McpServerTreeDeps = {
      isOwner: () => mcpSocketServer.isOwner,
      socketPath: mcpSocketServer.socketPath,
      httpsUrl: () => (httpStarted && httpServer ? httpServer.url : undefined),
      getSession: () => sessionManager.getSelectedSession(),
      sidecarPath: mcpSocketServer.sidecarPath,
    };
    mcpOwnership = () => resolveOwnership(mcpDeps);
    refreshMcpSurfaces();
    // Watch the sidecar file so passive windows pick up ownership changes
    // from elsewhere without polling — including another window releasing the
    // server, which is what makes a claim from here start working.
    const sidecarWatcher = fs.watch(
      path.dirname(mcpSocketServer.sidecarPath),
      (_event, filename) => {
        const name = filename ?? '';
        // A null filename means "something here changed", so both arms run.
        // A request naming this process is another window asking for the
        // server; handleReleaseRequest ignores anything else.
        if (name === '' || name === path.basename(releaseRequestPath)) {
          void mcpController.handleReleaseRequest();
        }
        if (name === '' || name === path.basename(mcpSocketServer.sidecarPath)) {
          refreshMcpSurfaces();
        }
      },
    );
    // The watcher target may not exist yet on first run; mkdirSync from the
    // sidecar write covers that, but guard the close in dispose anyway.
    context.subscriptions.push({ dispose: () => sidecarWatcher.close() });

    // Eager claim at activation: the first Jasper window to activate owns the
    // MCP socket regardless of whether it has a session yet. Claude Code's
    // MCP client fails the proxy on a short timeout, so the socket needs to
    // be live by the time Claude Code spawns the proxy on the same window
    // reload — deferring until first login lost that race. A window with no
    // folder open does wait for a login (see claimAtStartup): it is most often a
    // throwaway window. Tradeoff: if a non-GemStone project opens first, it owns
    // the socket and serves "no session selected" until you log in there or hand
    // it off (Ask It to Release from the window you want, or Stop MCP there).
    // Bringing up the HTTPS/SSE listener, which rides along with socket
    // ownership. Kept here rather than in the controller because it owns the
    // TLS cert this extension also offers to install.
    const startMcpHttps = async () => {
      const tls = await ensureSelfSignedCert(context.globalStorageUri.fsPath);
      certPathForTrust = tls.certPath;
      if (tls.generated) {
        appendSysadmin(`Generated self-signed MCP TLS cert at ${tls.certPath}`);
        appendSysadmin(`Trust it once with: ${trustCertCommand(tls.certPath)}`);
        appendSysadmin(`Or run the "GemStone: Install MCP TLS Certificate" command.`);
      }
      httpServer = new McpHttpServer({
        ...windowHooks,
        port: httpPort,
        tls: { cert: tls.cert, key: tls.key },
      });
      try {
        await httpServer.start();
        httpStarted = true;
        appendSysadmin(`MCP HTTPS listening at ${httpServer.url}`);
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e.code === 'EADDRINUSE') {
          appendSysadmin(
            `MCP HTTPS port ${httpPort} in use; skipping (another Jasper window may own it). Override jasper.mcp.httpPort per-workspace to run two windows simultaneously.`,
          );
        } else {
          appendSysadmin(`MCP HTTPS server failed to start: ${e.message}`);
        }
      }
    };

    const stopMcpHttps = async () => {
      if (!httpServer) return;
      await httpServer.dispose();
      httpServer = undefined;
      httpStarted = false;
    };

    // Claiming, releasing and handing over live in McpOwnershipController, so
    // they can be tested; see mcpOwnership.test.ts. Everything VS Code-shaped
    // is injected here.
    const mcpController = new McpOwnershipController({
      socket: mcpSocketServer,
      startHttps: startMcpHttps,
      stopHttps: stopMcpHttps,
      ownership: () => resolveOwnership(mcpDeps),
      hasFolder: () => !!vscode.workspace.workspaceFolders?.length,
      selectedSessionLabel: () => {
        const session = sessionManager.getSelectedSession();
        return session ? `session ${session.id} (${loginLabel(session.login)})` : undefined;
      },
      pid: process.pid,
      releaseRequestPath,
      notifier: {
        info: (message) => void vscode.window.showInformationMessage(message),
        warn: (message, ...actions) =>
          Promise.resolve(vscode.window.showWarningMessage(message, ...actions)),
        // withProgress answers a Thenable; the controller's contract is a
        // Promise, so adopt it rather than widening the contract.
        progress: async (title, task) =>
          await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title },
            task,
          ),
        log: appendSysadmin,
      },
      onChanged: refreshMcpSurfaces,
      revealOwner: revealMcpOwner,
      showPanel: async () => {
        await vscode.commands.executeCommand('jasper.showMcpServer');
      },
    });

    mcpClaim = () => mcpController.claim();
    mcpStop = () => mcpController.stop();
    mcpRequestRelease = () => mcpController.requestRelease();

    // Session changes have two effects when we're the owner: tools see the
    // new session immediately (via getSession), and the sidecar needs an
    // update so passive Jasper windows can show what's currently selected.
    // When we're not owner, the change still triggers a re-render of the
    // session rows (none of which claim to serve MCP) and a re-claim attempt
    // for the case where a prior owner released ownership while we were idle.
    context.subscriptions.push(
      sessionManager.onDidChangeSelection((id) => {
        mcpSocketServer.refreshSidecar();
        refreshMcpSurfaces();
        void mcpController.claimOnSessionChange(id !== null);
      }),
    );
    void mcpController.claimAtStartup();

    context.subscriptions.push(
      vscode.commands.registerCommand('jasper.claimMcpServer', () => mcpController.claim()),
      vscode.commands.registerCommand('jasper.stopMcpServer', () => mcpController.stop()),
      vscode.commands.registerCommand('jasper.requestMcpRelease', () =>
        mcpController.requestRelease(),
      ),
      vscode.commands.registerCommand('jasper.copyMcpUrl', async () => {
        if (!httpStarted || !httpServer) {
          vscode.window.showWarningMessage(
            `Jasper MCP HTTPS surface is not running on port ${httpPort}. Check the GemStone Admin output channel for the reason.`,
          );
          return;
        }
        await vscode.env.clipboard.writeText(httpServer.url);
        vscode.window.showInformationMessage(`Copied MCP URL: ${httpServer.url}`);
      }),
      vscode.commands.registerCommand('jasper.copyMcpSocketPath', async (socketPath?: string) => {
        if (!socketPath) {
          vscode.window.showWarningMessage('No MCP socket path available.');
          return;
        }
        await vscode.env.clipboard.writeText(socketPath);
        vscode.window.showInformationMessage(`Copied MCP socket path: ${socketPath}`);
      }),
      vscode.commands.registerCommand('jasper.openAssistant', () => {
        void showAssistantResultsTab();
        AssistantPanel.show(assistantDeps());
      }),
      vscode.commands.registerCommand('jasper.copyAssistantLog', async () => {
        const text = AssistantPanel.logMarkdown();
        if (!text)
          return void vscode.window.showInformationMessage(
            'The Jasper Assistant has no conversation to copy.',
          );
        await vscode.env.clipboard.writeText(text);
        void vscode.window.showInformationMessage('Copied the Jasper Assistant conversation.');
      }),
      vscode.commands.registerCommand('jasper.saveAssistantLog', async () => {
        const text = AssistantPanel.logMarkdown();
        if (!text)
          return void vscode.window.showInformationMessage(
            'The Jasper Assistant has no conversation to save.',
          );
        const uri = await vscode.window.showSaveDialog({
          filters: { Markdown: ['md'] },
          saveLabel: 'Save Log',
          title: 'Save the Jasper Assistant conversation',
        });
        if (!uri) return;
        try {
          await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
        } catch (err) {
          void vscode.window.showErrorMessage(
            `Could not save the conversation: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }),
      vscode.commands.registerCommand(CARRY_QUICK_ANSWER_COMMAND, (carried: CarriedAnswer) =>
        AssistantPanel.carryQuickAnswer(assistantDeps(), carried),
      ),
      vscode.commands.registerCommand(ASK_ABOUT_COMMAND, (about: AskAbout) =>
        AssistantPanel.askAbout(assistantDeps(), about),
      ),
      vscode.commands.registerCommand(EDIT_PROMPT_COMMAND, (prompt: string) =>
        AssistantPanel.draft(assistantDeps(), prompt),
      ),
      vscode.commands.registerCommand('jasper.installMcpTlsCertificate', async () => {
        if (!certPathForTrust) {
          vscode.window.showWarningMessage(
            'MCP TLS certificate has not been generated yet. Wait for extension activation to complete and try again.',
          );
          return;
        }
        const cmd = trustCertCommand(certPathForTrust);
        const choice = await vscode.window.showInformationMessage(
          `Install the MCP TLS certificate into your system trust store so Claude clients accept https://127.0.0.1:${httpPort}/sse?\n\nCommand to run: ${cmd}`,
          { modal: true },
          'Run in Terminal',
          'Copy Command',
          'Show Cert Path',
        );
        if (choice === 'Run in Terminal') {
          const terminal = vscode.window.createTerminal({ name: 'Install MCP TLS Cert' });
          terminal.show();
          terminal.sendText(cmd);
        } else if (choice === 'Copy Command') {
          await vscode.env.clipboard.writeText(cmd);
          vscode.window.showInformationMessage('Command copied to clipboard.');
        } else if (choice === 'Show Cert Path') {
          await vscode.env.clipboard.writeText(certPathForTrust);
          vscode.window.showInformationMessage(`Cert path copied: ${certPathForTrust}`);
        }
      }),
    );

    context.subscriptions.push({
      dispose: () => {
        void mcpSocketServer.dispose();
        void assistantMcpServer.dispose();
        if (httpServer) void httpServer.dispose();
      },
    });
  }
  const versionManager = new VersionManager(sysadminStorage);
  // The login page offers every supported version, not only those on disk; one
  // not here yet is a download away (gemstone.downloadClient).
  LoginEditorPanel.setVersionCatalog({
    supportedVersions: () => versionManager.fetchSupportedVersionNames(),
    downloadSize: (version) => versionManager.clientDownloadSize(version),
  });
  const databaseManager = new DatabaseManager(sysadminStorage, processManager);

  // OS Configuration. The "Configure OS" view is shown only on Windows/WSL,
  // where it hosts several ongoing settings (WSL version, mirrored networking,
  // gs64ldi services, …). On macOS and Linux the only prerequisites are shared
  // memory (and RemoveIPC on Linux), which the Start Stone preflight handles
  // inline — so no view is shown there. The setup-script commands are still
  // registered on every platform because that preflight invokes them.
  if (process.platform === 'darwin' || process.platform === 'linux' || isWindows()) {
    const osConfigProvider = new OsConfigTreeProvider();
    if (isWindows()) {
      context.subscriptions.push(
        vscode.window.createTreeView('gemstoneSharedMemory', {
          treeDataProvider: osConfigProvider,
        }),
      );
    }
    osConfigProvider.registerCommands(context);
  }

  // Versions no longer have a sidebar section of their own — they are a section
  // of the Databases & Versions panel. The version commands still exist and still
  // change what is on disk, so they announce it here and the panel redraws.
  const onVersionsChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(onVersionsChanged);
  function refreshVersions() {
    onVersionsChanged.fire();
  }

  // Databases
  const databaseProvider = new DatabaseTreeProvider(sysadminStorage, processManager);
  databases.view = vscode.window.createTreeView('gemstoneDatabases', {
    treeDataProvider: databaseProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(databases.view);
  // The section header carries this window's MCP state; the MCP block above ran
  // before the view existed, so draw it once now that it does.
  refreshMcpSurfaces();

  // Processes have no sidebar section of their own any more — a database's own
  // stone and NetLDI are shown on its row in the Databases & Versions panel. The
  // provider stays because it is more than a tree: refreshing it re-reads gslist
  // and re-probes the WSL network address, and its change event is what tells the
  // panel to redraw.
  const processWatcher = new ProcessWatcher(processManager);

  // Rowan: tracked repositories (registry persists in globalState — stones are
  // disposable, the registry isn't) + package-manager operations.
  // No tree view is contributed for this provider: the Rowan section is gone from
  // the GemStone sidebar. It is still the source of truth for which projects are
  // loaded in the image, which is what the Explorer's Rowan section renders, and
  // its repo commands are still registered — they just have no UI entry point.
  const rowanRegistry = new RowanRepoRegistry(context.globalState);
  const rowanProvider = new RowanTreeProvider(rowanRegistry, {
    getSession: () => sessionManager.getSelectedSession() ?? null,
    onDidFreeSession: sessionManager.onDidFreeSession,
  });
  // The Rowan project at the open workspace root, shown as a section in the
  // Explorer (contributed only when gemstone.workspaceIsRowanProject). Its
  // packages are read from disk — co-located with the file tree, no stone.
  // Fed by the Rowan provider's own image query, so "loaded" is decided in one
  // place rather than asked of the stone twice.
  const rowanProjectProvider = new RowanProjectTreeProvider(rowanProvider);
  const rowanProjectView = vscode.window.createTreeView('gemstoneRowanProject', {
    treeDataProvider: rowanProjectProvider,
  });
  const refreshRowanProjectView = () => {
    rowanProjectProvider.refresh();
    rowanProjectView.description = rowanProjectProvider.projectName();
  };
  // Resolve a GemStone install that can run the Rowan solo scripts: prefer the
  // connected session's version, else the first extracted version that ships the
  // tooling. $GEMSTONE is the sysadmin path, or two dirs up from the GCI library
  // (…/lib/libgci → install root).
  // Open a freshly-created project's load-spec manifest with the project name
  // selected, so the user names it there (the name is metadata, not the folder).
  const openRowanManifestAtName = async (projectRoot: string, specName: string) => {
    const manifest = path.join(projectRoot, 'rowan', 'specs', `${specName}.ston`);
    let doc: vscode.TextDocument;
    try {
      doc = await vscode.workspace.openTextDocument(vscode.Uri.file(manifest));
    } catch {
      return;
    }
    const m = /(#projectName\s*:\s*')([^']*)'/.exec(doc.getText());
    const selection = m
      ? new vscode.Range(
          doc.positionAt(m.index + m[1].length),
          doc.positionAt(m.index + m[1].length + m[2].length),
        )
      : undefined;
    await vscode.window.showTextDocument(doc, selection ? { selection } : {});
  };
  // Recognize when the open workspace root is itself a Rowan project — gates the
  // Explorer section's visibility. Passive: no effect when it isn't one.
  const refreshRowanWorkspaceContext = () => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    vscode.commands.executeCommand(
      'setContext',
      'gemstone.workspaceIsRowanProject',
      !!root && isRowanProjectRoot(root),
    );
    // Says the check above has actually run, as distinct from not having run
    // yet: until the extension activates, workspaceIsRowanProject is undefined,
    // which a `!` clause reads as "not a project". Nothing consumes this now
    // that the Rowan sidebar section and its welcomes are gone — it is kept
    // because any `when` clause negating workspaceIsRowanProject needs it, and
    // set last so it can never precede the answer it qualifies.
    vscode.commands.executeCommand('setContext', 'gemstone.rowanProjectChecked', true);
  };
  refreshRowanWorkspaceContext();
  refreshRowanProjectView();
  const activeEditorDecorations = new ActiveEditorDecorationProvider();
  const sessionEditorDecorations = new SessionEditorDecorationProvider(sessionManager);
  activeEditorDecorations.setActiveEditor(vscode.window.activeTextEditor?.document.uri);
  context.subscriptions.push(
    rowanProvider,
    rowanProjectProvider,
    rowanProjectView,
    // Git-view-style M/A/D badges + label tinting for the rows RowanTreeProvider
    // builds. Nothing renders those rows now that the Rowan sidebar section is
    // gone, so this decorates nothing; it stays registered so that restoring the
    // section is a package.json change and nothing more.
    vscode.window.registerFileDecorationProvider(new RowanDecorationProvider()),
    // Tints the Methods-pane / Open-Editors row backing the active editor, so the
    // selected method reads as connected to its source even when the tree isn't
    // focused (its selection goes muted grey then).
    vscode.window.registerFileDecorationProvider(activeEditorDecorations),
    // The session number on each gemstone:// editor tab, in multiple-session mode.
    vscode.window.registerFileDecorationProvider(sessionEditorDecorations),
    vscode.window.registerFileDecorationProvider(new ClassSideEditorDecorationProvider()),
    sessionEditorDecorations,
    vscode.window.onDidChangeActiveTextEditor((ed) =>
      activeEditorDecorations.setActiveEditor(ed?.document.uri),
    ),
    // Loaded-projects section tracks the connected stone; so does whether each
    // dependency is marked as being in the image.
    sessionManager.onDidChangeSelection(() => {
      rowanProvider.refresh();
      refreshRowanProjectView();
    }),
    // The workspace root defines the Rowan project — re-evaluate on folder change.
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      refreshRowanWorkspaceContext();
      rowanProvider.refresh();
      refreshRowanProjectView();
    }),

    vscode.commands.registerCommand('gemstone.rowanRefreshView', () => {
      rowanProvider.refresh();
    }),

    vscode.commands.registerCommand('gemstone.rowanAddDependency', async () => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root || !isRowanProjectRoot(root)) {
        vscode.window.showErrorMessage(
          'Open a Rowan project first — the dependency is added to its Core component.',
        );
        return;
      }

      const input = (
        await vscode.window.showInputBox({
          title: 'Add Dependency',
          prompt: 'Paste a git URL (https or ssh) or a local directory path',
          placeHolder:
            'https://github.com/owner/repo.git · git@github.com:owner/repo.git · /path/to/project',
          ignoreFocusOut: true,
        })
      )?.trim();
      if (!input) return;

      let dep: ProjectDependency;
      if (/^(https?|ssh|git):\/\//.test(input) || /^git@/.test(input) || input.endsWith('.git')) {
        const revision = await pickGitRevision(input);
        if (!revision) return;
        dep = { kind: 'git', name: dependencyNameFromGitUrl(input), gitUrl: input, revision };
      } else {
        const dir = path.resolve(input);
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          vscode.window.showErrorMessage(`Not a git URL or an existing directory: ${input}`);
          return;
        }
        dep = { kind: 'disk', name: path.basename(dir), diskUrl: dir };
      }

      const result = addProjectDependency(root, dep);
      if (!result.success) {
        vscode.window.showErrorMessage(`Could not add ${dep.name}: ${result.error}`);
        return;
      }
      rowanProvider.refresh();
      refreshRowanProjectView();

      // Adding a dependency only writes a file. If a database is connected,
      // offer to load so it actually has the code — the load reports its own
      // result, so it stands in for the "Added …" notification below.
      const connected = sessionManager.getSelectedSession();
      if (connected && (await shouldLoadAfterAddingDependency(dep.name))) {
        await loadRowanFromDirectory(connected, root, () => {
          rowanProvider.refresh();
          refreshRowanProjectView();
        });
        return;
      }

      const choice = await vscode.window.showInformationMessage(
        result.alreadyPresent
          ? `Updated the ${dep.name} dependency.`
          : `Added ${dep.name} as a dependency of this project.`,
        'Open Reference',
      );
      if (choice === 'Open Reference' && result.referenceFile) {
        await vscode.window.showTextDocument(
          await vscode.workspace.openTextDocument(vscode.Uri.file(result.referenceFile)),
        );
      }
    }),

    vscode.commands.registerCommand('gemstone.rowanNewProject', async () => {
      const name = (
        await vscode.window.showInputBox({
          prompt: 'New Rowan project name',
          placeHolder: 'MyProject',
          ignoreFocusOut: true,
          // The name becomes a folder, so only reject what breaks a folder name —
          // the project's own name lives in the Rowan metadata, and Rowan itself
          // accepts hyphens, dots, etc.
          validateInput: (v) => {
            const t = v.trim();
            if (!t) return 'Enter a project name.';
            if (/[\\/]/.test(t) || t === '.' || t === '..')
              return 'Avoid /, \\, ".", and ".." — this becomes a folder name.';
            return undefined;
          },
        })
      )?.trim();
      if (!name) return;

      const openFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Create Project Here',
        title: `Choose where to create "${name}"`,
        defaultUri: openFolder ? vscode.Uri.file(openFolder) : undefined,
      });
      if (!picked || picked.length === 0) return;
      const dest = path.join(picked[0].fsPath, name);
      if (fs.existsSync(dest)) {
        vscode.window.showErrorMessage(`"${dest}" already exists.`);
        return;
      }
      try {
        fs.mkdirSync(dest, { recursive: true });
      } catch (e: unknown) {
        vscode.window.showErrorMessage(
          `Could not create the folder: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }

      const result = createRowanProject(dest, name);
      if (!result.success) {
        vscode.window.showErrorMessage(`Could not create the project: ${result.error}`);
        return;
      }
      const choice = await vscode.window.showInformationMessage(
        `Created Rowan project "${name}".`,
        'Open Project',
      );
      if (choice === 'Open Project' && result.projectDir) {
        await vscode.commands.executeCommand(
          'vscode.openFolder',
          vscode.Uri.file(result.projectDir),
        );
      }
    }),

    vscode.commands.registerCommand('gemstone.rowanInitHere', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!folder) {
        vscode.window.showErrorMessage(
          'Open a folder first — this turns the open folder into a Rowan project.',
        );
        return;
      }
      if (isRowanProjectRoot(folder)) {
        vscode.window.showInformationMessage('This folder is already a Rowan project.');
        return;
      }
      // The open folder IS the project's containing folder; its name becomes the
      // load spec's file name. The project's own name is metadata the user edits
      // in the manifest we open right afterward.
      const name = path.basename(folder);

      const result = createRowanProject(folder, name);
      if (!result.success) {
        vscode.window.showErrorMessage(`Could not create the project: ${result.error}`);
        return;
      }
      refreshRowanWorkspaceContext();
      rowanProvider.refresh();
      refreshRowanProjectView();
      await openRowanManifestAtName(folder, name);
    }),

    vscode.commands.registerCommand('gemstone.rowanAddRepo', async () => {
      const source = await vscode.window.showQuickPick(
        [
          { label: '$(repo-clone) Clone from Git URL…', origin: 'git' as const },
          { label: '$(folder) Add local folder…', origin: 'folder' as const },
        ],
        { placeHolder: 'How should the Rowan repository be added?' },
      );
      if (!source) return;

      let repoPath: string;
      let gitUrl: string | undefined;
      if (source.origin === 'git') {
        const raw = (
          await vscode.window.showInputBox({
            prompt: 'Git repository URL of the Rowan project',
            placeHolder: 'https://github.com/owner/repo.git',
            ignoreFocusOut: true,
            validateInput: validateRowanGitUrl,
          })
        )?.trim();
        if (!raw) return;
        const url = normalizeGitUrl(raw);
        // Clone into the open workspace folder.
        const dest = rowanWorkspaceDest(deriveRepoName(url));
        if (!dest) return;
        if (!fs.existsSync(dest)) {
          try {
            await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: `Cloning ${url}…`,
                cancellable: false,
              },
              () => cloneGitRepo(url, dest),
            );
          } catch (e: unknown) {
            vscode.window.showErrorMessage(
              `git clone failed: ${e instanceof Error ? e.message : String(e)}`,
            );
            return;
          }
        }
        repoPath = dest;
        gitUrl = url;
      } else {
        const folder = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: 'Add Repository',
          title: 'Select a Rowan project directory',
        });
        if (!folder || folder.length === 0) return;
        const src = folder[0].fsPath;
        if (isInsideWorkspace(src)) {
          // Already in the workspace — track it in place.
          repoPath = src;
        } else {
          // FOR NOW, copy it into the workspace too (so it's visible/editable
          // there, like git clones). TODO: make this configurable.
          const dest = rowanWorkspaceDest(path.basename(src));
          if (!dest) return;
          if (!fs.existsSync(dest)) {
            try {
              await vscode.window.withProgress(
                {
                  location: vscode.ProgressLocation.Notification,
                  title: `Copying ${path.basename(src)} into the workspace…`,
                  cancellable: false,
                },
                async () => {
                  fs.cpSync(src, dest, { recursive: true });
                },
              );
            } catch (e: unknown) {
              vscode.window.showErrorMessage(
                `Could not copy the folder into the workspace: ${e instanceof Error ? e.message : String(e)}`,
              );
              return;
            }
          }
          repoPath = dest;
        }
      }

      if (findRowanLoadSpecs(repoPath).length === 0) {
        vscode.window.showWarningMessage(
          `No Rowan load specification (.ston) found under ${repoPath} — tracking it anyway.`,
        );
      }
      await rowanRegistry.add({ name: path.basename(repoPath), path: repoPath, gitUrl });
      rowanProvider.refresh();
    }),

    vscode.commands.registerCommand('gemstone.rowanRemoveRepo', async (item?: RowanRepoItem) => {
      if (!item) return;
      await rowanRegistry.remove(item.repo.path);
      rowanProvider.refresh();
    }),

    vscode.commands.registerCommand(
      'gemstone.rowanExportProject',
      async (item?: RowanLoadedProjectItem) => {
        if (!item) return;
        const session = sessionManager.getSelectedSession();
        if (!session) return;
        const folder = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: 'Export Here',
          title: `Export a copy of "${item.project.name}" to…`,
        });
        if (!folder || folder.length === 0) return;
        const result = queries.exportRowanProject(session, item.project.name, folder[0].fsPath);
        if (!result.success) {
          vscode.window.showErrorMessage(
            `Export of "${item.project.name}" failed: ${result.detail}`,
          );
          return;
        }
        const choice = await vscode.window.showInformationMessage(
          `Exported "${item.project.name}" to ${result.detail}.`,
          'Reveal',
        );
        if (choice === 'Reveal') {
          void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(result.detail));
        }
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.rowanOpenProjectDiff',
      async (item?: RowanChangesProjectItem | RowanLoadedProjectItem) => {
        if (!item) return;
        const session = sessionManager.getSelectedSession();
        if (!session) return;
        const projectName =
          item instanceof RowanChangesProjectItem ? item.projectName : item.project.name;
        const diff = queries.diffRowanProject(session, projectName);
        if (!diff.ok) {
          vscode.window.showErrorMessage(`Diff of "${projectName}" failed: ${diff.error}`);
          return;
        }
        const doc = await vscode.workspace.openTextDocument({
          content: queries.formatRowanDiff(projectName, diff),
          language: 'markdown',
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      },
    ),

    vscode.commands.registerCommand('gemstone.rowanLoadRepo', async (item?: RowanRepoItem) => {
      if (!item) return;
      const session = await sessionManager.resolveSession();
      if (!session) return;
      await loadRowanFromDirectory(session, item.repo.path, () => {
        rowanProvider.refresh();
        refreshRowanProjectView();
      });
      rowanProvider.refresh();
    }),

    vscode.commands.registerCommand('gemstone.rowanUpdateRepo', async (item?: RowanRepoItem) => {
      if (!item || !item.repo.gitUrl) return;
      let result: { updated: boolean };
      try {
        result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Updating ${item.repo.name}…`,
            cancellable: false,
          },
          () => updateGitRepo(item.repo.path),
        );
      } catch (e: unknown) {
        vscode.window.showErrorMessage(
          `Update of "${item.repo.name}" failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
      // Re-read the checkout (a new gemstone.ston, spec, etc. may now be present)
      // so the row's state — and any cache warning — reflects the update.
      rowanProvider.refresh();
      vscode.window.showInformationMessage(
        result.updated
          ? `Updated "${item.repo.name}" to the latest from its remote.`
          : `"${item.repo.name}" is already up to date.`,
      );
    }),
  );

  // Refresh process state on initial load
  processManager.refreshProcesses();

  // Helper to refresh databases + processes together
  function refreshAdminViews() {
    processManager.refreshProcesses();
    databaseProvider.refresh();
    processWatcher.refresh();
  }

  /** Ceiling on waiting for a database's gems to exit after their sessions are
   *  logged out. Only reached when a gem is genuinely slow to go: the wait ends
   *  as soon as the set of holders stops changing, so the ordinary case costs
   *  two probes rather than the whole span.
   *
   *  The wait is asynchronous end to end — the probe included — so this is a
   *  ceiling on how long the user watches a progress notification, not on how
   *  long the extension host is unavailable to anything else. */
  const SESSION_EXIT_TIMEOUT_MS = 10_000;
  const SESSION_EXIT_POLL_MS = 200;

  /**
   * Clear a database's sessions before its servers are stopped, and report
   * anything still attached that Jasper did not open.
   *
   * Jasper's own sessions are logged out first, and then the extents are
   * checked, because a logout is not finished when the call returns — the gem
   * has to exit, and until it does it holds `extent0.dbf` open. Stopping the
   * stone on top of a gem that has not gone yet is how a database ends up
   * unstartable: a force-stopped stone cannot tell its gems to leave, and the
   * survivors keep the extent locked against every later start.
   *
   * Whatever is left after that is not Jasper's, so it is described and left
   * alone. It could be a topaz session with uncommitted work, or a gem of
   * another checkout's stone; killing it on a guess is not Jasper's call.
   *
   * Returns the holders still attached — empty when the database is clear,
   * undefined when Jasper could not tell.
   */
  async function clearSessionsBeforeStop(
    db: GemStoneDatabase,
  ): Promise<ExtentHolder[] | undefined> {
    // Under a progress notification: probing the extents shells out twice, and
    // on a database with sessions to log out this takes long enough
    // that a silent pause reads as a click that did nothing.
    //
    // The probing and the wait around it are awaited, not blocking, so the
    // editor stays usable for the part that can run to ten seconds; the logouts
    // don't wait for their gems either.
    return await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Checking what is logged into ${db.config.stoneName}...`,
      },
      () => clearSessions(db),
    );
  }

  async function clearSessions(db: GemStoneDatabase): Promise<ExtentHolder[] | undefined> {
    return await clearSessionsForStop(
      {
        reapSessions: () => reapSessionsOf(db),
        // The stone's own processes are filtered out: a running stone and its
        // housekeeping gems hold its extents by definition, and reporting those
        // would put a question on every stop of a perfectly healthy database.
        attachedHolders: async () => {
          const holders = await processManager.findExtentHolders(db);
          return holders && sessionHolders(holders, db.config.stoneName);
        },
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now(),
      },
      { timeoutMs: SESSION_EXIT_TIMEOUT_MS, pollMs: SESSION_EXIT_POLL_MS },
    );
  }

  /**
   * Ask before stopping a database something else is still attached to.
   *
   * Returns true to go ahead. The processes are named but never signalled, so
   * the user can go and end their own topaz — or decide the stop is not worth
   * it — with the PIDs in front of them.
   */
  async function confirmStopWithHolders(
    db: GemStoneDatabase,
    holders: ExtentHolder[],
  ): Promise<boolean> {
    const list = holders.map((h) => `  • ${describeHolder(h)}`).join('\n');
    const choice = await vscode.window.showWarningMessage(
      `"${db.config.stoneName}" still has processes attached to its extents, which Jasper did ` +
        `not open and will not end:\n\n${list}\n\n` +
        `These are usually a topaz session, or a gem left over from an earlier stone. ` +
        `Stopping now can leave them holding the extent, and a process still holding it when ` +
        `the stone is gone will block the next start.`,
      { modal: true },
      'Stop Anyway',
      SHOW_IN_TERMINAL,
    );
    if (choice === SHOW_IN_TERMINAL) {
      openTerminalOnHolders(db, holders);
      // Not a stop. They have gone to look at the processes; the stop is one
      // click away again once they have dealt with them.
      return false;
    }
    return choice === 'Stop Anyway';
  }

  /** Ask before stopping a database when Jasper could not check what is
   *  attached to it. Returns true to go ahead. */
  async function confirmStopUnchecked(db: GemStoneDatabase): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(
      `Jasper could not check whether anything is still attached to "${db.config.stoneName}". ` +
        `If a session's gem is still attached when the stone stops, it can keep the extent ` +
        `open and block the next start.`,
      { modal: true },
      'Stop Anyway',
    );
    return choice === 'Stop Anyway';
  }

  function stopQuestions(db: GemStoneDatabase) {
    return {
      holders: (attached: ExtentHolder[]) => confirmStopWithHolders(db, attached),
      unchecked: () => confirmStopUnchecked(db),
    };
  }

  const SHOW_IN_TERMINAL = 'Show In Terminal';

  /**
   * A terminal on the database, with the command that inspects the holding
   * processes typed and waiting.
   *
   * Typed, not run — and `ps`, not `kill`. Jasper's position is that it does
   * not know what is inside these processes; pre-running a command, or offering
   * a kill on a plate, would be that same guess wearing a different hat. The
   * user gets the environment, the directory and the PIDs, and decides.
   */
  function openTerminalOnHolders(db: GemStoneDatabase, holders: ExtentHolder[]): void {
    const pids = holders.map((h) => h.pid).join(',');
    processManager.openTerminal(db, `ps -o pid,user,lstart,args -p ${pids}`);
  }

  /**
   * Log out the sessions on a database whose stone is going away, and repaint
   * the views that list them.
   *
   * Two things go wrong without this. The visible one: a stone's death is
   * silent on this side, so the handles stay in the session manager and both
   * the Logins & Sessions view and the panel keep listing sessions no call can
   * reach. The damaging one: a gem outliving its stone keeps `extent0.dbf` open
   * exclusively, and the next `startstone` fails with "File is open by another
   * process" — the database cannot be started again until those gems are found
   * and killed by hand. A stone stopped gracefully tells its gems to go; a
   * force-stopped one cannot, which is why this runs before the signal.
   *
   * `SessionManager.logout` already tolerates a handle whose gem is gone, so
   * this is safe whichever order the two actually die in.
   */
  async function reapSessionsOf(db: GemStoneDatabase): Promise<number> {
    const doomed = sessionsOnDatabase(
      db,
      sessionManager.getSessions(),
      sysadminStorage.getDatabases(),
    );
    // Together, not one after another: a refused logout waits for its call to
    // stop, and the stone's stop should not wait for each of those in turn.
    const outcomes = await sessionManager.logoutAll(
      doomed.map((s) => s.id),
      'its database was stopped',
    );
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        const e: unknown = outcome.reason;
        void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      }
    }
    if (doomed.length > 0) treeProvider.refresh();
    return doomed.length;
  }

  /** What a whole-database start or stop reads and calls. The per-server
   *  commands do the work, so this is only the running-state lookup and a way
   *  to invoke one of them. */
  /**
   * Refuse a start or stop when the server running under this database's name
   * is a different GemStone version than the database records — and say which
   * two versions those are.
   *
   * Placed on the commands rather than in each view, so the panel's power
   * button, the Databases sidebar's rows and the Command Palette all decline
   * for the same reason with the same words. Starting would collide with a live
   * stone; stopping would aim one version's binaries at another version's live
   * extent.
   */
  function refusedForVersionMismatch(db: GemStoneDatabase, type: 'stone' | 'netldi'): boolean {
    const refusal = processManager.versionMismatchRefusal(db, type);
    if (!refusal) return false;
    vscode.window.showErrorMessage(refusal);
    return true;
  }

  function databaseLifecycleDeps() {
    return {
      isStoneRunning: (name: string, version: string) =>
        processManager.isStoneRunning(name, version),
      isNetldiRunning: (name: string, version: string) =>
        processManager.isNetldiRunning(name, version),
      run: async (command: string, target: ServerTarget) => {
        await vscode.commands.executeCommand(command, target);
      },
    };
  }

  /** A database's whole-database state, read the same way the sidebar row and
   *  the panel's power button read it. */
  function actionFor(db: GemStoneDatabase): DatabaseAction {
    const external = processManager.getExternalServers(db);
    return databaseAction(
      databaseStatus(inspectDatabaseProcesses(db, processManager.getProcesses(), external)),
    );
  }

  /**
   * The database a whole-database command acts on when it was invoked without
   * a row — from the Command Palette, where there is nothing selected.
   *
   * Only the databases the action can actually be carried out on are offered.
   * The sidebar withholds Start/Stop through its `when` clauses and the panel
   * withholds its power button, so a palette listing everything would be the
   * one surface happy to run Stop on a database whose stone is already down —
   * or on one whose servers were started outside Jasper, which Jasper cannot
   * stop at all. It would also pay for that: the stop path probes the extents
   * and can put the holders question up before discovering there is nothing to
   * do.
   *
   * When nothing qualifies, say which of the two reasons it is rather than
   * showing an empty picker.
   */
  async function pickDatabase(
    placeHolder: string,
    wanted: DatabaseAction,
  ): Promise<GemStoneDatabase | undefined> {
    const databases = sysadminStorage.getDatabases();
    if (databases.length === 0) {
      vscode.window.showInformationMessage('No databases yet — create one from GemStone Admin.');
      return undefined;
    }
    const actions = new Map(databases.map((db) => [db, actionFor(db)]));
    const eligible = databases.filter((db) => actions.get(db) === wanted);
    if (eligible.length === 0) {
      const external = databases.filter((db) => actions.get(db) === 'External').length;
      const verb = wanted === 'Stopped' ? 'start' : 'stop';
      vscode.window.showInformationMessage(
        external === databases.length
          ? `No database to ${verb}: every one has servers running outside Jasper's ` +
              `environment, which Jasper cannot ${verb}. The Databases view offers to restart ` +
              `those under Jasper.`
          : `No database to ${verb}: every database is already ` +
              `${wanted === 'Stopped' ? 'running' : 'stopped'}` +
              (external > 0
                ? `, apart from ${external} running outside Jasper's environment.`
                : '.'),
      );
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      eligible.map((db) => ({
        label: db.config.stoneName,
        description: `${db.dirName} (${db.config.version})`,
        db,
      })),
      { placeHolder },
    );
    return picked?.db;
  }

  // Composed here so the panel module never imports a tree provider: it only
  // ever sees "something changed" events, whoever owns them.
  function databasesPanelDeps() {
    return {
      storage: sysadminStorage,
      versionManager,
      processManager,
      databaseManager,
      getLogins: () => storage.getLogins(),
      saveLogin: (login: GemStoneLogin) => storage.saveLogin(login),
      refreshAdminViews,
      sessionManager,
      stoneSessions,
      onAdminChange: [
        databaseProvider.onDidChangeTreeData,
        processWatcher.onDidChange,
        treeProvider.onDidChangeTreeData,
        onVersionsChanged.event,
      ],
      extensionUri: context.extensionUri,
    };
  }

  // ── Quick Setup ──────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('gemstone.quickSetup', () =>
      runQuickSetup({
        sysadminStorage,
        versionManager,
        databaseManager,
        processManager,
        loginStorage: storage,
        refreshAdminViews,
        refreshVersions,
        refreshLogins: () => treeProvider.refresh(),
      }),
    ),
  );

  // ── SysAdmin Commands ───────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('gemstone.refreshVersions', async () => {
      if (isWindows()) await recheckWsl();
      refreshVersions();
    }),

    // The version commands below are registered but deliberately NOT declared in
    // `contributes.commands`, so they stay out of the Command Palette. Each one
    // reads `item.version` from the row it was invoked on, and the Versions rows
    // now live in the Databases & Versions panel — typed into the palette they
    // arrive with no argument and throw. The panel invokes them by name.
    //
    // A cancel ends the download and unpack commands normally, with a message
    // saying what was cleaned up, and the Databases & Versions panel reads what
    // actually landed on disk to decide what comes next.
    vscode.commands.registerCommand('gemstone.downloadVersion', async (item: VersionTarget) => {
      const version = item.version;
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Downloading GemStone ${version.version}...`,
            cancellable: true,
          },
          (progress, token) => versionManager.download(version, progress, token),
        );
      } catch (e) {
        if (!(e instanceof InstallCancelledError)) throw e;
        vscode.window.showInformationMessage(e.message);
        refreshVersions();
        return;
      }
      vscode.window.showInformationMessage(`GemStone ${version.version} downloaded.`);
      refreshVersions();
    }),

    vscode.commands.registerCommand('gemstone.deleteDownload', async (item: VersionTarget) => {
      const confirmed = await vscode.window.showWarningMessage(
        `Delete download of GemStone ${item.version.version}?`,
        { modal: true },
        'Delete',
      );
      if (confirmed !== 'Delete') return;
      await versionManager.deleteDownload(item.version);
      refreshVersions();
    }),

    vscode.commands.registerCommand('gemstone.extractVersion', async (item: VersionTarget) => {
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Extracting GemStone ${item.version.version}...`,
            cancellable: true,
          },
          (progress, token) => versionManager.extract(item.version, progress, token),
        );
      } catch (e) {
        if (!(e instanceof InstallCancelledError)) throw e;
        vscode.window.showInformationMessage(e.message);
        refreshVersions();
        return;
      }
      vscode.window.showInformationMessage(`GemStone ${item.version.version} extracted.`);
      refreshVersions();
    }),

    vscode.commands.registerCommand('gemstone.deleteExtracted', async (item: VersionTarget) => {
      const confirmed = await vscode.window.showWarningMessage(
        `Delete extracted GemStone ${item.version.version}? This cannot be undone.`,
        { modal: true },
        'Delete',
      );
      if (confirmed !== 'Delete') return;
      await versionManager.deleteExtracted(item.version);
      refreshVersions();
    }),

    vscode.commands.registerCommand(
      'gemstone.unregisterLocalVersion',
      async (item: VersionTarget) => {
        const confirmed = await vscode.window.showWarningMessage(
          `Unregister local GemStone ${item.version.version}? This only removes the symlink, not the product directory.`,
          { modal: true },
          'Unregister',
        );
        if (confirmed !== 'Unregister') return;
        await versionManager.deleteExtracted(item.version);
        refreshVersions();
      },
    ),

    // Opens the product directory itself — see gemstone.openDbInFinder, which
    // does the same for a database. The two must not drift apart.
    vscode.commands.registerCommand('gemstone.openVersionFolder', (item: VersionTarget) => {
      const gsPath = sysadminStorage.getGemstonePath(item.version.version);
      if (gsPath) {
        void vscode.env.openExternal(vscode.Uri.file(gsPath));
      }
    }),

    vscode.commands.registerCommand('gemstone.openVersionTerminal', (item: VersionTarget) => {
      try {
        processManager.openVersionTerminal(item.version.version);
      } catch (e) {
        vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      }
    }),

    // The files a login needs for a version, without the server: the login page
    // and the GemStone manager both run this one command.
    vscode.commands.registerCommand('gemstone.downloadClient', async (item: VersionTarget) => {
      const version = item.version.version;
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Downloading the files for GemStone ${version}...`,
            cancellable: true,
          },
          (progress, token) => versionManager.downloadAndExtractClient(version, progress, token),
        );
      } catch (e) {
        showInstallOutcome(e, `Downloading the files for GemStone ${version} failed`);
        refreshVersions();
        return;
      }

      refreshVersions();
      vscode.window.showInformationMessage(`Jasper can now log in to GemStone ${version} stones.`);
    }),

    vscode.commands.registerCommand('gemstone.openClientFolder', (item: VersionTarget) => {
      const clientPath = sysadminStorage.getClientPath(item.version.version);
      if (clientPath) {
        vscode.env.openExternal(vscode.Uri.file(clientPath));
      }
    }),

    vscode.commands.registerCommand('gemstone.deleteClient', async (item: VersionTarget) => {
      const version = item.version.version;
      const confirmed = await vscode.window.showWarningMessage(
        `Delete the files Jasper downloaded to log in to GemStone ${version}?`,
        {
          modal: true,
          detail: 'A full install of this version, if there is one, is not touched.',
        },
        'Delete',
      );
      if (confirmed !== 'Delete') return;
      const clientGci = sysadminStorage.getClientGciPath(version);
      await versionManager.deleteClientExtracted(item.version);
      // Jasper no longer registers client files, but earlier versions did on Windows.
      // One pointing into the folder just deleted would send the next login to a
      // missing file instead of offering the download again.
      if (clientGci && storage.getGciLibraryPath(version) === clientGci) {
        await storage.removeGciLibraryPath(version);
      }
      refreshVersions();
    }),

    // ── The Databases & Versions panel ────────────────────────────────────
    // Two doors into one panel: Manage… lands on the lists, New Database lands
    // in the form. Both are the same tab — a second one would mean two places
    // showing the same databases.
    vscode.commands.registerCommand('gemstone.showDatabasesPanel', () =>
      DatabasesPanel.show(databasesPanelDeps()),
    ),
    vscode.commands.registerCommand('gemstone.newDatabase', () =>
      DatabasesPanel.show(databasesPanelDeps(), false, true),
    ),

    vscode.commands.registerCommand('gemstone.deleteDatabase', async (node: DatabaseNode) => {
      if (node?.kind !== 'database') return;
      const deleted = await databaseManager.deleteDatabase(node.db);
      if (deleted) {
        refreshAdminViews();
      }
    }),

    // The counterpart of Delete for a registered database: there is nothing of
    // Jasper's to delete but the record, and nothing of the installation's that
    // Jasper should. Delete itself refuses a registered database and points here.
    vscode.commands.registerCommand('gemstone.unregisterDatabase', async (node: DatabaseNode) => {
      if (node?.kind !== 'database') return;
      if (await databaseManager.unregisterDatabase(node.db)) {
        refreshAdminViews();
      }
    }),

    vscode.commands.registerCommand('gemstone.refreshDatabases', () => {
      refreshAdminViews();
    }),

    // The folder everything under Databases & Versions is found in. Registered
    // as a command because the Settings editor renders a string setting as a
    // text box and offers no folder picker — the setting's own description
    // links here, and the panel's buttons come through the same door.
    vscode.commands.registerCommand('gemstone.chooseRootPath', async () => {
      if (await chooseRootFolder()) refreshAdminViews();
    }),

    // ── Whole-database start/stop ─────────────────────────────────────────
    // One action for a database's Stone and NetLDI together. Registered rather
    // than kept inside the Databases & Versions panel so its power button, the
    // Databases sidebar's database rows and the Command Palette all do the same
    // thing. The per-server commands below still do the work, so this inherits
    // their preconditions, password prompts and messages.

    vscode.commands.registerCommand('gemstone.startDatabase', async (node?: DatabaseNode) => {
      const db =
        node?.kind === 'database'
          ? node.db
          : await pickDatabase('Start which database?', 'Stopped');
      if (!db) return;
      await bringUpDatabase(db, databaseLifecycleDeps());
      refreshAdminViews();
    }),

    vscode.commands.registerCommand('gemstone.stopDatabase', async (node?: DatabaseNode) => {
      const db =
        node?.kind === 'database' ? node.db : await pickDatabase('Stop which database?', 'Running');
      if (!db) return;
      // Before either server goes: get Jasper's own sessions out and confirm
      // their gems have exited, so nothing is left holding the extents when the
      // stone stops.
      if (!(await goAheadWithStop(await clearSessionsBeforeStop(db), stopQuestions(db)))) return;
      await takeDownDatabase(db, databaseLifecycleDeps(), { sessionsCleared: true });
      refreshAdminViews();
    }),

    vscode.commands.registerCommand('gemstone.startStone', async (node: DatabaseNode) => {
      if (node?.kind !== 'stone') return;
      if (refusedForVersionMismatch(node.db, 'stone')) return;
      if (!(await ensureStonePreconditions())) return;
      try {
        await processManager.startStone(node.db);
        vscode.window.showInformationMessage(`Stone "${node.db.config.stoneName}" started.`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // ProcessManager has already named the processes holding the extent, if
        // that is what went wrong. It is a list, so it needs the modal — a
        // notification would clip it to its first line — and a terminal on
        // those PIDs is the next thing the user wants either way.
        if (isExtentLocked(msg)) {
          const holders = (await processManager.findExtentHolders(node.db)) ?? [];
          const pick = await vscode.window.showErrorMessage(
            msg,
            { modal: true },
            ...(holders.length > 0 ? [SHOW_IN_TERMINAL] : []),
          );
          if (pick === SHOW_IN_TERMINAL) openTerminalOnHolders(node.db, holders);
        } else {
          vscode.window.showErrorMessage(msg);
        }
      }
      refreshAdminViews();
    }),

    vscode.commands.registerCommand(
      'gemstone.stopStone',
      // `ServerTarget` is what the whole-database stop passes, and it is where
      // `sessionsCleared` is declared and explained. Widening to it here keeps
      // the flag's one declaration doing the work rather than restating it.
      async (node: DatabaseNode | ServerTarget) => {
        if (node?.kind !== 'stone') return;
        if (refusedForVersionMismatch(node.db, 'stone')) return;
        const db = node.db;
        const stoneName = db.config.stoneName;

        // Sessions go before the stone does. A stone stopped out from under a live
        // gem leaves that gem holding the extent, and the database then refuses to
        // start again — so this is the one step that must not be skipped. The
        // whole-database stop has already done it when it says so; a tree row
        // carries no such promise, so the `in` guard reads as "not cleared".
        if (!('sessionsCleared' in node && node.sessionsCleared)) {
          const attached = await clearSessionsBeforeStop(db);
          if (!(await goAheadWithStop(attached, stopQuestions(db)))) return;
        }

        // Only DataCurator is guaranteed to have shutdown permission, and stopstone
        // needs its password. Prefer the stored DataCurator login for this stone.
        const target = {
          gem_host: 'localhost',
          stone: stoneName,
          gs_user: 'DataCurator',
          // The same NetLDI spelling `buildDataCuratorLogin` uses, so the login
          // Jasper created for this database is the one found here — a
          // registered database's login addresses its NetLDI by port.
          netldi: loginNetldiTarget(db.config),
        };
        const adminLogin = storage.getLogins().find((l) => sameLoginTarget(l, target));

        const outcome = await runStopStone({
          stoneName,
          hasAdminLogin: adminLogin !== undefined,
          storedPassword: async () => {
            if (!adminLogin) return undefined;
            if (adminLogin.gs_password) return adminLogin.gs_password;
            if (adminLogin.password_in_keychain) {
              return (
                (
                  await getLoginPasswords(
                    context.secrets,
                    adminLogin,
                    "You'll be asked for DataCurator's password.",
                  )
                ).gs_password || undefined
              );
            }
            return undefined;
          },
          stopStone: async (password) => {
            try {
              await processManager.stopStone(db, password);
              return { ok: true, message: '' };
            } catch (e) {
              return { ok: false, message: e instanceof Error ? e.message : String(e) };
            }
          },
          promptPassword: async () =>
            await vscode.window.showInputBox({
              prompt: `DataCurator password to stop "${stoneName}"`,
              password: true,
              ignoreFocusOut: true,
            }),
          chooseEscalation: async (reason) => {
            const pick = await vscode.window.showWarningMessage(
              `${reason}\n\nEnter the DataCurator password, or force-stop the stone (it will recover from the transaction log on next start).`,
              { modal: true },
              'Enter Password',
              'Force Stop',
            );
            return pick === 'Enter Password'
              ? 'password'
              : pick === 'Force Stop'
                ? 'kill'
                : 'cancel';
          },
          forceKill: async () => {
            // Before the signal, not after: a SIGKILLed stone cannot tell its gems
            // to exit, and one that outlives it holds the extent open against the
            // next start. The user has chosen Force Stop by this point, so there
            // is no cancel left to undo.
            await reapSessionsOf(db);
            const result = await processManager.forceKillStone(db);
            if (!result.killed) vscode.window.showErrorMessage(result.reason);
            return result.killed;
          },
        });

        // A graceful stopstone ends the gems on the server side, but says nothing
        // to this side — so the sessions have to be cleared here too, or the views
        // go on listing sessions whose stone is gone.
        if (outcome === 'stopped' || outcome === 'killed') await reapSessionsOf(db);

        if (outcome === 'stopped') {
          vscode.window.showInformationMessage(`Stone "${stoneName}" stopped.`);
        } else if (outcome === 'killed') {
          vscode.window.showWarningMessage(
            `Stone "${stoneName}" force-stopped; it will recover from its transaction log on next start.`,
          );
        }
        refreshAdminViews();
      },
    ),

    vscode.commands.registerCommand('gemstone.startNetldi', async (node: DatabaseNode) => {
      if (node?.kind !== 'netldi') return;
      if (refusedForVersionMismatch(node.db, 'netldi')) return;
      try {
        await processManager.startNetldi(node.db);
        vscode.window.showInformationMessage(`NetLDI "${node.db.config.ldiName}" started.`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        vscode.window.showErrorMessage(msg);
      }
      refreshAdminViews();
    }),

    vscode.commands.registerCommand('gemstone.stopNetldi', async (node: DatabaseNode) => {
      if (node?.kind !== 'netldi') return;
      if (refusedForVersionMismatch(node.db, 'netldi')) return;
      try {
        await processManager.stopNetldi(node.db);
        vscode.window.showInformationMessage(`NetLDI "${node.db.config.ldiName}" stopped.`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        vscode.window.showErrorMessage(msg);
      }
      refreshAdminViews();
    }),

    // Offered on a row the tree marks as "Running outside Jasper". The same
    // reconcile the login path runs, reachable without waiting for a connect to
    // fail — a user who has just seen the tree explain the state should be able
    // to act on it there.
    vscode.commands.registerCommand(
      'gemstone.restartExternalServers',
      async (node: DatabaseNode) => {
        if (node?.kind !== 'stone' && node?.kind !== 'netldi') return;
        const db = node.db;
        // The row was rendered from the last refresh, and the user may have
        // dealt with the server by hand since. Re-read before stopping
        // anything, so the PIDs acted on are the ones alive now.
        processManager.refreshProcesses();
        const finding = processManager.getExternalServers(db);
        if (!hasExternalServer(finding)) {
          vscode.window.showInformationMessage(
            `Nothing to reconcile: "${db.config.stoneName}" has no servers running outside Jasper's environment.`,
          );
          refreshAdminViews();
          return;
        }
        const outcome = await reconcileExternalServers(
          db,
          finding,
          describeExternalServers(db, finding, sysadminStorage.getRootPath()),
          {
            // No login is being retried here, so the dialog must not offer to
            // connect — the row's action restarts and stops there.
            confirm: (r) => confirmReconcileExternalServers(r, { connects: false }),
            stopExternal: (d, server) => processManager.stopExternalServer(d, server),
            killExternal: (server) => processManager.killHostServer(server),
            report: () => {
              /* no surrounding progress notification here; the Admin channel has the detail */
            },
            showError: (m) => void vscode.window.showErrorMessage(m),
          },
        );
        if (outcome.kind === 'stopped') {
          // Restart under Jasper's environment, which is the whole point: both
          // servers now land in Jasper's own locks directory.
          if (await ensureStonePreconditions()) {
            // Started independently, and an "already running" is not a failure:
            // when only the netldi was external, the stone is still up under
            // Jasper and startstone exits non-zero. Letting that abort the
            // sequence would leave the one server that actually needed starting
            // down, and tell the user the restart failed. Same rule the login
            // recovery path uses.
            const startFailure = async (
              start: () => Promise<string>,
            ): Promise<string | undefined> => {
              try {
                await start();
                return undefined;
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                return isAlreadyRunning(msg) ? undefined : msg;
              }
            };
            const failure =
              (await startFailure(() => processManager.startStone(db))) ??
              (await startFailure(() => processManager.startNetldi(db)));
            if (failure) {
              vscode.window.showErrorMessage(failure);
            } else {
              vscode.window.showInformationMessage(
                `"${db.config.stoneName}" restarted under Jasper's environment.`,
              );
            }
          }
        }
        refreshAdminViews();
      },
    ),

    vscode.commands.registerCommand('jasper.openMcpInspector', () => {
      const port = readMcpSetting<number>('httpPort', DEFAULT_MCP_HTTP_PORT);
      openMcpInspector(`https://127.0.0.1:${port}/sse`, inspectorTerminal, {
        extraCaCertPath: certPathForTrust,
      });
    }),

    // Opens the folder, rather than selecting it inside its parent as
    // `revealFileInOS` does — the same thing Open in File Manager does for a
    // version, and what someone asking for a database's folder means. Sharing
    // one mechanism also means both land the same way relative to the editor
    // window; they used to differ, one arriving in front and one behind.
    vscode.commands.registerCommand('gemstone.openDbInFinder', (node: DatabaseNode) => {
      if (!node || node.kind !== 'database') return;
      void vscode.env.openExternal(vscode.Uri.file(node.db.path));
    }),

    // The one backup that needs no session: copy a stopped database's extents
    // into its own backups folder. The other two (logical, and the online extent
    // snapshot) both run through a live session, so neither can be taken of a
    // database that is simply sitting there stopped.
    vscode.commands.registerCommand('gemstone.offlineExtentBackup', async (node: DatabaseNode) => {
      if (!node || node.kind !== 'database') return;
      await databaseManager.offlineExtentBackup(node.db);
      refreshAdminViews();
    }),

    vscode.commands.registerCommand('gemstone.openDbTerminal', (node: DatabaseNode) => {
      if (!node || node.kind !== 'database') return;
      processManager.openTerminal(node.db);
    }),

    vscode.commands.registerCommand('gemstone.createLoginFromDb', async (node: DatabaseNode) => {
      if (!node || node.kind !== 'database') return;
      const db = node.db;
      // A registered database's NetLDI port is read live rather than taken from
      // the record: it changes every time that NetLDI is restarted without one
      // being asked for, and a login carrying yesterday's port fails with a
      // bare connection abort. Observing it also corrects the record, so the
      // next start can pin the same port. A no-op for a created database, whose
      // logins address their NetLDI by name.
      processManager.refreshProcesses();
      const livePort = processManager.netldiPortFor(db);
      const config =
        livePort !== undefined ? databaseManager.recordNetldiPort(db, livePort) : db.config;
      const login = buildDataCuratorLogin(config);
      // Auto-detect GCI library path
      // On Windows, the sysadmin install is Linux (in WSL) and only has .so files.
      // The Windows .dll must be provided separately via the login editor.
      if (!isWindows()) {
        // A registered database's own product tree, before any tree Jasper
        // happens to have installed under the same version number: the client
        // library has to come from the installation the stone actually runs.
        const gsPath =
          registeredPaths(db.config)?.productPath ??
          sysadminStorage.getGemstonePath(db.config.version);
        if (gsPath) {
          const ext = process.platform === 'darwin' ? 'dylib' : 'so';
          const libPath = path.join(gsPath, 'lib', `libgcits-${db.config.version}-64.${ext}`);
          if (fs.existsSync(libPath)) {
            await storage.setGciLibraryPath(db.config.version, libPath);
          }
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: unhandled floating promise; needs investigation to decide await vs. void vs. .catch before this rule is enabled repo-wide
      LoginEditorPanel.show(storage, context.secrets, treeProvider, login, sysadminStorage);
    }),

    vscode.commands.registerCommand('gemstone.refreshProcesses', () => {
      processWatcher.refresh();
    }),

    vscode.commands.registerCommand('gemstone.deleteStaleLock', async (item: ProcessTarget) => {
      if (!item || item.process.responding) return;
      const report = processManager.inspectStaleLock(item.process);
      if (!report.safe) {
        vscode.window.showWarningMessage(report.reason);
        return;
      }
      const confirm = await vscode.window.showWarningMessage(
        `${report.reason}\n\nDelete ${report.lockPath}?`,
        { modal: true },
        'Delete Lock',
      );
      if (confirm !== 'Delete Lock') return;
      if (processManager.deleteStaleLock(report.lockPath)) {
        vscode.window.showInformationMessage(`Removed stale lock for ${item.process.name}.`);
        processWatcher.refresh();
      } else {
        vscode.window.showErrorMessage(
          `Failed to remove ${report.lockPath}. Check filesystem permissions.`,
        );
      }
    }),

    vscode.commands.registerCommand('gemstone.copyNetldiHost', async (item: ProcessTarget) => {
      // Only NetLDI items surface this command (package.json menu filter),
      // but guard anyway since commands can be invoked programmatically.
      if (!item || item.process.type !== 'netldi') return;
      const net = await ensureWslNetworkInfo();
      const host = net.netldiHost;
      if (!host) {
        vscode.window.showWarningMessage(
          'Could not determine a host for WSL — try running NetLDI and refreshing, or check WSL is reachable.',
        );
        return;
      }
      await vscode.env.clipboard.writeText(host);
      const portSuffix = item.process.port ? ` (port ${item.process.port})` : '';
      vscode.window.showInformationMessage(`Copied ${host}${portSuffix} to clipboard.`);
    }),

    vscode.commands.registerCommand('gemstone.replaceExtent', async (node: DatabaseNode) => {
      if (node?.kind !== 'stone') return;
      const replaced = await databaseManager.replaceExtent(node.db);
      if (replaced) {
        refreshAdminViews();
      }
    }),

    vscode.commands.registerCommand(
      'gemstone.fullLogicalBackup',
      async (item?: GemStoneSessionItem) => {
        // A full backup runs over GCI against the connected stone, so it operates
        // on a specific session: the one clicked in the Sessions tree, or the
        // selected session when invoked from the palette.
        const session = item ? item.activeSession : sessionManager.getSelectedSession();
        if (!session) {
          vscode.window.showInformationMessage(
            'No GemStone session to back up. Connect a session first.',
          );
          return;
        }
        await runLogicalBackup({
          execute: (code) => queries.executeFetchString(session, code),
          runBackup: (code) =>
            queries.executeFetchStringNb(
              session,
              'gemstone.fullLogicalBackup',
              code,
              undefined,
              true,
            ),
          stoneName: session.login.stone,
        });
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.onlineExtentBackup',
      async (item?: GemStoneSessionItem | DatabaseNode) => {
        // Two entry points: the Sessions view (a GemStoneSessionItem) and the
        // running Stone node in the Databases view (a 'stone' DatabaseNode).
        // Either way this runs against one live session — copying live extents
        // needs host-filesystem access to them, so it only works for a
        // Jasper-managed local stone. The WSL lookup comes first: the session
        // lookup's this-machine test reads the cached WSL address.
        await ensureWslNetworkInfo();
        const resolved = resolveExtentBackupSession(
          item,
          sessionManager.getSessions(),
          sessionManager.getSelectedSession(),
        );
        if ('needLogin' in resolved) {
          vscode.window.showWarningMessage(
            'An online extent backup runs over a live session on the stone. ' +
              `Log in to "${resolved.needLogin}" first, then try again.`,
            { modal: true },
          );
          return;
        }
        if ('noSession' in resolved) {
          vscode.window.showInformationMessage(
            'No GemStone session to back up. Connect a session first.',
          );
          return;
        }
        const session = resolved.session;
        const db = databaseOnThisMachine(session.login, sysadminStorage.getDatabases());
        if (!db) {
          vscode.window.showErrorMessage(
            `Online extent backup copies the stone's extent files, so it needs a Jasper-managed ` +
              `database on this machine, but ${noDatabaseOnThisMachineReason(session.login)}. ` +
              'Use Full Logical Backup instead.',
            { modal: true },
          );
          return;
        }
        // A registered database's extents are the installation's, under a data
        // directory Jasper's record has no copy of — `db.path/data` does not
        // exist for one. Refused with the same reason the offline copy gives,
        // rather than run against a directory that is not there and report an
        // empty backup as a successful one. Making it work needs the extent list
        // read off the running stone or the recorded conf file:
        // https://github.com/GemTalk/Jasper/issues/562
        if (isRegisteredDatabase(db)) {
          vscode.window.showErrorMessage(
            `${registeredRefusal('back up the extents of', db.config.stoneName)} ` +
              `Use Full Logical Backup instead.`,
            { modal: true },
          );
          return;
        }
        const backedUp = await runOnlineExtentBackup({
          execute: (code) => queries.executeFetchString(session, code),
          stoneName: session.login.stone,
          dbPath: db.path,
          dataDir: path.join(db.path, 'data'),
          listDataFiles: (dir) => wslReaddirSync(dir),
          ensureDir: (dir) => wslMkdirSync(dir, { recursive: true }),
          copyFile: (src, dst) => wslImportFileSync(src, dst),
          fileExists: wslExistsSync,
        });
        if (backedUp) refreshAdminViews();
      },
    ),

    vscode.commands.registerCommand(
      'gemstone.fullLogicalRestore',
      async (item?: GemStoneSessionItem | BackupFileTarget) => {
        // Reached from a Sessions view row, the Databases panel's "Restore from"
        // on a backup, or the palette; resolveRestoreSession says which session.
        // Before the lookup: its this-machine test reads the cached WSL address.
        await ensureWslNetworkInfo();
        const resolved = resolveRestoreSession(
          item,
          sessionManager.getSessions(),
          sessionManager.getSelectedSession(),
        );
        if ('needLogin' in resolved) {
          vscode.window.showWarningMessage(
            `A full logical restore runs over a live session (it needs your login to reconnect ` +
              `through the stone restart). Log in to "${resolved.needLogin}" first, then try again.`,
            { modal: true },
          );
          return;
        }
        if ('needActive' in resolved) {
          vscode.window.showWarningMessage(
            `A restore from the Databases panel runs over the active session. In Logins & Sessions, ` +
              `use Select as Active Session on your session on "${resolved.needActive}", then try again.`,
            { modal: true },
          );
          return;
        }
        if ('noSession' in resolved) {
          vscode.window.showInformationMessage(
            'No GemStone session to restore. Connect a session to the stone you want to restore first.',
          );
          return;
        }
        const { session, chosenBackupName } = resolved;

        // Restore also needs a locally-managed database (it must run on the
        // stone's own host).
        const db = databaseOnThisMachine(session.login, sysadminStorage.getDatabases());
        if (!db) {
          vscode.window.showErrorMessage(
            `Full logical restore currently requires a database created through Jasper's Databases ` +
              `panel on this machine — it needs to stop/start the stone and locate its extent, which ` +
              `Jasper only knows how to do for databases it manages — but ` +
              `${noDatabaseOnThisMachineReason(session.login)}.`,
            { modal: true },
          );
          return;
        }

        // Capture what we need before the session is torn down. The transient
        // restore logins reuse `session`, whose GciLibrary outlives the logout.
        const harvested = session.login;
        const sessionId = session.id;
        const managed = db;
        const dataDir = path.join(managed.path, 'data');
        const gsPath = sysadminStorage.getGemstonePath(managed.config.version);

        const toRestoreSession = (t: {
          session: ActiveSession;
          logout: () => void;
        }): RestoreSession => ({
          run: (label, code) =>
            queries.executeFetchStringNb(t.session, label, code, undefined, true),
          logout: t.logout,
        });

        const restored = await runLogicalRestore({
          stoneName: managed.config.stoneName,
          hasFileControl: () =>
            hasFileControlPrivilege((code) => queries.executeFetchString(session, code)),
          listBackupFiles: () => {
            const execute = (code: string) => queries.executeFetchString(session, code);
            return serverBackupFilePaths(execute, backupFolderInServer(execute));
          },
          chosenBackupName,
          closeCurrentSession: async () => {
            await sessionManager.logout(sessionId, false, 'a backup is being restored');
          },
          stopStone: async () => {
            // The logout returns before the stone finishes deregistering our gem,
            // so stopstone (which logs in itself to request shutdown) can still see
            // our just-closed session and refuse with "Other users logged in" (exit
            // 13). Retry briefly to ride out that deregistration lag; a genuine
            // other-user situation simply fails after the retries with that message.
            let lastErr: unknown;
            for (let attempt = 0; attempt < 6; attempt++) {
              try {
                await processManager.stopStone(managed);
                return;
              } catch (e) {
                lastErr = e;
                await new Promise((resolve) => setTimeout(resolve, 1500));
              }
            }
            throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
          },
          startStone: async () => {
            await processManager.startStone(managed);
          },
          copyCurrentExtentAside: async (fileName) => {
            const destPath = path.join(managed.path, 'backups', 'backupExtents', fileName);
            wslMkdirSync(path.dirname(destPath), { recursive: true });
            wslImportFileSync(path.join(dataDir, 'extent0.dbf'), destPath);
            return destPath;
          },
          swapInFreshExtent: async () => {
            if (!gsPath) {
              throw new Error(
                `GemStone ${managed.config.version} installation not found; cannot obtain a fresh extent.`,
              );
            }
            const pristine = path.join(gsPath, 'bin', 'extent0.dbf');
            if (!wslExistsSync(pristine)) {
              throw new Error(`Fresh extent not found at ${pristine}.`);
            }
            for (const entry of wslReaddirSync(dataDir)) {
              if (entry.toLowerCase().endsWith('.dbf')) {
                wslUnlinkSync(path.join(dataDir, entry));
              }
            }
            const dest = path.join(dataDir, 'extent0.dbf');
            wslImportFileSync(pristine, dest);
            wslChmodSync(dest, 0o644);
          },
          loginAsDefaultAdmin: async () =>
            toRestoreSession(
              sessionManager.loginTransient(
                { ...harvested, gs_user: 'DataCurator', gs_password: DEFAULT_GS_PW },
                session,
              ),
            ),
          loginAsSessionUser: async () =>
            toRestoreSession(sessionManager.loginTransient(harvested, session)),
        });

        if (restored) {
          // Best-effort: re-establish the user's normal interactive session (the
          // restored repo carries the real accounts again). If it fails, the
          // success toast already told the user to reconnect manually.
          const libraryPath = storage.getGciLibraryPath(harvested.version);
          if (libraryPath) {
            try {
              const s = sessionManager.login(harvested, libraryPath);
              refreshEnhancedInspectorAvailable(s);
            } catch {
              /* user reconnects manually */
            }
          }
          refreshAdminViews();
        }
      },
    ),
  );

  finishTelemetry();
}

export function deactivate(): Thenable<void> | undefined {
  stopAllSeasideServers();
  if (fileInManager) {
    fileInManager.dispose();
  }
  if (exportManager) {
    exportManager.dispose();
  }
  if (sessionManager) {
    sessionManager.dispose();
  }
  if (!client) return undefined;
  return client.stop();
}

export async function openTextEditorOn(uri: vscode.Uri) {
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: false });
  } catch (error) {
    await logJasperError(`Failed to open text editor on ${uri.toString()}`, 'Editor', error);
  }
}

export async function closeTextEditorOn(uri: vscode.Uri) {
  const uriString = uri.toString();
  await Promise.all(
    textEditorsOn(uriString).map(async (tab) => {
      try {
        await vscode.window.tabGroups.close(tab);
      } catch (error) {
        await logJasperError(`Failed to close text editor on ${uriString}`, 'Editor', error);
      }
    }),
  );
}

function textEditorsOn(uriString: string) {
  return vscode.window.tabGroups.all.flatMap((tabGroup) =>
    tabGroup.tabs.filter((tab) => isTextEditorFor(tab, uriString)),
  );
}

function isTextEditorFor(tab: vscode.Tab, uriString: string) {
  return tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uriString;
}
