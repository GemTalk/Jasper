// Client-side MCP tool registration: exposes GemStone operations to AI tools
// (Claude Desktop, Claude Code) over the in-extension MCP server.
// Full design: docs/mcp-server.md
import { REFRESH_TOOL_DESCRIPTION, SESSION_STATUS_CODE } from './mcpSharedText';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ActiveSession } from './sessionManager';
import * as queries from './browserQueries';
import { NbCancelledError } from './nbRunner';
import { announceMethodsChanged } from './methodsChanged';
import {
  assistantCodeExecutor,
  classDiagramExecutor,
  scanExecutor,
} from './assistant/queries/scanExecutor';
import { autoCommitAfterWrite } from './autoCommit/autoCommitRunner';
import { isAutoCommitArmed } from './autoCommit/autoCommitState';
import * as sunit from './sunitQueries';
import * as python from './pythonQueries';
import { executeCodeRaised, wrapExecuteCode } from './queries/executeCode';
import type { TestRunResult } from './queries/runTestMethod';
import type { AssistantTestTarget } from './sunitTestController';
import type { TestFailureDetails } from './queries/describeTestFailure';
import { withMcpErrorMap } from './mcpZodErrorMap';
import {
  approvalNeededFor,
  Approvals,
  ASK_APPROVAL_TOOL,
  AskApproval,
  callKey,
  deniedText,
} from './assistant/assistantGuard';
import { drainTranscript } from './transcriptSink';
import { appendTranscriptOutput } from './transcriptChannel';
import { VIEW_REFRESH_CODE } from './queries/transactionMode';
import { searchMethodSourceAsync } from './queries/methodSearch';
import { compareMethods } from './methodOrder';
import { createSessionTransactions, type SessionTransactions } from './sessionTransactions';
import { transactionFailure } from './sessionCommitAbort';
import { savedClassDefinitionText } from './queries/saveClassDefinition';
import type { MethodSearchResult } from './queries/methodSearch';
import { methodsFromCode } from './assistant/queries/methodsFromCode';
import {
  MethodNote,
  methodNoteKey,
  startingPointNotes,
  startingPoints,
} from './assistant/queries/startingPoints';
import { classesFromCode } from './assistant/queries/classesFromCode';
import { ClassChain, HIERARCHY_LIMIT, superclassChains } from './assistant/queries/hierarchy';
import { TABLE_ROW_LIMIT, tableFromCode } from './assistant/queries/tableFromCode';
import { Profile, profileFromCode } from './assistant/queries/profileFromCode';
import type { NbQueryExecutor } from './queries/types';
import { hotMethods, measurableMethods, percent } from './assistant/answerFormats';
import {
  COLOUR_BY,
  type ColourBy,
  type Colouring,
  readMethodMeasures,
} from './assistant/queries/methodMeasures';
import type { TableRow } from './assistant/answerFormats';
import { checkExample } from './assistant/queries/checkExample';
import { classMethodsCode } from './assistant/queries/classMethodsCode';
import { FoundStep, matchTrail, trailMethods } from './assistant/queries/trail';
import { HIGHLIGHT_LIMIT, LocatedHighlight, locateHighlights } from './assistant/highlightPlaces';
import {
  INSPECTED_PRINT_LIMIT,
  InspectedObject,
  inspectObject,
  inspectedReply,
  objectFromCode,
} from './assistant/queries/objectFromCode';
import {
  pathToRoot,
  referencesReply,
  referrers,
  rootPathReply,
} from './assistant/queries/referrers';
import { LISTED_VALUE_CHARS, type FrameMark } from './debugger/frameMarks';
import { DEFAULT_MAX_FIELD_CHARS } from './queries/dumpPayload';
import { fetchObjectHeaderAsync } from './basicInspector/queries/basicInspectorQueries';
import type { FoundReferences, FoundRootPath } from './assistant/answerFormats';
import {
  PROPOSAL_LIMIT,
  Proposal,
  joinPart,
  missingParts,
  partsNamed,
} from './assistant/proposedChanges';
import {
  ChangeSpec,
  MoveSpec,
  readClassMove,
  readProposal,
  rereadProposal,
  rereadProposalNb,
} from './assistant/queries/proposalSources';
import {
  CALL_GRAPH_LIMIT,
  CallGraph,
  callGraphFromCalls,
  parseMethodRef,
} from './assistant/queries/callGraph';
import { SEQUENCE_LIMIT, Sequence, sequenceFromSteps } from './assistant/queries/sequence';
import { CARDS_LIMIT, MethodCards, cardsFromNamed } from './assistant/queries/methodCards';
import {
  TOUR_LIMIT,
  Toured,
  callGraphPlaces,
  classDiagramPlaces,
  keptStops,
  lightTour,
  missedSentence,
} from './assistant/tour';
import {
  CLASS_DIAGRAM_LIMIT,
  ClassDiagram,
  readClassDiagram,
} from './assistant/queries/classDiagram';
import type { ClassNameEntry } from './queries/getAllClassNames';
import { findRefactoringTarget, type FoundClass } from './assistant/queries/refactoringTarget';
import {
  type AssistantRefactoring,
  newInstVarNameProblem,
  newSelectorProblem,
  newClassNameProblem,
  newClassVarNameProblem,
  newComponentClassNameProblem,
  newInstVarProblem,
  hoistFor,
  signatureRowsFor,
  moveDestinationsFor,
  splitInstVarsFor,
} from './assistant/refactorings';
import { analyzeChangeSignature } from './refactoring/queries/previewChangeSignature';
import { parseAnalysis as parseSignatureAnalysis } from './refactoring/changeSignaturePreview';
import {
  analyzeExtractSuperclass,
  candidatesForExtractSuperclass,
} from './refactoring/queries/previewExtractSuperclass';
import {
  parseAnalysis as parseExtractAnalysis,
  parseCandidates as parseExtractCandidates,
} from './refactoring/extractSuperclassPreview';
import {
  analyzeSplitClass,
  candidatesForSplitClass,
} from './refactoring/queries/previewSplitClass';
import {
  parseAnalysis as parseSplitAnalysis,
  parseCandidates as parseSplitCandidates,
} from './refactoring/splitClassPreview';

/** How the assistant writes an example of using a class. */
const EXAMPLE_CODE =
  'Write 2 to 4 expressions, separated by blank lines, each a one-line comment saying what to ' +
  'do with it and what kind of object it answers (e.g. "Display It: a Dictionary"), then the ' +
  'expression. Do not write the results themselves: the user sees the real ones.';

/** More classes than this, and a class list with methods leaves out where reading starts. */
const MAX_CLASSES_NOTED = 20;

/**
 * What a tool needs to change what Jasper shows. Each answers a sentence for the model. Optional
 * in registerMcpTools: without it (tests, a window with no GemStone Search) the tools are not
 * offered.
 */
export interface McpUiHooks {
  showRegexSearch(pattern: string): Promise<string>;
  showMethodList(
    title: string,
    methods: MethodSearchResult[],
    highlight?: string[],
    notes?: ReadonlyMap<string, MethodNote>,
  ): Promise<string>;
  /** With `methods`, each class's methods are listed under it, with `notes` as showMethodList. */
  showClassList(
    title: string,
    classes: ClassNameEntry[],
    methods?: MethodSearchResult[],
    notes?: ReadonlyMap<string, MethodNote>,
  ): Promise<string>;
  /** `classes` drawn as a tree from Object, each under its superclass (`chains`). */
  showHierarchy(title: string, classes: ClassNameEntry[], chains: ClassChain[]): Promise<string>;
  /** The methods to read, in order, to see how something works, each with its note. */
  showTrail(title: string, steps: FoundStep[]): Promise<string>;
  /** Changes to the user's code, read from session `sessionId`, for the user to review as diffs
   *  and apply there; nothing compiles until they do. */
  showProposal(proposal: Proposal, sessionId: number): Promise<string>;
  /** Code in `method` marked in its editor, each piece with its note; `source` is what was read,
   *  from session `sessionId`. */
  showCodeHighlights(
    title: string,
    method: MethodSearchResult,
    source: string,
    highlights: LocatedHighlight[],
    sessionId: number,
  ): Promise<string>;
  /** The stack a Debugger on session `sessionId` is stopped at, or one of its frames. */
  readDebuggerStack(sessionId: number, stack?: string, frame?: number): Promise<string>;
  /** Frames of that stack marked in the Debugger, each with its note. */
  markDebuggerFrames(
    title: string,
    stack: string,
    marks: FrameMark[],
    sessionId: number,
  ): Promise<string>;
  /** What points at one object, as a graph in a tab of its own. */
  showReferences(title: string, found: FoundReferences): Promise<string>;
  /** Why one object is alive: the chain from a root to it, as a graph in a tab of its own. */
  showRootPath(title: string, found: FoundRootPath): Promise<string>;
  /** Bring Jasper's views up to the view a repository scan's own abort moved `session` to.
   *  Called after every scan, even one that failed, since the abort may already have run. */
  afterScan(session: ActiveSession): Promise<void>;
  /** An object open in the inspector the user chose, read from session `sessionId`. */
  showObject(title: string, object: InspectedObject, sessionId: number): Promise<string>;
  /** Methods and the calls between them as a graph, in a tab of its own. */
  showCallGraph(
    title: string,
    subtitle: string | undefined,
    graph: CallGraph & Toured,
    colouring?: Colouring,
  ): Promise<string>;
  /** Steps between methods, in order, as a sequence diagram in a tab of its own. */
  showSequence(
    title: string,
    subtitle: string | undefined,
    sequence: Sequence & Toured,
  ): Promise<string>;
  /** Methods as cards on a canvas, with lines between them, in a tab of its own, read from
   *  session `sessionId`; clicking a message in a card opens the method it runs as a card. */
  showMethodCards(
    title: string,
    subtitle: string | undefined,
    cards: MethodCards,
    sessionId: number,
  ): Promise<string>;
  /** Classes and how they relate as a diagram, in a tab of its own. */
  showClassDiagram(
    title: string,
    subtitle: string | undefined,
    diagram: ClassDiagram & Toured,
    colouring?: Colouring,
  ): Promise<string>;
  /** The changes proposed from session `sessionId` in this window, oldest first, as they were
   *  read when they were proposed. */
  proposals(sessionId: number): Proposal[];
  /** Rows under `columns`, sortable by each; with `chart`, a stacked bar chart, a line chart or a
   *  timeline in a tab of its own, laid out as `layout` says. */
  showTable(
    title: string,
    columns: string[],
    rows: TableRow[],
    chart?: 'bar' | 'line' | 'timeline',
    layout?: { subtitle?: string; orientation?: 'vertical' | 'horizontal' },
  ): Promise<string>;
  /** A profile's call tree as a flame graph, in a tab of its own. */
  showProfile(
    title: string,
    subtitle: string | undefined,
    profile: Profile,
    code: string,
  ): Promise<string>;
  showClass(className: string, dictName?: string): Promise<string>;
  /** Open Jasper's Method History panel on one method; answers the versions it shows. */
  showMethodHistory(
    className: string,
    selector: string,
    isMeta: boolean,
    dictName?: string,
  ): Promise<string>;
  /** Open a refactoring's preview, as the Explorer's own command would, for the user to check
   *  and apply; `sessionId` is the session its classes were found in. */
  startRefactoring(refactoring: AssistantRefactoring, sessionId: number): Promise<string>;
  /** Undo the last edit or refactoring made in session `sessionId`, as Jasper's own Undo does:
   *  a refactoring's undo opens a preview of its reversals, anything else asks first. */
  undoLast(sessionId: number): Promise<string>;
  /** Open the Session Configuration panel, its parameters filtered to those naming `filter`. */
  showConfiguration(filter?: string): Promise<string>;
  /** Run SUnit tests in Jasper's Test Explorer, where their results stay; answers each outcome. */
  runTests(title: string, tests: AssistantTestTarget[]): Promise<string>;
  /** Debug one SUnit test in Jasper's Debugger; answers once it stopped there, or did not. */
  debugTest(test: AssistantTestTarget & { selector: string }): Promise<string>;
  /** Open a new Workspace holding `code`, an example of using `className`. */
  showExample(className: string, code: string): Promise<string>;
  /** The most methods a method list shows: GemStone Search's `maxServerScan` setting. */
  maxMethods(): number;
}

// AI-executed code writes to the Transcript too: the sink buffers those writes
// (MCP tools run on the FetchBytes path, which cannot host clientForwarder
// mode — see transcriptSink.ts), so surface them in the channel after each
// code run.
function showBufferedTranscript(session: ActiveSession): void {
  appendTranscriptOutput(drainTranscript(session));
}

// Refresh the session's view of committed state if it's safe to do so — when,
// and why, is VIEW_REFRESH_CODE's doc-comment.
function refreshIfClean(session: ActiveSession): void {
  try {
    queries.executeFetchString(session, VIEW_REFRESH_CODE);
  } catch {
    // Best effort. If refresh fails (e.g. session disconnected) the primary
    // tool call below will report the real error.
  }
}

// Outcome of resolving which dictionary a test class lives in. A SUnit test
// class must never be run without knowing its dictionary: the same name can
// exist in two dictionaries as two genuinely different suites, and bare-name
// resolution silently runs only the symbol-list winner.
type TestDictResolution =
  | { kind: 'resolved'; dictName: string }
  | { kind: 'notFound' }
  | { kind: 'ambiguous'; dictNames: string[] };

// Resolve the dictionary for a test class. If the caller supplied one, trust
// it. Otherwise discover which dictionaries define a TestCase subclass of that
// name: exactly one -> use it; zero -> notFound; many -> ambiguous (the caller
// must disambiguate rather than guess).
function resolveTestDictionary(
  session: ActiveSession,
  className: string,
  dictionary?: string,
): TestDictResolution {
  if (dictionary) return { kind: 'resolved', dictName: dictionary };
  const dictNames = sunit
    .discoverTestClasses(session)
    .filter((c) => c.className === className)
    .map((c) => c.dictName);
  if (dictNames.length === 0) return { kind: 'notFound' };
  if (dictNames.length > 1) return { kind: 'ambiguous', dictNames };
  return { kind: 'resolved', dictName: dictNames[0] };
}

function ambiguousDictMessage(className: string, dictNames: string[]): string {
  return (
    `'${className}' is defined as a TestCase subclass in multiple dictionaries: ` +
    `${dictNames.join(', ')}. These may be different test suites. Re-run with the ` +
    `'dictionary' parameter set to one of them (ask the user which they mean if unsure).`
  );
}

// Resolve the dictionary for className, then either invoke run(dictName) or
// return the user-facing error text when the class is missing/ambiguous. Folds
// the notFound/ambiguous handling shared by the test-running tools into one
// place so they can't drift.
function withResolvedDict(
  session: ActiveSession,
  className: string,
  dictionary: string | undefined,
  run: (dictName: string) => string,
): string {
  const res = resolveTestDictionary(session, className, dictionary);
  if (res.kind === 'notFound') return `No TestCase subclass named '${className}' found.`;
  if (res.kind === 'ambiguous') return ambiguousDictMessage(className, res.dictNames);
  return run(res.dictName);
}

// Build the empty-result message for a find_* tool. With env explicitly set,
// say so plainly; with env defaulted (we search env 0 then auto-fall-back to
// env 1), say nothing was found in either.
function noResultsMessage(label: string, environmentId: number | undefined): string {
  if (environmentId === undefined) {
    return `No ${label} found in environmentId 0 or 1.`;
  }
  return `No ${label} found in environmentId ${environmentId}.`;
}

// Run a find_* search with auto env-1 fallback. Mirrors the helper in the
// stdio surface — see mcp-server/src/tools.ts for the rationale.
function searchWithEnvFallback<T>(
  environmentId: number | undefined,
  search: (envId: number) => T[],
): T[] {
  if (environmentId !== undefined) return search(environmentId);
  const env0 = search(0);
  if (env0.length > 0) return env0;
  return search(1);
}

/**
 * Register the Jasper MCP tools against the user's currently selected
 * GemStone session. The session is resolved on each invocation via the
 * provided callback, so switching the active session in the UI is reflected
 * immediately.
 *
 * If no session is selected (or the user has not logged in), tools return an
 * error response rather than throwing — Claude can handle that gracefully and
 * tell the user to log in.
 */
type ToolHandler = (args: Record<string, unknown> | undefined, extra: unknown) => unknown;

/** What registerMcpTools needs for a connection that serves the Jasper Assistant. */
export interface AssistantConnection {
  askApproval: AskApproval;
}

/** The tools that change code with no preview, which the Jasper Assistant is not offered: it
 *  adds, changes and deletes classes, methods and class comments with propose_changes_in_jasper,
 *  for the user to review and apply. */
const PROPOSED_INSTEAD = new Set([
  'compile_class_definition',
  'compile_method',
  'delete_class',
  'delete_method',
  'set_class_comment',
]);

/** `server` with every tool that commits, aborts or removes a dictionary, or runs code that
 *  commits, aborts, compiles or deletes code, waiting for the user's approval: given ahead
 *  through ask_user_approval, or asked for there and then. */
function guardedForAssistant(
  server: ReturnType<typeof withMcpErrorMap>,
  askApproval: AskApproval,
  approvals: Approvals,
): ReturnType<typeof withMcpErrorMap> {
  return {
    tool(name: string, ...rest: unknown[]) {
      if (PROPOSED_INSTEAD.has(name)) return undefined;
      const handler = rest.pop() as ToolHandler;
      const guarded: ToolHandler = async (args, extra) => {
        const given = args ?? {};
        const item = approvalNeededFor(name, given);
        if (item && !approvals.take(callKey(name, given))) {
          const [allowed] = await askApproval([item]);
          if (!allowed)
            return { content: [{ type: 'text', text: deniedText(item) }], isError: true };
        }
        return handler(args, extra);
      };
      return server.tool(name, ...rest, guarded);
    },
  };
}

type ToolReply = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

/** How long an agent's search waits for a user's run already holding the session. */
const AGENT_RUN_WAIT_MS = 30_000;
const reply = (text: string): ToolReply => ({ content: [{ type: 'text', text }] });
const errorReply = (text: string): ToolReply => ({
  content: [{ type: 'text', text }],
  isError: true,
});
const thrownReply = (err: unknown): ToolReply => errorReply(`Error: ${(err as Error).message}`);

/**
 * The shared abort and commit with no window to refresh, for a caller that passes none (tests,
 * mostly). Like SessionManager's own abort and commit, each re-reads the transaction state.
 */
function windowlessTransactions(
  session: ActiveSession,
  onTransactionStateMayHaveMoved: (sessionId: number) => void,
): SessionTransactions {
  const end = (call: 'GciTsAbort' | 'GciTsCommit') => (id: number) => {
    const result = session[call]();
    onTransactionStateMayHaveMoved(id);
    return result;
  };
  return createSessionTransactions({
    sessionManager: { abort: end('GciTsAbort'), commit: end('GciTsCommit') },
    refreshAfterAbort: async () => {},
    refreshAfterCommit: async () => {},
  });
}

export function registerMcpTools(
  rawServer: McpServer,
  getSession: () => ActiveSession | undefined,
  /**
   * Told which session may have left (or entered) a transaction, after a tool
   * that can move it. These tools run in the same window as the tree row, the
   * status bar and the `gemstone.canCommit` / `gemstone.canBegin` keys, and all
   * of those are drawn from SessionManager's cached transaction state — nothing
   * else here would tell it that Claude just committed a manualBegin session out
   * of its transaction, leaving a row offering the one button that now raises
   * 2030 and hiding the one that would fix it. Optional so the tool registration
   * stays testable on its own; defaults to doing nothing.
   */
  onTransactionStateMayHaveMoved: (sessionId: number) => void = () => {},
  ui?: McpUiHooks,
  /** The connection serves the Jasper Assistant: what commits, aborts or removes a dictionary
   *  waits for the user's approval (assistant/assistantGuard.ts), nothing is auto-committed, and
   *  it changes code only by proposing it (PROPOSED_INSTEAD). */
  assistant?: AssistantConnection,
  /** Told which session's classes a tool defined, or classes, methods or a dictionary it
   *  deleted, so Jasper's views catch up. Defaults to doing nothing. */
  onCodeChanged: (sessionId: number) => void = () => {},
  /** The abort and commit the Commit and Abort buttons use, refresh included. Defaults to the
   *  same shared code with nothing to refresh. */
  transactions?: SessionTransactions,
): void {
  // Wrap the MCP server so each tool's input shape gets the actionable-error
  // zod error map attached at registration time. Per-schema attachment (not
  // global z.config) — see mcpZodErrorMap.ts for why a global map breaks the
  // SDK's protocol parsing.
  const errorMapped = withMcpErrorMap(rawServer);
  const approvals = new Approvals();
  const server = (assistant
    ? guardedForAssistant(errorMapped, assistant.askApproval, approvals)
    : errorMapped) as unknown as McpServer;

  function requireSession(): ActiveSession | { errorText: string } {
    const session = getSession();
    if (!session) {
      return {
        errorText:
          'No active GemStone session. Select a session in Jasper (Sessions pane) ' +
          'or log in to a database before calling this tool.',
      };
    }
    return session;
  }

  function wrap<T extends Record<string, unknown>>(
    fn: (session: ActiveSession, args: T) => string | Promise<string>,
  ): (args: T) => Promise<ToolReply> {
    return async (args: T) => {
      const s = requireSession();
      if ('errorText' in s) {
        return errorReply(s.errorText);
      }
      try {
        return reply(await fn(s, args));
      } catch (err) {
        return thrownReply(err);
      }
    };
  }

  /**
   * `wrap`, for a tool whose Smalltalk can move the session's transaction state:
   * `execute_code` runs whatever the caller wrote, which is free to send
   * `System beginTransaction` or change the mode outright — the same reason
   * CodeExecutor re-reads the state after a Display It. The re-read runs whether
   * the tool succeeded or failed: code that raised may still have moved it.
   * (`commit` and `abort` leave that to the shared abort and commit, which re-read it.)
   */
  function wrapMoving<T extends Record<string, unknown>>(
    fn: (session: ActiveSession, args: T) => string,
  ): (args: T) => Promise<ToolReply> {
    const inner = wrap(fn);
    return async (args: T) => {
      try {
        return await inner(args);
      } finally {
        const session = getSession();
        if (session) onTransactionStateMayHaveMoved(session.id);
      }
    };
  }

  /**
   * `abort` and `commit`: the shared abort or commit, reported in the words of the buttons'
   * toast. A refused commit is an answer, not an error: it names what collided, for the agent
   * to act on.
   */
  function endTransaction(action: 'abort' | 'commit') {
    const Action = action === 'abort' ? 'Abort' : 'Commit';
    return async (): Promise<ToolReply> => {
      const s = requireSession();
      if ('errorText' in s) return errorReply(s.errorText);
      try {
        const { success, err } = await (transactions ??
          windowlessTransactions(s, onTransactionStateMayHaveMoved))[action](s);
        if (success)
          return reply(action === 'abort' ? 'Transaction aborted' : 'Transaction committed');
        const failure = transactionFailure(Action, s, err);
        const headline = `${Action} ${failure.verb} — ${failure.reason}`;
        const text = failure.details ? `${headline}\n\n${failure.details}` : headline;
        return failure.verb === 'refused' ? reply(text) : errorReply(text);
      } catch (err) {
        return thrownReply(err);
      }
    };
  }

  // Tools are registered alphabetically.

  if (assistant) {
    // On the unguarded server: asking is what the guard waits for.
    (errorMapped as unknown as McpServer).tool(
      ASK_APPROVAL_TOOL,
      'Ask the user, in one question, to allow every action of the request that needs their ' +
        'approval: commit, abort, remove_dictionary, and code that ' +
        'commits, aborts, compiles or deletes code. Then make each allowed call with exactly the arguments given here; ' +
        'a call not asked about here is asked about on its own when it runs.',
      {
        actions: z
          .array(
            z.object({
              tool: z.string().describe('The tool to call, e.g. remove_dictionary'),
              arguments: z
                .record(z.string(), z.unknown())
                .describe('Its arguments, exactly as the call will pass them'),
            }),
          )
          .min(1),
      },
      async ({ actions }) => {
        const items = actions.map((a) => approvalNeededFor(a.tool, a.arguments));
        const asked = items.filter((item) => item !== undefined);
        const answers = asked.length ? await assistant.askApproval(asked) : [];
        let next = 0;
        const lines = actions.map((a, i) => {
          const item = items[i];
          if (!item) return `${a.tool}: needs no approval`;
          if (!answers[next++]) return `${a.tool}: not allowed (${item.summary})`;
          approvals.grant(callKey(a.tool, a.arguments));
          return `${a.tool}: allowed (${item.summary})`;
        });
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      },
    );
  }

  server.tool(
    'abort',
    "Abort the current transaction on the user's active session, discarding uncommitted changes.",
    {},
    endTransaction('abort'),
  );

  server.tool(
    'add_dictionary',
    "Create a new SymbolDictionary and append it to the current user's symbolList. " +
      'Not committed unless the session has auto-commit on — otherwise call commit to persist or abort to undo.',
    { dictionaryName: z.string().describe('Name of the new dictionary') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        return queries.addDictionary(session, a.dictionaryName);
      })(args),
  );

  server.tool(
    'commit',
    "Commit the user's active session transaction, persisting all changes.",
    {},
    endTransaction('commit'),
  );

  server.tool(
    'compile_class_definition',
    "Evaluate a class-definition expression (e.g. `Object subclass: 'Foo' ... inDictionary: 'UserGlobals'`). " +
      'Creates the class if new, updates it if it exists. The source embeds its own dictionary target. ' +
      'A change of shape (instance variables added or removed) makes a new class version: its methods ' +
      'are copied to it and its subclasses get new versions too; the answer names any method that ' +
      'no longer compiles, which stays only on the earlier version. ' +
      'Not committed unless the session has auto-commit on.',
    {
      source: z
        .string()
        .describe(
          'Full class-definition Smalltalk expression including the "subclass:" keyword send and inDictionary:',
        ),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const saved = queries.saveClassDefinition(session, a.source);
        // The hover and Go to Definition find a class in the list autocomplete keeps.
        onCodeChanged(session.id);
        return savedClassDefinitionText(saved);
      })(args),
  );

  server.tool(
    'compile_method',
    "Compile (add or update) a method on a class in the user's active session. Not committed unless " +
      'the session has auto-commit on. ' +
      'Optional dictionaryName disambiguates shadowed class names.',
    {
      className: z.string().describe('Class name'),
      isMeta: z.boolean().describe('true for class-side, false for instance-side'),
      category: z.string().describe('Method category, e.g. "accessing"'),
      source: z.string().describe('Full method source including the selector line'),
      environmentId: z.number().optional().describe('Environment ID (default 0)'),
      dictionaryName: z
        .string()
        .optional()
        .describe(
          'Optional dictionary to scope the class lookup. Omit for first-match resolution.',
        ),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const answer = queries.compileMethod(
          session,
          a.className,
          a.isMeta,
          a.category,
          a.source,
          a.environmentId ?? 0,
          a.dictionaryName,
        );
        announceMethodsChanged();
        return answer;
      })(args),
  );

  server.tool(
    'compile_python',
    'Transpile Python source to Smalltalk via Grail (GemStone-Python) and return the ' +
      'generated Smalltalk source verbatim. Useful for inspecting codegen output without ' +
      'running the code, and as an end-to-end check on the codegen pipeline. ' +
      'Returns a "Grail not detected" hint if Grail (class ModuleAst) is not loaded ' +
      'in the current session.',
    {
      source: z.string().describe('Python source string to transpile'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        return python.compilePython(session, a.source);
      })(args),
  );

  server.tool(
    'delete_class',
    'DESTRUCTIVE: remove a class from a specific dictionary. Requires dictionaryName because ' +
      'deletion must target a specific dictionary (names can be shadowed across dicts). ' +
      'Not committed unless the session has auto-commit on; otherwise abort undoes it.',
    {
      className: z.string().describe('Class name to delete'),
      dictionaryName: z.string().describe('Name of the dictionary that contains the class'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const answer = queries.deleteClass(session, a.dictionaryName, a.className);
        if (answer.startsWith('Deleted')) onCodeChanged(session.id);
        return answer;
      })(args),
  );

  server.tool(
    'delete_method',
    'Remove a method from a class. Not committed unless the session has auto-commit on. Optional ' +
      'dictionaryName ' +
      'disambiguates shadowed class names.',
    {
      className: z.string().describe('Class name'),
      isMeta: z.boolean().describe('true for class-side, false for instance-side'),
      selector: z.string().describe('Method selector to remove'),
      dictionaryName: z
        .string()
        .optional()
        .describe('Optional dictionary to scope the class lookup.'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const answer = queries.deleteMethod(
          session,
          a.className,
          a.isMeta,
          a.selector,
          a.dictionaryName,
        );
        if (answer.startsWith('Deleted')) onCodeChanged(session.id);
        return answer;
      })(args),
  );

  server.tool(
    'describe_class',
    'Agent-focused: combined class description in one round trip. Returns the class definition ' +
      '(superclass, instance/class variables, pool dictionaries), class comment, and own methods ' +
      'grouped by category for both instance and class sides. Does NOT include inherited selectors. ' +
      'Prefer this over calling get_class_definition + list_methods separately when you want to ' +
      'understand a class. Optional dictionaryName disambiguates shadowed class names.',
    {
      className: z.string().describe('Class name, e.g. "Array"'),
      dictionaryName: z
        .string()
        .optional()
        .describe(
          'Optional dictionary to scope the lookup. Omit to use first-match resolution across the symbolList.',
        ),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        return queries.describeClass(session, a.className, a.dictionaryName);
      })(args),
  );

  server.tool(
    'describe_test_failure',
    'Re-run a single SUnit test method and return structured details about why it failed: ' +
      'exception class, GemStone error number, messageText, description, and (for ' +
      'MessageNotUnderstood) the receiver and missing selector. Use this after run_test_method ' +
      'or list_failing_tests reports a failure. Re-runs in isolation with its own ' +
      'AbstractException handler — bypasses TestCase>>run, which would swallow the exception.',
    {
      className: z.string().describe('TestCase subclass name'),
      selector: z.string().describe('Test method selector, e.g. "testAdd"'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const details = sunit.describeTestFailure(session, a.className, a.selector);
        return formatTestFailureDetails(details);
      })(args),
  );

  server.tool(
    'eval_python',
    'Compile and execute Python source via Grail (GemStone-Python) and return the result ' +
      'as its printString, cut at 100,000 characters. Closes the diagnostic-snippet gap for Python-heavy projects: ' +
      'one tool call instead of writing a /tmp/diag*.gs script that drives the codegen ' +
      'pipeline manually. Returns a "Grail not detected" hint if Grail (class ModuleAst) ' +
      'is not loaded in the current session. Grail-side compile and runtime errors are ' +
      'reported inline as "Error: <class> — <messageText>".',
    {
      source: z.string().describe('Python source string to evaluate'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        try {
          return python.evalPython(session, a.source);
        } finally {
          showBufferedTranscript(session);
        }
      })(args),
  );

  const PROFILE_INSTEAD =
    '(That timed the code by hand. To show the user where the time goes, profile it with ' +
    'profile_in_jasper, which reports the time too; or offer to.)';

  server.tool(
    'execute_code',
    "Execute GemStone Smalltalk code in the user's active session and return the result as a string (its printString, cut at 100,000 characters). " +
      'Accepts both single expressions ("3 + 4") and multi-statement bodies with temp ' +
      'declarations ("| x | x := 42. x + 1") — the body is evaluated as a block, so any ' +
      'sequence of statements is fine. The value of the last statement is returned. ' +
      'Changes are not committed unless the session has auto-commit on.' +
      (ui
        ? ' Not for timing: for how long anything takes, how fast it is or which way is faster, ' +
          'use profile_in_jasper, which reports the time and shows where it goes.'
        : ''),
    { code: z.string().describe('Smalltalk expression or statement sequence to execute') },
    async (args) =>
      await wrapMoving<typeof args>((session, a) => {
        // See queries/executeCode.ts. Block-wraps multi-statement bodies and
        // guards against AlmostOutOfStack / AbstractException so a runaway
        // block returns a clean error string instead of taking the gem down.
        try {
          const answer = executeString(session, wrapExecuteCode(a.code));
          // Code that raised answers its error inline, so only a clean answer commits.
          if (!executeCodeRaised(answer)) {
            if (!assistant) autoCommitAfterWrite(session, 'MCP execute_code');
            return ui && timesItself(a.code) ? `${answer}\n${PROFILE_INSTEAD}` : answer;
          }
          return !assistant && isAutoCommitArmed(session.id)
            ? `${answer}\n(Not committed: the code raised. Anything it changed before that is ` +
                'still in the transaction; call abort to discard it.)'
            : answer;
        } finally {
          showBufferedTranscript(session);
        }
      })(args),
  );

  server.tool(
    'export_class_source',
    'Export a class as Topaz file-in source (full definition plus all methods). Useful for ' +
      'backing up a class or transporting it between environments. Optional dictionaryName ' +
      'disambiguates shadowed class names; without it, resolves to the first match in the ' +
      "symbolList (the class the user's code actually binds to).",
    {
      className: z.string().describe('Class name, e.g. "Array"'),
      dictionaryName: z
        .string()
        .optional()
        .describe('Optional dictionary to scope the lookup. Omit for first-match resolution.'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        return queries.fileOutClass(session, a.className, a.dictionaryName);
      })(args),
  );

  server.tool(
    'find_implementors',
    'Find all classes that implement a given selector. Returns up to 500 results. ' +
      'With no environmentId, searches env 0 first and automatically falls back to env 1 ' +
      'if env 0 is empty — projects like GemStone-Python keep most user code in env 1, and ' +
      'the previous env-0-only default would silently report "no implementors" for methods ' +
      'that exist in env 1. Pass environmentId explicitly to limit to one environment.',
    {
      selector: z.string().describe('Method selector to search for'),
      environmentId: z
        .number()
        .optional()
        .describe('Environment ID. Omit for env 0 with auto-fallback to env 1.'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const results = searchWithEnvFallback(a.environmentId, (envId) =>
          queries.implementorsOf(session, a.selector, envId),
        );
        return formatMethodResults(results, noResultsMessage('implementors', a.environmentId));
      })(args),
  );

  server.tool(
    'find_references_to',
    'Find all methods that reference a named global (class, pool, or shared variable). ' +
      'Sister to find_senders, which matches a selector; this matches a global by name. ' +
      'Returns up to 500 results. With no environmentId, searches env 0 first and auto-falls ' +
      'back to env 1 if env 0 is empty. Pass environmentId explicitly to limit to one environment.',
    {
      objectName: z.string().describe('Name of the global to find references to, e.g. "AllUsers"'),
      environmentId: z
        .number()
        .optional()
        .describe('Environment ID. Omit for env 0 with auto-fallback to env 1.'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const results = searchWithEnvFallback(a.environmentId, (envId) =>
          queries.referencesToObject(session, a.objectName, envId),
        );
        return formatMethodResults(results, noResultsMessage('references', a.environmentId));
      })(args),
  );

  server.tool(
    'find_senders',
    'Find all methods that send a given selector. Returns up to 500 results. ' +
      'With no environmentId, searches env 0 first and auto-falls back to env 1 if env 0 is ' +
      'empty. Pass environmentId explicitly to limit to one environment.',
    {
      selector: z.string().describe('Method selector to search for'),
      environmentId: z
        .number()
        .optional()
        .describe('Environment ID. Omit for env 0 with auto-fallback to env 1.'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const results = searchWithEnvFallback(a.environmentId, (envId) =>
          queries.sendersOf(session, a.selector, envId),
        );
        return formatMethodResults(results, noResultsMessage('senders', a.environmentId));
      })(args),
  );

  server.tool(
    'find_starting_points',
    'Find where reading a class starts: the methods no other method of the class sends to self, ' +
      'so another class or a user calls them. Answers each as `Class>>selector`. Use it when ' +
      'the user asks where to start reading a class.',
    {
      className: z.string().min(1).describe('The class name, e.g. "OrderLine"'),
      dictionary: z
        .string()
        .min(1)
        .optional()
        .describe('Its symbol dictionary, when the name may be defined in more than one'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const found = startingPoints(
          (code) => executeString(session, code),
          a.className,
          a.dictionary,
        );
        if (!found) return `No class named ${a.className}.`;
        const names = found.starts.map(
          (m) => `\`${found.className}${m.isMeta ? ' class' : ''}>>${m.selector}\``,
        );
        if (names.length === 0) return `${found.className} has no methods.`;
        return found.noneUncalled
          ? `Every method of ${found.className} is sent to by another of its methods; the least ` +
              `called are ${names.join(', ')}.`
          : `Methods of ${found.className} that no other of its methods sends to: ${names.join(', ')}.`;
      })(args),
  );

  server.tool(
    'get_class_definition',
    'Get the class definition (superclass, instance variables, etc.) for a class.',
    { className: z.string().describe('Class name, e.g. "Array"') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        return queries.getClassDefinition(session, a.className);
      })(args),
  );

  server.tool(
    'get_class_hierarchy',
    'Get the superclass chain and direct subclasses of a class.',
    { className: z.string().describe('Class name') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const entries = queries.getClassHierarchy(session, a.className);
        return entries.map((e) => `${e.dictName}\t${e.className}\t${e.kind}`).join('\n');
      })(args),
  );

  server.tool(
    'get_method_source',
    'Get the source code of a method.',
    {
      className: z.string().describe('Class name'),
      isMeta: z.boolean().describe('true for class-side, false for instance-side'),
      selector: z.string().describe('Method selector, e.g. "printOn:"'),
      environmentId: z.number().optional().describe('Environment ID (default 0)'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const source = queries.getMethodSource(
          session,
          a.className,
          a.isMeta,
          a.selector,
          a.environmentId ?? 0,
        );
        // The query answers '' for a class that will not resolve and for a selector
        // the class does not implement, because the EDITOR wants an empty buffer
        // rather than a walkback. A tool caller needs the two told apart: '' would
        // otherwise read as "a method whose source is empty", which is not a thing
        // GemStone can hold. Say so instead.
        if (source === '') {
          throw new Error(
            // Lower-case `no` deliberately: `wrap` renders a throw as `Error: <message>`,
            // so this reads `Error: no class-side method …` — byte-identical to the
            // mcp-server twin's text. A caller must not be able to tell which server
            // answered from the wording.
            `no ${a.isMeta ? 'class' : 'instance'}-side method #${a.selector} on ${a.className}` +
              ' — the class may not exist, or may not implement that selector.',
          );
        }
        return source;
      })(args),
  );

  server.tool(
    'list_all_classes',
    "Enumerate every class in the user's symbol list along with its dictionary. " +
      "Bulk schema discovery; use when you don't know which dictionary a class lives in. " +
      'Returns tab-separated rows: dictIndex, dictName, className. May be large on big schemas.',
    {},
    async () =>
      await wrap<Record<string, unknown>>((session) => {
        const entries = queries.getAllClassNames(session);
        return entries.map((e) => `${e.dictIndex}\t${e.dictName}\t${e.className}`).join('\n');
      })({}),
  );

  server.tool(
    'list_classes',
    'List all classes in a given symbol dictionary.',
    { dictionaryName: z.string().describe('Dictionary name, e.g. "Globals"') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const names = queries.getClassNames(session, a.dictionaryName);
        if (names.length === 0) return `Dictionary not found or empty: ${a.dictionaryName}`;
        return names.join('\n');
      })(args),
  );

  server.tool(
    'list_dictionaries',
    "List all symbol dictionaries in the current user's symbol list.",
    {},
    async () =>
      await wrap<Record<string, unknown>>((session) => {
        return queries.getDictionaryNames(session).join('\n');
      })({}),
  );

  server.tool(
    'list_dictionary_entries',
    'List every entry in a symbol dictionary, including classes (with their categories) and ' +
      'globals (non-class entries like pools and shared variables). Richer than list_classes. ' +
      'Returns tab-separated rows: kind (class|global), category, name.',
    { dictionaryName: z.string().describe('Dictionary name, e.g. "Globals"') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const entries = queries.getDictionaryEntries(session, a.dictionaryName);
        if (entries.length === 0) return `Dictionary not found or empty: ${a.dictionaryName}`;
        return entries
          .map((e) => `${e.isClass ? 'class' : 'global'}\t${e.category}\t${e.name}`)
          .join('\n');
      })(args),
  );

  server.tool(
    'list_failing_tests',
    'Run SUnit tests and return only the failed/errored results — the agent ' +
      'equivalent of "run the suite and grep for failures." Class selection: ' +
      'explicit `classNames` wins; otherwise `classNamePattern` (glob: `*` matches ' +
      'any chars, `#` matches one) filters discovered TestCase subclasses; ' +
      'otherwise every TestCase subclass in the symbolList is run. The run is ' +
      'capped at 100 classes (running more in one blocking call wedges the session); ' +
      'an oversized selection errors and asks you to narrow it. The message ' +
      'column carries the actual exception class + messageText (e.g. ' +
      '`MessageNotUnderstood: nil does not understand #foo`), from the one run ' +
      'each test gets; no test is run twice. ' +
      'Auto-refreshes the session view first when no uncommitted changes are pending. ' +
      'Returns "All tests passed." if every test passed; otherwise tab-separated ' +
      'lines: status, className, selector, message.',
    {
      classNames: z
        .array(z.string())
        .optional()
        .describe(
          'TestCase subclass names to run. Omit to run every TestCase in the symbolList ' +
            '(capped at 100 — a full image has hundreds, so omitting usually errors and asks ' +
            'you to narrow with classNamePattern), or pair with classNamePattern for glob filtering.',
        ),
      classNamePattern: z
        .string()
        .optional()
        .describe(
          'GemStone glob pattern (`*` = any chars, `#` = one char) to filter discovered ' +
            'TestCase subclasses, e.g. "Bytes*TestCase". Ignored when classNames is set.',
        ),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        refreshIfClean(session);
        const results = sunit.runFailingTests(session, a.classNames, a.classNamePattern);
        if (results.length === 0) return 'All tests passed.';
        return results
          .map((r) => {
            const status = r.status === 'failed' ? 'FAILED' : 'ERROR';
            return `${status}\t${r.className}\t${r.selector}\t${r.message}`;
          })
          .join('\n');
      })(args),
  );

  server.tool(
    'list_methods',
    'List all methods of a class, grouped by category. Returns tab-separated lines: side (instance|class), category, selector.',
    { className: z.string().describe('Class name') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const methods = queries.getMethodList(session, a.className);
        if (methods.length === 0) return 'No methods found.';
        return methods
          .map((m) => `${m.isMeta ? 'class' : 'instance'}\t${m.category}\t${m.selector}`)
          .join('\n');
      })(args),
  );

  server.tool(
    'list_test_classes',
    "Discover every TestCase subclass in the user's symbolList. Returns " +
      'tab-separated lines: dictName, className. Useful for then passing a ' +
      'filtered subset to list_failing_tests.',
    {},
    async () =>
      await wrap<Record<string, unknown>>((session) => {
        const classes = sunit.discoverTestClasses(session);
        if (classes.length === 0) return 'No TestCase subclasses found.';
        return classes.map((c) => `${c.dictName}\t${c.className}`).join('\n');
      })({}),
  );

  server.tool(
    'refresh',
    REFRESH_TOOL_DESCRIPTION,
    {},
    async () =>
      await wrap<Record<string, unknown>>((session) => {
        return executeString(session, VIEW_REFRESH_CODE);
      })({}),
  );

  server.tool(
    'remove_dictionary',
    "DESTRUCTIVE: remove a dictionary from the current user's symbolList. " +
      'Not committed unless the session has auto-commit on.',
    { dictionaryName: z.string().describe('Name of the dictionary to remove') },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        const answer = queries.removeDictionary(session, a.dictionaryName);
        if (answer.startsWith('Removed dictionary')) onCodeChanged(session.id);
        return answer;
      })(args),
  );

  server.tool(
    'run_test_class',
    'Run all SUnit test methods in a TestCase subclass and return per-method pass/fail/error results. ' +
      'Auto-refreshes the session view first (when no uncommitted changes are pending) so results ' +
      'reflect the latest committed code, not a stale transaction view. The dictionary is always ' +
      'resolved before running: omit it to auto-discover (errors if the name is ambiguous across ' +
      'dictionaries), or pass it to target a specific copy.',
    {
      className: z.string().describe('TestCase subclass name'),
      dictionary: z
        .string()
        .optional()
        .describe(
          'SymbolDictionary holding the class (e.g. "UserGlobals"). Omit to auto-discover; ' +
            'required when the same class name exists in more than one dictionary.',
        ),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        refreshIfClean(session);
        try {
          return withResolvedDict(session, a.className, a.dictionary, (dictName) =>
            formatTestResults(sunit.runTestClass(session, a.className, dictName)),
          );
        } finally {
          showBufferedTranscript(session);
        }
      })(args),
  );

  server.tool(
    'run_test_method',
    'Run a single SUnit test method and return pass/fail/error with details. ' +
      'Auto-refreshes the session view first (when no uncommitted changes are pending) so the ' +
      'result reflects the latest committed code. The dictionary is always resolved before ' +
      'running: omit it to auto-discover (errors if the name is ambiguous), or pass it to target ' +
      'a specific copy.',
    {
      className: z.string().describe('TestCase subclass name'),
      selector: z.string().describe('Test method selector, e.g. "testAdd"'),
      dictionary: z
        .string()
        .optional()
        .describe(
          'SymbolDictionary holding the class (e.g. "UserGlobals"). Omit to auto-discover; ' +
            'required when the same class name exists in more than one dictionary.',
        ),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        refreshIfClean(session);
        try {
          return withResolvedDict(session, a.className, a.dictionary, (dictName) =>
            formatTestResult(sunit.runTestMethod(session, a.className, a.selector, dictName)),
          );
        } finally {
          showBufferedTranscript(session);
        }
      })(args),
  );

  server.tool(
    'search_method_source',
    'Search method source for a substring. Returns up to 500 matches with class, selector, and ' +
      'category. If a run already holds the session, waits up to 30 seconds for it, then reports ' +
      'the session busy. The user can cancel a long search.',
    {
      term: z.string().describe('Text to search for in method source'),
      ignoreCase: z.boolean().optional().describe('Case-insensitive search (default true)'),
    },
    async (args) =>
      await wrap<typeof args>(async (session, a) => {
        // An agent can't press Stop, so a run already going is waited out only so long.
        if (!(await queries.waitForRunUpTo(session, AGENT_RUN_WAIT_MS)))
          throw new Error(
            `The session stayed busy with another run for ${AGENT_RUN_WAIT_MS / 1000} seconds. ` +
              'Try again once it ends.',
          );
        try {
          // Behind Jasper's own reads, which a run's wait does not cover.
          const results = await searchMethodSourceAsync(
            queries.queuedNbQueryExecutorUsing(
              session,
              `GemStone: Searching methods for "${a.term}" for an agent…`,
            ),
            a.term,
            a.ignoreCase ?? true,
            'substring',
          );
          return formatMethodResults(results, 'No matches found.');
        } catch (e) {
          if (e instanceof NbCancelledError)
            throw new Error('The user cancelled the search.', { cause: e });
          throw e;
        }
      })(args),
  );

  server.tool(
    'set_class_comment',
    'Set the class comment (docstring equivalent). Replaces any existing comment. ' +
      'Not committed unless the session has auto-commit on. Optional dictionaryName disambiguates ' +
      'shadowed class names.',
    {
      className: z.string().describe('Class name'),
      comment: z.string().describe('New comment text'),
      dictionaryName: z
        .string()
        .optional()
        .describe('Optional dictionary to scope the class lookup.'),
    },
    async (args) =>
      await wrap<typeof args>((session, a) => {
        return queries.setClassComment(session, a.className, a.comment, a.dictionaryName);
      })(args),
  );

  const GUI_RESULT_GUIDANCE =
    'it shows them far better than listing them in chat. Afterwards reply with one or two ' +
    'sentences; do not list the methods again.';
  // Most of these tools run Smalltalk the model wrote (the code behind a list, table, chart or
  // profile), which is as free as execute_code's to begin a transaction or change the mode: like
  // wrapMoving, re-read the session's transaction state afterwards, whatever happened.
  const uiTool =
    (run: () => Promise<string>) =>
    async (): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> => {
      try {
        return { content: [{ type: 'text', text: await run() }] };
      } catch (err) {
        return thrownReply(err);
      } finally {
        const session = getSession();
        if (session) onTransactionStateMayHaveMoved(session.id);
      }
    };

  if (ui) {
    server.tool(
      'show_classes_in_search',
      "Show a set of classes in a new tab of Jasper's Assistant Results panel, as a titled list the user can open. " +
        'Use this whenever the answer is more than a few classes (classes that implement a ' +
        'selector, that reference something, that look like they do some job): ' +
        GUI_RESULT_GUIDANCE +
        ' `code` is Smalltalk run on the stone as the body of a block: it may declare temporaries, ' +
        'must not use ^, and its last expression must be a collection of classes (a metaclass ' +
        'counts as its class). At most 5000 are shown. Pass withMethods to list each ' +
        "class's methods under it.",
      {
        title: z.string().min(1).describe('What the list is, e.g. "Classes that implement size"'),
        code: z
          .string()
          .min(1)
          .describe('Smalltalk whose last expression is a collection of classes'),
        withMethods: z
          .boolean()
          .optional()
          .describe("List each class's methods under it, instance side then class side"),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const classes = classesFromCode((code) => executeString(session, code), args.code);
          if (classes.length === 0) {
            return 'The code answered no classes that a dictionary holds, so nothing was shown.';
          }
          if (!args.withMethods) return await ui.showClassList(args.title, classes);
          const limit = ui.maxMethods();
          const { methods, more } = methodsFromCode(
            (code) => executeString(session, code),
            classMethodsCode(classes),
            limit,
          );
          methods.sort(compareMethods);
          // One walk per class: withMethods is for the few classes the assistant just created.
          const notes = new Map<string, MethodNote>();
          if (classes.length <= MAX_CLASSES_NOTED) {
            for (const c of classes) {
              const found = startingPoints(
                (code) => executeString(session, code),
                c.className,
                c.dictName,
              );
              if (found) for (const [k, v] of startingPointNotes(found)) notes.set(k, v);
            }
          }
          const shown = await ui.showClassList(args.title, classes, methods, notes);
          return more
            ? `${shown} Only the first ${limit} of their methods are listed ` +
                '(gemstone.omniSearch.maxServerScan).'
            : shown;
        })(),
    );

    server.tool(
      'show_hierarchy_in_search',
      "Show classes as a tree in a new tab of Jasper's Assistant Results panel, each under its " +
        'superclass, from Object down, the classes asked about in bold and the superclasses that ' +
        'connect them plain. Use it whenever the user asks about a hierarchy, superclasses or ' +
        'subclasses, instead of writing the tree in chat. `code` is Smalltalk run on the stone as ' +
        'the body of a block, as for show_classes_in_search, whose last expression is the classes ' +
        'to place: for "the hierarchy of Collection" include its subclasses, e.g. ' +
        '`Collection allSubclasses asArray copyWith: Collection`; their superclasses are added ' +
        'for you, but subclasses are not. Return every class your answer names: when you mention ' +
        'the subclasses of the classes you show, return them too, or they appear only in the ' +
        `chat. At most ${HIERARCHY_LIMIT} are shown. Afterwards reply with one or two sentences; ` +
        'do not draw the tree again.',
      {
        title: z.string().min(1).describe('What the tree is, e.g. "Hierarchy of Collection"'),
        code: z
          .string()
          .min(1)
          .describe('Smalltalk whose last expression is a collection of classes'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const classes = classesFromCode((code) => executeString(session, code), args.code);
          if (classes.length === 0) {
            return 'The code answered no classes that a dictionary holds, so nothing was shown.';
          }
          const chains = await superclassChains(
            async (code) => executeString(session, code),
            classes,
          );
          const shown = await ui.showHierarchy(args.title, classes, chains);
          return classes.length > HIERARCHY_LIMIT
            ? `${shown} Only the first ${HIERARCHY_LIMIT} are placed in the tree.`
            : shown;
        })(),
    );

    const TABLE_CODE =
      '`code` is Smalltalk run on the stone as the body of a block, as for ' +
      'show_classes_in_search, whose last expression is a collection of rows: each row an Array ' +
      'of cells in the order of `columns`, or an Association for two columns. Put the objects ' +
      'themselves in the cells, not their printStrings: a class or method in a row lets the user ' +
      'open it, and numbers sort as numbers. ' +
      `At most ${TABLE_ROW_LIMIT} rows are shown. Afterwards reply with one or two sentences; ` +
      'do not repeat the rows.';
    const tableArgs = {
      title: z.string().min(1).describe('What it shows, e.g. "Instances per class"'),
      columns: z
        .array(z.string())
        .min(1)
        .describe('The column headings, e.g. ["Class", "Instances"]'),
      code: z.string().min(1).describe('Smalltalk whose last expression is a collection of rows'),
    };
    const showTableFromCode = (
      args: {
        title: string;
        columns: string[];
        code: string;
        subtitle?: string;
        orientation?: 'vertical' | 'horizontal';
      },
      chart?: 'bar' | 'line' | 'timeline',
    ) =>
      uiTool(async () => {
        const session = getSession();
        if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
        const { rows, total } = tableFromCode((code) => executeString(session, code), args.code);
        if (rows.length === 0) return 'The code answered no rows, so nothing was shown.';
        const widest = Math.max(args.columns.length, ...rows.map((r) => r.cells.length));
        const columns = Array.from(
          { length: widest },
          (_, i) => args.columns[i] ?? `Column ${i + 1}`,
        );
        const shown = await ui.showTable(args.title, columns, rows, chart, {
          subtitle: args.subtitle,
          orientation: args.orientation,
        });
        return total > rows.length
          ? `${shown} Only the first ${rows.length} of ${total} rows are shown.`
          : shown;
      })();

    server.tool(
      'show_table_in_jasper',
      "Show rows of data as a table in a new tab of Jasper's Assistant Results panel, where the " +
        'user can sort by any column and filter the rows. Use it whenever an answer is rows with ' +
        'several things to compare: sessions and users, instance counts per class, methods with ' +
        'their size, settings and their values. Prefer it to a table in chat for more than a few ' +
        'rows. Sort the rows the way that answers the question. ' +
        TABLE_CODE,
      tableArgs,
      async (args) => await showTableFromCode(args),
    );

    server.tool(
      'show_bar_chart_in_jasper',
      'Show numbers to compare as a stacked bar chart in an editor tab of its own, with an axis, a ' +
        'legend and a tooltip per bar; the user can switch it between columns and bars, stacked, ' +
        'side by side and 100%, and sort it. Use it when the point of the answer is how big things ' +
        'are next to each other: instances per class, methods per class, the largest objects, ' +
        'space per extent. Each row is a label then its numbers, e.g. `{ aClass. instanceSide. ' +
        'classSide }`: each column of numbers is a coloured segment of the bar, so give the parts ' +
        'of a whole as separate columns and leave out a total (the bar is the total). Sort the rows ' +
        'the way that answers the question, usually biggest first. ' +
        TABLE_CODE,
      {
        ...tableArgs,
        subtitle: z
          .string()
          .optional()
          .describe('What the numbers count, in a few words, e.g. "Methods each class defines"'),
        orientation: z
          .enum(['vertical', 'horizontal'])
          .optional()
          .describe(
            'vertical: upright columns, for up to about 30 rows with short labels, or rows in ' +
              'time order; horizontal: bars lying flat, for more rows or long labels. Left out, ' +
              'the chart picks by the number of rows.',
          ),
      },
      async (args) => await showTableFromCode(args, 'bar'),
    );

    server.tool(
      'show_line_chart_in_jasper',
      'Show how numbers change as a line chart in an editor tab of its own, with an axis, a legend, ' +
        'a crosshair tooltip and a log scale switch. Use it when the point of the answer is a trend: ' +
        'a value sampled over time (sessions, cache use, object counts), or a cost as something ' +
        'grows (how long an operation takes at each size). The first column is x: a number, a ' +
        'DateAndTime, or a label in order; each other column of numbers is a line. To sample over ' +
        'time, the code can wait between readings with `(Delay forMilliseconds: n) wait`, but keep ' +
        'the whole run under 30 seconds, since the session is busy until it ends; to measure cost, ' +
        'time each size with `Time millisecondsToRun: [...]`. ' +
        TABLE_CODE,
      {
        ...tableArgs,
        subtitle: z
          .string()
          .optional()
          .describe(
            'What the numbers measure and in what unit, e.g. "Milliseconds per 1,000 adds"',
          ),
      },
      async (args) => await showTableFromCode(args, 'line'),
    );

    server.tool(
      'show_timeline_in_jasper',
      'Show events over time as a timeline in an editor tab of its own: a lane for each session, ' +
        'process or test class, each event a bar from its start to its end, or a diamond for a ' +
        'moment, with a tooltip of its details. Use it when the answer is what happened when: ' +
        'which session held which lock and who waited, sessions and their transactions, the ' +
        'phases of a long run, tests in the order they ran and how long each took. Each row is ' +
        '`{ lane. label. start. end. detail... }`: lane names the row it sits in (a session, a ' +
        'class); label is the kind of event, from a few kinds, since each kind gets a colour ' +
        '(e.g. "write lock", "read lock", "in transaction"), with what it was about in a detail ' +
        'column; start and end are DateAndTimes, or numbers of milliseconds from the start with ' +
        'the unit in the heading, e.g. "Start (ms)"; end is nil for a moment, such as a failed ' +
        'commit. A class or method in a row lets the user open it. Locks come from sampling ' +
        '`System systemLocks`, a Dictionary of session id to `{ readLocks. writeLocks. ... }`: ' +
        'read it every 100 ms or so with `(Delay forMilliseconds: n) wait`, and make a row of ' +
        'each stretch a session held a lock. A session logging out while it is read makes ' +
        '`System systemLocks` fail on some releases with error 2139, so read it as ' +
        '`[System systemLocks] on: ImproperOperation do: ' +
        '[:e | e number = 2139 ifTrue: [e retry] ifFalse: [e pass]]`. ' +
        '`System currentSessions` and ' +
        '`System descriptionOfSession:` name the sessions. Keep the whole run under 30 seconds, ' +
        'since the session is busy until it ends. ' +
        TABLE_CODE,
      {
        ...tableArgs,
        columns: z
          .array(z.string())
          .min(3)
          .describe(
            'The headings, lane first, e.g. ["Session", "Event", "Start", "End", "Object"]',
          ),
        subtitle: z
          .string()
          .optional()
          .describe(
            'What the timeline shows, in a few words, e.g. "Locks held, sampled every 100 ms"',
          ),
      },
      async (args) => await showTableFromCode(args, 'timeline'),
    );

    server.tool(
      'profile_in_jasper',
      "Run Smalltalk under GemStone's sampling profiler and show where its time went as a flame " +
        'graph in an editor tab of its own: each method as wide as its share of the samples, ' +
        'stacked under what called it; the user can zoom into a method and open it. Use it, ' +
        'without waiting to be asked for a profile, for any question about time or speed: how ' +
        'long something takes, how fast it is, timing or benchmarking it, why it is slow, which ' +
        'way is faster, where the time goes, or what an operation really runs; to compare ways, ' +
        'profile them in one run. `code` is Smalltalk run on the stone as the body of a block, as for ' +
        'show_classes_in_search; it runs once, so make it do enough work to take at least a few ' +
        'hundred milliseconds (loop it if needed), and keep it under 30 seconds, since the ' +
        'session is busy until it ends. It must not commit or change data the user cares about. ' +
        'Afterwards name the two or three methods where the most time goes, in a sentence or two.',
      {
        title: z
          .string()
          .min(1)
          .describe('What was profiled, e.g. "Adding 100,000 strings to a Set"'),
        code: z.string().min(1).describe('Smalltalk to profile'),
        subtitle: z
          .string()
          .optional()
          .describe('A few words on what the code does, shown under the title'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const profile = profileFromCode((code) => executeString(session, code), args.code);
          if (profile.nodes.length === 0 || profile.samples === 0) {
            return (
              'The profiler took no samples, so nothing was shown: the code ran too quickly. ' +
              'Repeat its work in a loop and profile it again.' +
              (profile.error ? ` The code also signalled: ${profile.error}` : '')
            );
          }
          const shown =
            (await ui.showProfile(args.title, args.subtitle, profile, args.code)) +
            ' Where the time went, as shares of all samples (itself / with what it calls): ' +
            hotMethods(profile)
              .slice(0, 8)
              .map(
                (h) =>
                  `${h.name} ${percent(h.self, profile.samples)} / ${percent(h.total, profile.samples)}`,
              )
              .join('; ') +
            '.';
          return profile.error
            ? `${shown} The code signalled an error part way, so this is only the run until then: ${profile.error}`
            : shown;
        })(),
    );

    server.tool(
      'show_trail_in_search',
      'Show the methods to read, in order, to see how something works, as a numbered list in a new ' +
        "tab of Jasper's Assistant Results panel, each with a note on what it does there. Use it when the user asks how " +
        'something works or which methods to read (for where something happens, use ' +
        'show_sequence_diagram_in_jasper instead): follow the real sends, from where it starts ' +
        'to where the work is done, usually 3 to 12 steps. Give the main steps depth 0; where you ' +
        'follow a step into the methods it sends, list those right after it at depth 1 (2 for ' +
        'deeper), so the main steps stand out. Give each step a focus: the lines its note is about, ' +
        'copied from the method. Afterwards reply with one or two ' +
        'sentences; do not repeat the steps.',
      {
        title: z.string().min(1).describe('What the trail shows, e.g. "How an order is priced"'),
        steps: z
          .array(
            z.object({
              className: z.string().min(1).describe('The class that implements it, e.g. "Order"'),
              dictionary: z
                .string()
                .optional()
                .describe('Its dictionary, if the name is ambiguous'),
              classSide: z.boolean().optional().describe('True for a class-side method'),
              selector: z.string().min(1).describe('e.g. "priceWith:"'),
              note: z
                .string()
                .min(1)
                .describe('Its part in the trail, under 60 characters, e.g. "adds the tax"'),
              depth: z
                .number()
                .int()
                .min(0)
                .max(4)
                .optional()
                .describe('0 for a main step; 1 for a method the step above it sends; and so on'),
              focus: z
                .string()
                .optional()
                .describe(
                  'The code in this method the note is about, copied exactly from its source: ' +
                    'a statement or a few lines, so Jasper can mark it and open the method there',
                ),
            }),
          )
          .min(1)
          .max(30),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const methods = trailMethods((code) => executeString(session, code), args.steps);
          const { found, missing } = matchTrail(args.steps, methods);
          if (found.length === 0) {
            return 'None of the steps names a method that exists, so nothing was shown.';
          }
          const shown = await ui.showTrail(args.title, found);
          if (missing.length === 0) return shown;
          const names = missing.map(
            (s) => `${s.className}${s.classSide ? ' class' : ''}>>${s.selector}`,
          );
          return `${shown} Left out, since no such method exists: ${names.join(', ')}.`;
        })(),
    );

    const colourBy = z
      .enum(COLOUR_BY as [ColourBy, ...ColourBy[]])
      .optional()
      .describe(
        'Colour the methods by what Jasper reads from the stone, when the question is about ' +
          'it: changes (how many versions each has had), unsent (no senders found) or length ' +
          '(lines of source). The values come back in the answer.',
      );
    const methodName = z
      .string()
      .min(1)
      .describe('A method as Class>>selector, or Class class>>selector for a class-side one');
    const tour = z
      .array(
        z.object({
          at: z
            .string()
            .min(1)
            .describe('A class or a method (Class>>selector) drawn on the diagram'),
          note: z.string().min(1).describe('What happens there, under 80 characters'),
        }),
      )
      .max(TOUR_LIMIT)
      .optional()
      .describe(
        'For a "where" question: the answer as stops in order, each a class or method on the ' +
          'diagram. The tab lights the first, dims the rest, and the user steps through them.',
      );
    const tourHint =
      ' For a question of where something happens ("where do orders get saved?"), draw ' +
      'show_sequence_diagram_in_jasper whenever there is an order of events to follow. Use this ' +
      'diagram, with a tour (the stops that answer it, in order, and enough around them to ' +
      'place them), only when the question is about where data lives or nothing happens in ' +
      'an order.';
    server.tool(
      'show_call_graph_in_jasper',
      'Show how methods call each other as a call graph in an editor tab of its own: a box per ' +
        'method, an arrow from each caller to each method it calls, laid out from where the chains ' +
        'start. Use it when the user asks about call chains: what calls a method, what a method ' +
        'ends up calling, how one method reaches another, or which paths lead somewhere. Follow ' +
        'the real sends (read the methods; use senders and implementors) and give each call once. ' +
        "Jasper checks each call against the caller's compiled code: a call whose selector the " +
        'caller does not send (a perform: of a computed Symbol, a guess) is drawn dashed and ' +
        `named in the answer. At most ${CALL_GRAPH_LIMIT} methods. Afterwards reply with one or ` +
        'two sentences; do not repeat the graph.' +
        tourHint +
        ' A call graph suits where behaviour happens.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the graph shows, e.g. "How a commit reaches the log"'),
        subtitle: z
          .string()
          .optional()
          .describe('A few words on what the graph shows, under the title'),
        calls: z
          .array(
            z.object({
              caller: methodName,
              callee: methodName,
              note: z
                .string()
                .optional()
                .describe('Why or when it makes this call, under 60 characters'),
            }),
          )
          .min(1)
          .max(120),
        notes: z
          .array(z.object({ method: methodName, note: z.string().min(1) }))
          .optional()
          .describe("A method's part in the chains, under 60 characters, for the ones worth one"),
        tour,
        colourBy,
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const notes = new Map<string, string>();
          for (const n of args.notes ?? []) {
            const ref = parseMethodRef(n.method);
            if (ref) notes.set(methodNoteKey(ref.className, ref.classSide, ref.selector), n.note);
          }
          const { graph, unknown, overLimit } = callGraphFromCalls(
            (code) => executeString(session, code),
            args.calls,
            notes,
          );
          if (graph.calls.length === 0) {
            return (
              'No call joins two methods that exist, so nothing was shown.' +
              (unknown.length ? ` Not methods: ${unknown.join(', ')}.` : '')
            );
          }
          const toured = args.tour ? lightTour(args.tour, callGraphPlaces(graph)) : undefined;
          const { colouring, unread } = await readColouring(
            session,
            classDiagramExecutor(session),
            args.colourBy,
            { kind: 'callGraph', ...graph },
          );
          const said = [
            await ui.showCallGraph(
              args.title,
              args.subtitle,
              { ...graph, tour: keptStops(toured) },
              colouring,
            ),
          ];
          if (toured?.missed.length) said.push(missedSentence(toured.missed).trim());
          if (unread) said.push(unread);
          if (unknown.length)
            said.push(`Left out, since no such method exists: ${unknown.join(', ')}.`);
          if (overLimit) {
            said.push(`Only the first ${CALL_GRAPH_LIMIT} methods are placed.`);
          }
          const unfound = graph.calls.filter((c) => !c.found);
          if (unfound.length) {
            const name = (i: number) => {
              const m = graph.methods[i].method;
              return methodNoteKey(m.className, m.isMeta, m.selector);
            };
            said.push(
              "Drawn dashed, since the caller's code does not send the selector: " +
                unfound.map((c) => `${name(c.from)} -> ${name(c.to)}`).join(', ') +
                '.',
            );
          }
          return said.join(' ');
        })(),
    );

    server.tool(
      'show_sequence_diagram_in_jasper',
      'Show a story through the code, step by step, as a sequence diagram in an editor tab of ' +
        "its own, with the same steps listed in Jasper's Assistant Results panel: a column for " +
        'each class, and an arrow for each step, in the order the steps ' +
        'run, from the class that sends the message to the class whose method runs. Use it when ' +
        'the user asks to be walked through what happens, in order, across several classes: ' +
        '"walk me through an order from receiving it to payment", "what happens when a truck ' +
        'leaves". Follow the real sends (read the methods). Give each step the method that runs ' +
        'and the method that sends it; leave out the caller for a step that starts from outside ' +
        'the code (the user, a scheduler, a test), and name that in startedBy. A method may run ' +
        'more than once. Where the story waits (time passes, a person acts), say so in waits on ' +
        'the step after the wait. Put steps that repeat, branch, happen only sometimes or end ' +
        'the story early in frames, each condition with its code. Where the story can end ' +
        'early (a refusal, an error signalled, an early ^), draw what happens instead as its own ' +
        'steps inside a break frame with that condition; when the method sends nothing on the ' +
        'way out, put the break around the step whose method ends it. The note of the step ' +
        'before says only what happens on the path drawn, never "refuse if" or "unless". Give each step a focus: the lines its note is about, copied ' +
        "from the method. Jasper checks each step against its caller's compiled code: " +
        'one whose selector the caller does not send is drawn dashed and named in the answer. ' +
        `At most ${SEQUENCE_LIMIT} steps. Afterwards reply with one or two sentences; do not ` +
        'repeat the steps.' +
        ' It is also the answer to a question of where something happens ("where do orders ' +
        'get saved?", "where does a Dictionary grow?"): draw the steps that lead there, and ' +
        'mark with answersQuestion the step or steps where it happens. The tab opens on the ' +
        'first of those, the rest dimmed, and its steps, the list in Assistant Results and the ' +
        'code move together as the user steps through them.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the steps show, e.g. "From a new order to its payment"'),
        subtitle: z
          .string()
          .optional()
          .describe('A few words on what the diagram shows, under the title'),
        startedBy: z
          .string()
          .optional()
          .describe('Who or what starts the steps that have no caller, e.g. "Customer"'),
        steps: z
          .array(
            z.object({
              caller: methodName
                .optional()
                .describe('The method that sends this step; leave out for a step from outside'),
              callee: methodName.describe('The method that runs in this step'),
              note: z
                .string()
                .optional()
                .describe('What happens in this step, under 60 characters'),
              waits: z
                .string()
                .optional()
                .describe(
                  'What the story waits for before this step, e.g. "until the route is due"',
                ),
              focus: z
                .string()
                .optional()
                .describe(
                  'The code in the method that runs that the note is about, copied exactly from ' +
                    'its source: a statement or a few lines, so Jasper can open the method there',
                ),
              answers: z
                .string()
                .optional()
                .describe(
                  'What the method answers, only when that matters to the story, e.g. "the ' +
                    'invoice": drawn as an arrow back to the sender',
                ),
              answersQuestion: z
                .boolean()
                .optional()
                .describe(
                  'For a "where" question: true on the step or steps where what the user asked ' +
                    'about happens',
                ),
            }),
          )
          .min(1)
          .max(SEQUENCE_LIMIT * 2),
        frames: z
          .array(
            z.object({
              kind: z
                .enum(['loop', 'alt', 'opt', 'break'])
                .describe(
                  'loop: steps that repeat (do:, whileTrue:, timesRepeat:); alt: a choice ' +
                    'between branches (ifTrue:ifFalse:), one section each; opt: steps that ' +
                    'happen only sometimes (ifTrue: alone, ifEmpty:); break: steps that end the ' +
                    'story early (an early ^, an error signalled)',
                ),
              sections: z
                .array(
                  z.object({
                    condition: z
                      .string()
                      .min(1)
                      .describe('When it runs, in a few words, e.g. "each line", "van is full"'),
                    code: z
                      .string()
                      .optional()
                      .describe(
                        'The condition as written, copied exactly from the method that sends ' +
                          'the first step, e.g. "lines do:": Jasper checks it is there',
                      ),
                    firstStep: z.number().int().min(1).describe('Its first step, numbered from 1'),
                    lastStep: z.number().int().min(1).describe('Its last step'),
                  }),
                )
                .min(1)
                .describe('One section; for alt, one per branch, in order'),
            }),
          )
          .optional()
          .describe(
            'Boxes around steps that loop, choose a branch, happen only sometimes, or exit. ' +
              'Frames nest or keep apart; they never cross.',
          ),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const { sequence, unknown, overLimit, badFrames } = sequenceFromSteps(
            (code) => executeString(session, code),
            args.steps,
            args.frames,
          );
          if (sequence.steps.length === 0) {
            return (
              'None of the steps names a method that exists, so nothing was shown.' +
              (unknown.length ? ` Not methods: ${unknown.join(', ')}.` : '')
            );
          }
          if (args.startedBy) sequence.startedBy = args.startedBy;
          const said = [await ui.showSequence(args.title, args.subtitle, sequence)];
          if (unknown.length) {
            said.push(
              `Not methods, so their steps were left out (a caller that is not one is drawn ` +
                `as from outside): ${unknown.join(', ')}.`,
            );
          }
          if (overLimit) said.push(`Only the first ${SEQUENCE_LIMIT} steps are drawn.`);
          if (badFrames.length) {
            said.push(
              `Left out, since they hold no step drawn or cross another frame: ${badFrames.join(', ')}.`,
            );
          }
          const unchecked = (sequence.frames ?? []).flatMap((f) =>
            f.sections
              .filter((sec) => sec.codeFound === false)
              .map((sec) => `${f.kind} [${sec.condition}]`),
          );
          if (unchecked.length) {
            said.push(
              'Drawn dashed, since its code is not in the method that sends its first step: ' +
                `${unchecked.join(', ')}.`,
            );
          }
          const unfound = sequence.steps.map((st, i) => ({ st, i })).filter(({ st }) => !st.found);
          if (unfound.length) {
            said.push(
              "Drawn dashed, since the caller's code does not send the selector: steps " +
                unfound.map(({ i }) => i + 1).join(', ') +
                '.',
            );
          }
          return said.join(' ');
        })(),
    );

    server.tool(
      'show_method_cards_in_jasper',
      'Lay out methods as cards on a canvas in an editor tab of its own: each card holds a ' +
        "method's code, with lines between the cards for the sends that join them. The user " +
        'drags the cards about and clicks any message in a card to open the method it runs as ' +
        'a new card beside it, with a line from the click, so the path they read stays on ' +
        'screen. Use it when the user wants to read several methods side by side and explore ' +
        'from them: "lay out the methods that price an order", "put the implementors of ' +
        '#total side by side", "what would I touch to add a discount?". For steps in a set ' +
        'order use show_sequence_diagram_in_jasper or show_trail_in_search instead. Give the ' +
        'methods that matter most first, usually 3 to 8, each with a note on its part and a ' +
        'focus. Give a link for each send between two cards that the user should follow; ' +
        "Jasper checks it against the first card's compiled code and dashes one it does not " +
        `send. At most ${CARDS_LIMIT} cards. Afterwards reply with one or two sentences; do ` +
        'not repeat the code.',
      {
        title: z.string().min(1).describe('What the cards show, e.g. "Pricing an order"'),
        subtitle: z
          .string()
          .optional()
          .describe('A few words on what the cards show, beside the title'),
        cards: z
          .array(
            z.object({
              method: methodName.describe('The method on the card'),
              note: z.string().optional().describe('Its part in the answer, under 80 characters'),
              focus: z
                .string()
                .optional()
                .describe(
                  'The code in the method the note is about, copied exactly from its source: ' +
                    'a statement or a few lines, which the card marks and scrolls to',
                ),
            }),
          )
          .min(1)
          .max(CARDS_LIMIT * 2),
        links: z
          .array(
            z.object({
              from: methodName.describe('The card whose method sends the message'),
              to: methodName.describe('The card whose method runs'),
              note: z.string().optional().describe('What the send is for, a few words'),
            }),
          )
          .optional()
          .describe('Lines between cards, for the sends that join them'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const { cards, unknown, overLimit } = cardsFromNamed(
            (code) => executeString(session, code),
            args.cards,
            args.links,
          );
          if (cards.cards.length === 0) {
            return (
              'None of the cards names a method that exists, so nothing was shown.' +
              (unknown.length ? ` Not methods: ${unknown.join(', ')}.` : '')
            );
          }
          const said = [await ui.showMethodCards(args.title, args.subtitle, cards, session.id)];
          if (unknown.length)
            said.push(`Left out, since no such method exists: ${unknown.join(', ')}.`);
          if (overLimit) said.push(`Only the first ${CARDS_LIMIT} cards are laid out.`);
          const unfound = cards.links.filter((l) => !l.found);
          if (unfound.length) {
            const name = (i: number) => {
              const m = cards.cards[i].method;
              return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
            };
            said.push(
              "Drawn dashed, since the first card's code does not send the second one's " +
                `selector: ${unfound.map((l) => `${name(l.from)} -> ${name(l.to)}`).join(', ')}.`,
            );
          }
          return said.join(' ');
        })(),
    );

    server.tool(
      'highlight_code_in_jasper',
      "Open one method in Jasper's editor with the code you point out highlighted, each piece " +
        'with a note shown at the end of its line and on hover; the user steps through them with ' +
        'Next and Previous. Use it whenever the user asks to see, find or point out things inside one ' +
        'method: its strings, comments, literals or sends of a selector, where in it something ' +
        'happens, which code in it does something ("the code in this test that adds to the ' +
        'collection"), or what to look at in it; and for a problem you find in a method when you ' +
        'have no fix to propose ' +
        '(with a fix, use propose_changes_in_jasper). Quote the code exactly as it is in the ' +
        "method's source, a statement or a few lines each, never line numbers: Jasper finds each " +
        'quote and highlights every place it is. Mark a piece as a problem to give it a squiggle ' +
        `and a row in the Problems panel. One method per call; at most ${HIGHLIGHT_LIMIT} pieces. ` +
        'Afterwards answer in a sentence or two; do not repeat the code or the notes.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the highlights show, e.g. "Where testAddAll adds to the collection"'),
        className: z.string().min(1).describe('The class, e.g. "OrderLine"'),
        classSide: z.boolean().optional().describe('True for a class-side method'),
        selector: z.string().min(1).describe('The selector, e.g. "total" or "at:put:"'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        highlights: z
          .array(
            z.object({
              code: z
                .string()
                .min(1)
                .describe(
                  "Code copied exactly from the method's source: a statement or a few lines",
                ),
              note: z.string().optional().describe('Why this code matters, under 60 characters'),
              problem: z
                .boolean()
                .optional()
                .describe('True when this code is wrong, rather than just worth seeing'),
            }),
          )
          .min(1)
          .max(HIGHLIGHT_LIMIT),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const [method] = trailMethods(
            (code) => executeString(session, code),
            [{ ...args, note: '' }],
          );
          const name = `${args.className}${args.classSide ? ' class' : ''}>>${args.selector}`;
          if (!method) return `There is no method ${name}, so nothing was highlighted.`;
          const source = queries.getMethodSource(
            session,
            method.className,
            method.isMeta,
            method.selector,
            method.environmentId,
            method.dictName,
          );
          const { found, missing } = locateHighlights(source, args.highlights);
          const notFound = missing.length
            ? ` Not in its source, so not highlighted: ${missing.map((h) => JSON.stringify(h.code)).join(', ')}.`
            : '';
          if (found.length === 0) return `Nothing was highlighted.${notFound}`;
          return (
            (await ui.showCodeHighlights(args.title, method, source, found, session.id)) + notFound
          );
        })(),
    );

    server.tool(
      'read_debugger_stack',
      "Read the stack of the process stopped in Jasper's Debugger: the error it stopped with, and " +
        'each frame with its number, method, receiver, arguments and temporaries, each value cut ' +
        `to ${LISTED_VALUE_CHARS} characters. Use it ` +
        'when the user asks why their code stopped or failed, or anything about the Debugger, its ' +
        'stack or a frame. With `frame`, read that one frame: its instance variables too, up to ' +
        `${DEFAULT_MAX_FIELD_CHARS} characters of each value, and its source with the line it is ` +
        'stopped on marked. A value ending in ... was cut. Read the frames ' +
        'you need before saying what went wrong. The answer starts with the id of the stack, ' +
        'which mark_frames_in_jasper needs; it changes each time the user steps or resumes.',
      {
        frame: z.number().int().min(1).optional().describe('One frame to read, by its number'),
        stack: z
          .string()
          .optional()
          .describe('The stack id to read from; the Debugger used last when left out'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          return await ui.readDebuggerStack(session.id, args.stack, args.frame);
        })(),
    );

    server.tool(
      'mark_frames_in_jasper',
      "Mark the frames that matter in the stack of Jasper's Debugger, each with a note under it. " +
        'Use it after read_debugger_stack whenever your answer is about particular frames: where ' +
        'the error shows up, where the bad value came from, which frame is worth looking at. ' +
        'Mark only the few frames that explain it, not every frame. The marks replace any you ' +
        'made before; the user can clear them. Afterwards answer in a sentence or two; do not ' +
        'repeat the notes.',
      {
        title: z.string().min(1).describe('What the marks show, e.g. "Why the total is nil"'),
        stack: z.string().min(1).describe('The stack id read_debugger_stack gave'),
        frames: z
          .array(
            z.object({
              frame: z.number().int().min(1).describe("The frame's number in that stack"),
              note: z.string().min(1).describe('Why this frame matters, under 80 characters'),
            }),
          )
          .min(1)
          .max(20),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          return await ui.markDebuggerFrames(args.title, args.stack, args.frames, session.id);
        })(),
    );

    server.tool(
      'show_references_in_jasper',
      'Find what points at one object, across the whole repository, and show it in Jasper as a ' +
        'graph in an editor tab: a box for each class whose instances hold a reference to the ' +
        'object, with how many, and an arrow to the object. Use it when the user asks what ' +
        'refers to or holds on to an object; for why it is alive, use show_path_to_root_in_jasper. ' +
        '`code` is Smalltalk run on the stone as the body of a block: it may declare temporaries, ' +
        'must not use ^, and its last expression is the object. The scan sees only committed ' +
        'objects, and runs only when the session has no uncommitted changes, since it aborts the ' +
        'session; otherwise it says so and shows nothing. The answer lists each class and count; ' +
        'answer from those in a sentence or two.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the graph shows, e.g. "References to the Config global"'),
        code: z.string().min(1).describe('Smalltalk whose last expression is the object'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const oop = await objectFromCode(assistantCodeExecutor(session), args.code);
          const header = await fetchObjectHeaderAsync(assistantCodeExecutor(session), oop);
          let result;
          try {
            result = await referrers(scanExecutor(session), oop);
          } finally {
            await ui.afterScan(session);
          }
          if (result.kind === 'needsCommit') {
            return (
              'Nothing was shown: the session has uncommitted changes, and GemStone scans for ' +
              'references only on a session with none, since the scan aborts it. Ask the user ' +
              'whether to commit or abort first.'
            );
          }
          if (result.kind === 'unavailable') {
            return `Nothing was shown: GemStone could not scan for references to it: ${result.reason}`;
          }
          if (result.groups.length === 0) {
            return 'Nothing in the repository points at it, so nothing was shown.';
          }
          const print = header?.printString ?? '';
          const found: FoundReferences = {
            sessionId: session.id,
            target: {
              oop: oop.toString(),
              className: header?.className ?? '',
              printString:
                print.length > INSPECTED_PRINT_LIMIT
                  ? `${print.slice(0, INSPECTED_PRINT_LIMIT)}...`
                  : print,
            },
            groups: result.groups,
            scanMillis: result.scanMillis,
          };
          return `${await ui.showReferences(args.title, found)}\n${referencesReply(result.groups)}`;
        })(),
    );

    server.tool(
      'show_path_to_root_in_jasper',
      'Find why one object is alive: one chain of objects from a root of the repository (such ' +
        'as Globals or a user profile) down to it, each holding the next, and show it in Jasper ' +
        'as a graph in an editor tab. Use it when the user asks why an object is not garbage ' +
        'collected, what keeps it alive, or how it is reached. It finds one path, not every ' +
        'path; for everything that points at the object directly, use ' +
        'show_references_in_jasper. `code` is Smalltalk run on the stone as the body of a ' +
        'block: it may declare temporaries, must not use ^, and its last expression is the ' +
        'object. The scan sees only committed objects, and runs only when the session has no ' +
        'uncommitted changes, since it aborts the session; otherwise it says so and shows ' +
        'nothing. The answer lists each step; answer from those in a sentence or two.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the path shows, e.g. "Path from Root to the Config global"'),
        code: z.string().min(1).describe('Smalltalk whose last expression is the object'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const oop = await objectFromCode(assistantCodeExecutor(session), args.code);
          let result;
          try {
            result = await pathToRoot(scanExecutor(session), oop);
          } finally {
            await ui.afterScan(session);
          }
          switch (result.kind) {
            case 'needsCommit':
              return (
                'Nothing was shown: the session has uncommitted changes, and GemStone finds a ' +
                'path to a root only on a session with none, since the scan aborts it. Ask the ' +
                'user whether to commit or abort first.'
              );
            case 'unavailable':
              return `Nothing was shown: GemStone could not find a path to it: ${result.reason}`;
            case 'unreachable':
              return (
                'Nothing was shown: no root reaches the object, so it is garbage and will be ' +
                'collected (or it is new and not yet committed). Objects Jasper has inspected ' +
                'in this session stay alive until it logs out, even so.'
              );
          }
          const reply =
            result.steps.length === 1
              ? "The object is in the set GemStone's path finder starts from (user profiles, " +
                'symbol dictionaries and objects close to them), so it shows as a root of its ' +
                'own.'
              : rootPathReply(result.steps);
          const shown = await ui.showRootPath(args.title, {
            sessionId: session.id,
            steps: result.steps,
          });
          return `${shown}\n${reply}`;
        })(),
    );

    server.tool(
      'inspect_in_jasper',
      "Open one object in Jasper's Inspector, the one the user chose in their settings, where " +
        'they see its instance variables, elements or entries, and can click into each. Use it ' +
        'when the user asks about one object: what is in it, what its slots hold, what a global ' +
        'or a variable refers to ("what is in UserGlobals at: #Config?", "show me the first ' +
        'order"), rather than listing its slots in chat. `code` is Smalltalk run on the stone as ' +
        'the body of a block: it may declare temporaries, must not use ^, and its last expression ' +
        'is the object. The answer tells you its class, how it prints, its instance variables ' +
        'and its first elements or entries; answer from those in a sentence or two.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the object is, e.g. "The Config global" or "The first order"'),
        code: z.string().min(1).describe('Smalltalk whose last expression is the object'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const oop = await objectFromCode(assistantCodeExecutor(session), args.code);
          // The reads that follow are a few small, bounded ones, as the Inspector's own are.
          const object = inspectObject((code) => executeString(session, code), oop);
          return `${await ui.showObject(args.title, object, session.id)}\n${inspectedReply(object)}`;
        })(),
    );

    const heldClass = z.object({
      variable: z.string().min(1).describe('The instance variable, e.g. "lines"'),
      className: z.string().min(1).describe('The class of what it holds, e.g. "OrderLine"'),
      many: z.boolean().optional().describe('True when it is a collection of them'),
      note: z.string().optional().describe('Anything worth knowing, under 60 characters'),
    });
    server.tool(
      'show_class_diagram_in_jasper',
      'Show how classes relate as a class diagram in an editor tab of its own: a box per class ' +
        'with its instance variables and methods, and lines for what each inherits from, holds ' +
        'and uses. Use it whenever the user asks for a class diagram or how classes relate or ' +
        'interact, instead of drawing one in chat. It draws classes in the stone, and classes ' +
        'you proposed with propose_changes_in_jasper that the user has not applied yet, marked ' +
        'as new or changed: give the titles of those proposals. Jasper reads inheritance and ' +
        'uses from the definitions and the code itself, so give only what it cannot know: what ' +
        'instance variables hold, for the ones that hold another class of the diagram (a ' +
        "proposal's own holds are drawn without giving them again). Test classes are drawn when " +
        `the user asks for them in the tab. At most ${CLASS_DIAGRAM_LIMIT} classes. Afterwards ` +
        'reply with one or two sentences; do not repeat the diagram.' +
        tourHint +
        ' A class diagram suits where data lives or which class does a job.',
      {
        title: z.string().min(1).describe('What it shows, e.g. "The warehouse classes"'),
        subtitle: z.string().optional().describe('A few words more, under the title'),
        classes: z
          .array(z.string().min(1))
          .optional()
          .describe('The classes in the stone to draw, besides those of the proposals'),
        proposals: z
          .array(z.string().min(1))
          .optional()
          .describe('The titles of your proposals whose classes to draw'),
        holds: z
          .array(heldClass.extend({ holder: z.string().min(1).describe('The class it is in') }))
          .optional()
          .describe('What instance variables hold, from how the code uses them'),
        notes: z
          .array(z.object({ className: z.string().min(1), note: z.string().min(1) }))
          .optional()
          .describe("A class's part in it, under 60 characters, for the ones worth one"),
        tour,
        colourBy,
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const plain = (title: string) => title.trim().toLowerCase();
          const asked = new Set((args.proposals ?? []).map(plain));
          const made = asked.size > 0 ? ui.proposals(session.id) : [];
          const proposals = made.filter((p) => asked.has(plain(p.title)));
          const titles = new Set(made.map((p) => plain(p.title)));
          const missing = (args.proposals ?? []).filter((t) => !titles.has(plain(t)));
          if (missing.length) {
            throw new Error(
              `No proposal titled ${missing.map((t) => `"${t}"`).join(', ')} was made in this ` +
                'session. ' +
                (made.length
                  ? `Those made: ${made.map((p) => `"${p.title}"`).join(', ')}.`
                  : 'None was made.'),
            );
          }
          const execute = classDiagramExecutor(session);
          const { diagram, problems } = await readClassDiagram(execute, {
            classNames: args.classes ?? [],
            proposals: await Promise.all(proposals.map((p) => rereadProposalNb(execute, p))),
            holds: args.holds,
            notes: new Map((args.notes ?? []).map((n) => [n.className, n.note])),
          });
          const leftOut = problems.length ? ` Left out: ${problems.join('; ')}.` : '';
          if (diagram.classes.length === 0) return `Nothing was drawn: no class to draw.${leftOut}`;
          const toured = args.tour ? lightTour(args.tour, classDiagramPlaces(diagram)) : undefined;
          const missed = toured ? missedSentence(toured.missed) : '';
          const { colouring, unread } = await readColouring(session, execute, args.colourBy, {
            kind: 'classDiagram',
            ...diagram,
          });
          const shown = await ui.showClassDiagram(
            args.title,
            args.subtitle,
            { ...diagram, tour: keptStops(toured) },
            colouring,
          );
          return shown + leftOut + missed + (unread ? ` ${unread}` : '');
        })(),
    );

    server.tool(
      'propose_changes_in_jasper',
      "Propose changes to the user's code for them to review and apply: new or changed " +
        'methods and class definitions, class comments, deleted methods and classes, and classes ' +
        'moved to another dictionary or class category. It is ' +
        'the only way you create, change or delete code, even when the user asks you to make ' +
        'the change. Jasper shows each as a diff against what the stone has now, in a tab where ' +
        'the user ticks the changes they want and applies them, or opens one in the diff editor ' +
        'to edit it first. Nothing is compiled until the user applies it. Give a method its ' +
        'whole source, starting with its selector line; a class definition as the subclass: ' +
        "message that defines it; an instance variable the new code needs goes in its class's " +
        'definition, and a class keeps its category there, filed elsewhere only by a moveClass ' +
        'change. Deleting a class takes its subclasses too only when they are ' +
        'proposed for deletion as well. When the changes create classes, give each a class ' +
        'comment and pass an example: once the user applies them, Jasper shows the new classes ' +
        'and offers to open the example in a Workspace, so do not show them yourself. Jasper applies ' +
        'class definitions first, then comments and methods, then moves and deletions, and copies methods ' +
        'forward when a definition makes a new version of a class. Applying them is one Undo ' +
        `for the user. At most ${PROPOSAL_LIMIT} changes a call. When the request needs more, ` +
        'send them as the parts of one proposal, each call with the same title and its part: ' +
        'Jasper joins them in one tab with one Apply, in the right order across every part. ' +
        'Never propose one model as several proposals.',
      {
        title: z
          .string()
          .min(1)
          .describe(
            'What the changes do, e.g. "Fix rounding in Order>>total"; the same for every part, ' +
              'with no part number in it',
          ),
        part: z
          .object({
            number: z.number().int().min(1).describe('Which part this is, from 1'),
            of: z.number().int().min(1).describe('How many parts there are in all'),
            name: z.string().optional().describe('What is in it, e.g. "products and stock"'),
          })
          .optional()
          .describe(
            `For more than ${PROPOSAL_LIMIT} changes: which part this call is. Send them in order, ` +
              'a class defined in the same part as its methods or an earlier one. A part sent ' +
              'again replaces itself, except part 1, which starts the proposal over',
          ),
        reason: z
          .string()
          .optional()
          .describe('Why, in a sentence or two, shown above the changes'),
        changes: z
          .array(
            z.object({
              kind: z.enum([
                'method',
                'deleteMethod',
                'classDefinition',
                'classComment',
                'deleteClass',
                'moveClass',
              ]),
              className: z
                .string()
                .optional()
                .describe('The class of a method, deletion, comment or move, e.g. "Order"'),
              classSide: z.boolean().optional().describe('True for a class-side method'),
              dictionary: z.string().optional().describe("The class's dictionary, if ambiguous"),
              source: z.string().optional().describe("A method's whole new source"),
              category: z.string().optional().describe("A new method's category"),
              selector: z.string().optional().describe('The selector of a method to delete'),
              toDictionary: z
                .string()
                .optional()
                .describe('For a move: the symbol dictionary to move the class into'),
              toCategory: z
                .string()
                .optional()
                .describe('For a move: the class category to file the class under'),
              definition: z
                .string()
                .optional()
                .describe('A class definition, as subclass: message'),
              comment: z
                .string()
                .optional()
                .describe('A class comment: what the class is for, what its variables hold'),
              holds: z
                .array(heldClass)
                .optional()
                .describe(
                  'For a class definition: what its instance variables that refer to other ' +
                    "classes of the user's hold, for the class diagram",
                ),
              why: z.string().optional().describe('Why this change, under 80 characters'),
            }),
          )
          .min(1)
          .max(PROPOSAL_LIMIT),
        example: z
          .object({
            className: z.string().min(1).describe('A class the changes create'),
            code: z.string().min(1).describe(EXAMPLE_CODE),
          })
          .optional()
          .describe('For changes that create classes: an example of using the one called first'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const specs: ChangeSpec[] = [];
          const moves: MoveSpec[] = [];
          const problems: string[] = [];
          for (const c of args.changes) {
            if (c.kind === 'moveClass') {
              if (c.className) moves.push({ ...c, className: c.className });
              else problems.push('a move that names no class');
            } else if (c.kind === 'classDefinition') {
              if (c.definition) {
                specs.push({
                  kind: c.kind,
                  definition: c.definition,
                  why: c.why,
                  holds: c.holds,
                });
              } else problems.push('a class definition with no definition');
            } else if (!c.className) {
              const what =
                c.kind === 'method' ? 'method' : c.kind === 'classComment' ? 'comment' : 'deletion';
              problems.push(`a ${what} that names no class`);
            } else if (c.kind === 'classComment') {
              if (c.comment === undefined) problems.push(`${c.className}: a comment with no text`);
              else
                specs.push({
                  kind: 'classComment',
                  className: c.className,
                  dictionary: c.dictionary,
                  comment: c.comment,
                  why: c.why,
                });
            } else if (c.kind === 'deleteClass') {
              specs.push({
                kind: 'deleteClass',
                className: c.className,
                dictionary: c.dictionary,
                why: c.why,
              });
            } else if (c.kind === 'method' && c.source) {
              specs.push({ ...c, kind: 'method', className: c.className, source: c.source });
            } else if (c.kind === 'deleteMethod' && c.selector) {
              specs.push({
                ...c,
                kind: 'deleteMethod',
                className: c.className,
                selector: c.selector,
              });
            } else {
              problems.push(
                `${c.className}: a ${c.kind === 'method' ? 'method with no source' : 'deletion with no selector'}`,
              );
            }
          }
          const execute = (code: string) => executeString(session, code);
          const { part } = args;
          const held =
            part && part.number > 1
              ? ui.proposals(session.id).find((p) => p.parts && p.title === args.title)
              : undefined;
          // Read again: the user may have applied some of it since.
          const earlier = held && rereadProposal(execute, held);
          const read = readProposal(execute, args.title, args.reason, specs, earlier?.changes);
          problems.push(...read.problems);
          for (const move of moves) {
            const moved = readClassMove(execute, move);
            if ('problem' in moved)
              problems.push(`moving ${move.className}: ${moved.problem.replace(/\.$/, '')}`);
            else read.proposal.changes.push(...moved.proposal.changes);
          }
          const sent: Proposal = read.proposal;
          const proposal = part ? joinPart(earlier, sent, part) : sent;
          const example = args.example;
          if (example) {
            const creates = proposal.changes.some(
              (c) =>
                c.kind === 'classDefinition' && !c.oldSource && c.className === example.className,
            );
            if (creates) proposal.example = example;
            else problems.push(`the example, since the changes do not create ${example.className}`);
          }
          const leftOut = problems.length ? ` Left out: ${problems.join('; ')}.` : '';
          if (sent.changes.length === 0) return `Nothing was proposed.${leftOut}`;
          const missing = missingParts(proposal);
          const parts = !part
            ? ''
            : missing.length
              ? ` Still to send: ${partsNamed(missing)}.`
              : ` All ${proposal.parts?.total} parts are in it.`;
          return (await ui.showProposal(proposal, session.id)) + parts + leftOut;
        })(),
    );

    server.tool(
      'show_class_in_explorer',
      "Take the user to one class in Jasper's GemStone Explorer: its dictionary, class category, " +
        'class and methods panes open on it, and its definition opens in an editor. Use it ' +
        'whenever the user asks to see or go to a class.',
      {
        className: z.string().min(1).describe('The class name, e.g. "OrderLine"'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the name may be defined in more than one'),
      },
      async (args) => await uiTool(() => ui.showClass(args.className, args.dictionary))(),
    );

    // A refactoring only ever opens its preview: the user applies it, never the assistant.
    const refactoringSession = (): ActiveSession => {
      const session = getSession();
      if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
      if (session.rbSupportAvailable !== true) throw new Error(REFACTORING_NOT_INSTALLED);
      return session;
    };
    const refactoringClass = (
      session: ActiveSession,
      className: string,
      needs: Parameters<typeof findRefactoringTarget>[2],
      dictName?: string,
    ): FoundClass => {
      const found = findRefactoringTarget(
        (code) => executeString(session, code),
        className,
        needs,
        dictName,
      );
      if ('error' in found) throw new Error(found.error);
      return found;
    };
    const DICTIONARY = z
      .string()
      .min(1)
      .optional()
      .describe('Its symbol dictionary, when the class name may be defined in more than one');
    const askForMissing = (what: string) =>
      `When the user has not given ${what}, ask for it in the chat; never make one up.`;
    const openRefactoring = (refactoring: AssistantRefactoring, session: ActiveSession) =>
      ui.startRefactoring(refactoring, session.id);

    server.tool(
      'rename_method_in_jasper',
      'Rename a method: its implementors and every sender, in a scope. Jasper opens its own ' +
        'rename, filled in with your new selector and scope, for the user to check, preview and ' +
        'apply; you never apply it yourself. Choose the narrowest scope that holds every sender ' +
        'that should change: the class, its hierarchy, its dictionary, or the whole system. ' +
        'A rename keeps the number of arguments. ' +
        askForMissing('the new selector'),
      {
        className: z.string().min(1).describe('The class that defines it, e.g. "OrderLine"'),
        classSide: z.boolean().optional().describe('True for a class-side method'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        selector: z.string().min(1).describe('The selector now, e.g. "total" or "at:put:"'),
        newSelector: z.string().min(1).describe('The new selector, e.g. "sum" or "atIndex:put:"'),
        scope: z
          .enum(['class', 'hierarchy', 'dictionary', 'wholeSystem'])
          .describe('Where senders and implementors are renamed'),
        why: z
          .string()
          .optional()
          .describe('Why that scope, in a short sentence the user sees beside it'),
      },
      async (args) =>
        await uiTool(async () => {
          const problem = newSelectorProblem(args.selector, args.newSelector);
          if (problem) throw new Error(problem);
          const session = refactoringSession();
          const isMeta = args.classSide === true;
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'methods', isMeta, selectors: [args.selector] },
            args.dictionary,
          );
          return await openRefactoring(
            {
              kind: 'renameMethod',
              target,
              isMeta,
              selector: args.selector,
              newSelector: args.newSelector,
              scope: args.scope,
              why: args.why,
            },
            session,
          );
        })(),
    );

    server.tool(
      'rename_instance_variable_in_jasper',
      'Rename an instance variable in the class that defines it, its subclasses, and every ' +
        "method that uses it. Jasper opens its own rename's preview, under your new name, for " +
        'the user to check and apply; you never apply it yourself. ' +
        askForMissing('the new name'),
      {
        className: z.string().min(1).describe('The class that defines it, e.g. "OrderLine"'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        name: z.string().min(1).describe('The instance variable now, e.g. "qty"'),
        newName: z.string().min(1).describe('Its new name, e.g. "quantity"'),
      },
      async (args) =>
        await uiTool(async () => {
          const problem = newInstVarNameProblem(args.name, args.newName);
          if (problem) throw new Error(problem);
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'instVar', name: args.name },
            args.dictionary,
          );
          return await openRefactoring(
            { kind: 'renameInstVar', target, name: args.name, newName: args.newName.trim() },
            session,
          );
        })(),
    );

    server.tool(
      'push_methods_in_jasper',
      "Push methods up to their class's superclass, or down into its subclasses. Jasper checks " +
        'which can move, says why any cannot, and opens its own preview for the user to check ' +
        'and apply; you never apply it yourself.',
      {
        direction: z.enum(['up', 'down']).describe('Up to the superclass, or down into subclasses'),
        className: z.string().min(1).describe('The class that has them now, e.g. "OrderLine"'),
        classSide: z.boolean().optional().describe('True for class-side methods'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        selectors: z.array(z.string().min(1)).min(1).describe('The methods to push'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = refactoringSession();
          const isMeta = args.classSide === true;
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'methods', isMeta, selectors: args.selectors },
            args.dictionary,
          );
          return await openRefactoring(
            {
              kind: 'pushMethods',
              direction: args.direction,
              target,
              isMeta,
              selectors: args.selectors,
            },
            session,
          );
        })(),
    );

    server.tool(
      'move_class_in_jasper',
      'Move a class into another symbol dictionary, file it under another class category, or ' +
        'both. Jasper shows the move as the class definition before and after, for the user to ' +
        'check and apply; you never move it yourself. The class keeps its identity, methods and ' +
        'instances. Only for a request that is the move alone: when it also adds or changes ' +
        'code, the move is a moveClass change in that propose_changes_in_jasper proposal. ' +
        askForMissing('where to move it'),
      {
        className: z.string().min(1).describe('The class to move, e.g. "OrderLine"'),
        dictionary: DICTIONARY,
        toDictionary: z
          .string()
          .min(1)
          .optional()
          .describe('The symbol dictionary to move it into'),
        toCategory: z.string().optional().describe('The class category to file it under'),
        why: z.string().optional().describe('Why, under 80 characters'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const read = readClassMove((code) => executeString(session, code), args);
          if ('problem' in read) throw new Error(read.problem);
          return await ui.showProposal(read.proposal, session.id);
        })(),
    );

    server.tool(
      'move_instance_variable_in_jasper',
      'Move an instance variable up to a superclass, or down into one or more subclasses, with ' +
        'the methods that use it. Jasper opens its own preview for the user to check and apply; ' +
        'you never apply it yourself. "Up one level" is the immediate superclass. ' +
        askForMissing('the class to move it to'),
      {
        direction: z.enum(['up', 'down']).describe('Up to a superclass, or down into subclasses'),
        className: z.string().min(1).describe('The class that defines it now, e.g. "OrderLine"'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        name: z.string().min(1).describe('The instance variable, e.g. "qty"'),
        to: z
          .array(z.string().min(1))
          .min(1)
          .describe('Up: the one superclass to move it to. Down: the subclasses to move it to'),
      },
      async (args) =>
        await uiTool(async () => {
          if (args.direction === 'up' && args.to.length > 1) {
            throw new Error('An instance variable moves up to one superclass; name just one.');
          }
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'instVar', name: args.name },
            args.dictionary,
          );
          // Through the class's own lineage, as the Explorer's picker offers them.
          const lineage =
            args.direction === 'up'
              ? queries
                  .getClassHierarchy(session, target.className, target.dictIndex)
                  .filter((e) => e.kind === 'superclass')
                  .reverse()
              : queries.getClassDescendantNames(session, target.className, target.dictIndex);
          const destinations = moveDestinationsFor(
            args.direction,
            target.className,
            args.to,
            lineage.flatMap(({ className, dictIndex, dictName }) =>
              dictIndex !== undefined && dictIndex > 0 ? [{ className, dictIndex, dictName }] : [],
            ),
          );
          if ('error' in destinations) throw new Error(destinations.error);
          return await openRefactoring(
            {
              kind: 'moveInstVar',
              direction: args.direction,
              target,
              name: args.name,
              destinations,
            },
            session,
          );
        })(),
    );

    server.tool(
      'move_methods_in_jasper',
      'Move methods to another class, or to the other side (instance or class) of their own ' +
        'class: give the same class as targetClass for that. Jasper opens its own preview for ' +
        'the user to check and apply; you never apply it yourself. ' +
        askForMissing('the class to move them to'),
      {
        className: z.string().min(1).describe('The class that has them now, e.g. "OrderLine"'),
        classSide: z.boolean().optional().describe('True for class-side methods'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        selectors: z.array(z.string().min(1)).min(1).describe('The methods to move'),
        targetClass: z.string().min(1).describe('The class to move them to'),
        targetDictionary: z
          .string()
          .min(1)
          .optional()
          .describe(
            "The target class's symbol dictionary, when its name is defined in more than one",
          ),
      },
      async (args) =>
        await uiTool(async () => {
          const session = refactoringSession();
          const isMeta = args.classSide === true;
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'methods', isMeta, selectors: args.selectors },
            args.dictionary,
          );
          const destination = refactoringClass(
            session,
            args.targetClass,
            { kind: 'class' },
            args.targetDictionary ??
              (args.targetClass === args.className ? args.dictionary : undefined),
          );
          return await openRefactoring(
            { kind: 'moveMethods', target, isMeta, selectors: args.selectors, destination },
            session,
          );
        })(),
    );

    server.tool(
      'rename_class_in_jasper',
      'Rename a class and every reference to it, in a scope; its subclasses and methods move ' +
        'to the new name. Jasper opens its own rename, filled in with your new name and scope, ' +
        'for the user to check, preview and apply; you never apply it yourself. Choose the ' +
        'narrowest scope that holds every reference that should change. ' +
        askForMissing('the new name'),
      {
        className: z.string().min(1).describe('The class now, e.g. "OrderLine"'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        newName: z.string().min(1).describe('Its new name, e.g. "LineItem"'),
        scope: z
          .enum(['class', 'hierarchy', 'dictionary', 'wholeSystem'])
          .describe('Where references are changed'),
        why: z
          .string()
          .optional()
          .describe('Why that scope, in a short sentence the user sees beside it'),
      },
      async (args) =>
        await uiTool(async () => {
          const problem = newClassNameProblem(args.className, args.newName);
          if (problem) throw new Error(problem);
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'class' },
            args.dictionary,
          );
          return await openRefactoring(
            {
              kind: 'renameClass',
              target,
              newName: args.newName.trim(),
              scope: args.scope,
              why: args.why,
            },
            session,
          );
        })(),
    );

    server.tool(
      'change_method_signature_in_jasper',
      "Change a method's signature: rename its keywords, reorder, add or remove arguments, " +
        'across its implementors and senders in a scope. Give the whole new signature, one part ' +
        'per keyword in the new order: each keeps an argument the method has now, by name, or ' +
        'adds a new one with the Smalltalk every existing sender passes for it. Leave an ' +
        'argument out to remove it; it must be unused. Jasper opens its own signature editor, ' +
        'filled in, for the user to check, preview and apply; you never apply it yourself. ' +
        askForMissing('the new signature, or what senders pass for a new argument'),
      {
        className: z.string().min(1).describe('The class that defines it, e.g. "OrderLine"'),
        classSide: z.boolean().optional().describe('True for a class-side method'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
        selector: z.string().min(1).describe('The selector now, e.g. "at:put:"'),
        newSignature: z
          .array(
            z.object({
              keyword: z
                .string()
                .min(1)
                .describe('A keyword, e.g. "at:", or the whole selector when it takes none'),
              argument: z
                .string()
                .min(1)
                .optional()
                .describe('An argument the method has now, kept under this keyword'),
              newArgument: z
                .string()
                .min(1)
                .optional()
                .describe('A new argument, e.g. "aCurrency"'),
              default: z
                .string()
                .min(1)
                .optional()
                .describe("For a new argument: the Smalltalk every sender passes, e.g. '#USD'"),
            }),
          )
          .min(1)
          .describe('The new signature, in order'),
        scope: z
          .enum(['class', 'hierarchy', 'dictionary', 'wholeSystem'])
          .describe('Where implementors and senders are changed'),
        why: z
          .string()
          .optional()
          .describe('Why that scope, in a short sentence the user sees beside it'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = refactoringSession();
          const isMeta = args.classSide === true;
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'methods', isMeta, selectors: [args.selector] },
            args.dictionary,
          );
          const analysis = parseSignatureAnalysis(
            await analyzeChangeSignature(
              async (_label, code) => executeString(session, code),
              target.className,
              args.selector,
              isMeta,
              target.dictIndex,
            ),
          );
          if (analysis.decline) throw new Error(analysis.decline);
          const made = signatureRowsFor(args.selector, analysis.argNames, args.newSignature);
          if ('error' in made) throw new Error(made.error);
          return await openRefactoring(
            {
              kind: 'changeSignature',
              target,
              isMeta,
              selector: args.selector,
              newSelector: made.newSelector,
              rows: made.rows,
              scope: args.scope,
              why: args.why,
            },
            session,
          );
        })(),
    );

    /** Answers a stone query the way the Explorer's async executors do, on this session. */
    const askStone = (session: ActiveSession) => async (_label: string, code: string) =>
      executeString(session, code);
    /** Refuses a name for a class the refactoring creates: badly formed, or already in use. */
    const checkNewClassName = (session: ActiveSession, name: string): void => {
      const problem = newComponentClassNameProblem(name);
      if (problem) throw new Error(problem);
      if (queries.globalNameInUse(session, name.trim())) {
        throw new Error(`The name ${name.trim()} is already in use. Choose another.`);
      }
    };

    server.tool(
      'rename_class_variable_in_jasper',
      'Rename a class variable in the class that defines it, its subclasses, and every method ' +
        "that uses it, on both sides. Jasper opens its own rename's preview, under your new " +
        'name, for the user to check and apply; you never apply it yourself. ' +
        askForMissing('the new name'),
      {
        className: z.string().min(1).describe('The class that defines it, e.g. "Order"'),
        dictionary: DICTIONARY,
        name: z.string().min(1).describe('The class variable now, e.g. "Rate"'),
        newName: z.string().min(1).describe('Its new name, e.g. "TaxRate"'),
      },
      async (args) =>
        await uiTool(async () => {
          const problem = newClassVarNameProblem(args.name, args.newName);
          if (problem) throw new Error(problem);
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'classVar', name: args.name },
            args.dictionary,
          );
          return await openRefactoring(
            { kind: 'renameClassVar', target, name: args.name, newName: args.newName.trim() },
            session,
          );
        })(),
    );

    server.tool(
      'add_instance_variable_in_jasper',
      'Add an instance variable to a class, optionally with a getter and setter. Jasper opens ' +
        'its own preview of the new class version for the user to check and apply; you never ' +
        'apply it yourself. Only for a request that is the new variable alone: when it also adds ' +
        "or changes code that uses it, add it in the class's definition in that " +
        'propose_changes_in_jasper proposal. ' +
        askForMissing('its name'),
      {
        className: z.string().min(1).describe('The class to add it to, e.g. "OrderLine"'),
        dictionary: DICTIONARY,
        name: z.string().min(1).describe('The new instance variable, e.g. "discount"'),
        accessors: z
          .boolean()
          .optional()
          .describe('True to add a getter and setter with it, when the user asks for them'),
      },
      async (args) =>
        await uiTool(async () => {
          const problem = newInstVarProblem(args.name);
          if (problem) throw new Error(problem);
          const session = refactoringSession();
          const name = args.name.trim();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'newInstVar', name },
            args.dictionary,
          );
          return await openRefactoring(
            { kind: 'addInstVar', target, name, accessors: args.accessors === true },
            session,
          );
        })(),
    );

    server.tool(
      'remove_instance_variable_in_jasper',
      'Remove an instance variable from the class that defines it. When methods use it, Jasper ' +
        'first asks the user, naming them, then opens its own preview, which lists the methods ' +
        'that will no longer compile and are dropped; the user checks and applies it; you never ' +
        'apply it yourself.',
      {
        className: z.string().min(1).describe('The class that defines it, e.g. "OrderLine"'),
        dictionary: DICTIONARY,
        name: z.string().min(1).describe('The instance variable, e.g. "note"'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'instVar', name: args.name },
            args.dictionary,
          );
          return await openRefactoring({ kind: 'removeInstVar', target, name: args.name }, session);
        })(),
    );

    server.tool(
      'extract_superclass_in_jasper',
      'Insert a new superclass above a class, and optionally above some of its siblings (classes ' +
        'with the same superclass), pulling shared methods and instance variables up into it. ' +
        "Name no members to pull up what Jasper's own extraction offers by default: the methods " +
        'and instance variables they share unchanged. Jasper opens its own preview for the user ' +
        'to check and apply; you never apply it yourself. ' +
        askForMissing("the new superclass's name"),
      {
        className: z.string().min(1).describe('The class to extract it from, e.g. "OrderLine"'),
        dictionary: DICTIONARY,
        newName: z.string().min(1).describe('The new superclass, e.g. "Line"'),
        siblings: z
          .array(z.string().min(1))
          .optional()
          .describe('Siblings that move under the new superclass too'),
        methods: z
          .array(z.string().min(1))
          .optional()
          .describe('Instance-side selectors to pull up'),
        instanceVariables: z
          .array(z.string().min(1))
          .optional()
          .describe('Instance variables to pull up'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'class' },
            args.dictionary,
          );
          const newName = args.newName.trim();
          checkNewClassName(session, newName);
          const siblings = [...new Set(args.siblings ?? [])];
          const known = queries.getSiblingClassNames(session, target.className, target.dictIndex);
          const stranger = siblings.find((s) => !known.includes(s));
          if (stranger) {
            throw new Error(
              `${stranger} is not a sibling of ${target.className}; ` +
                (known.length ? `its siblings are ${known.join(', ')}.` : 'it has none.'),
            );
          }
          const candidates = parseExtractCandidates(
            await candidatesForExtractSuperclass(
              askStone(session),
              target.className,
              siblings,
              target.dictIndex,
            ),
          );
          if (candidates.decline) throw new Error(candidates.decline);
          const hoist = hoistFor(candidates, args.methods, args.instanceVariables);
          if ('error' in hoist) throw new Error(hoist.error);
          const analysis = parseExtractAnalysis(
            await analyzeExtractSuperclass(
              askStone(session),
              target.className,
              newName,
              siblings,
              hoist,
              target.dictIndex,
            ),
          );
          if (analysis.decline) throw new Error(analysis.decline);
          return await openRefactoring(
            { kind: 'extractSuperclass', target, newName, siblings, hoist },
            session,
          );
        })(),
    );

    server.tool(
      'split_class_in_jasper',
      'Split a class: move some of its own instance variables, and the methods that use them, ' +
        'into a new class it holds an instance of and delegates to. Jasper opens its own ' +
        'preview for the user to check and apply; you never apply it yourself. ' +
        askForMissing("the new class's name, or which instance variables move to it"),
      {
        className: z.string().min(1).describe('The class to split, e.g. "Person"'),
        dictionary: DICTIONARY,
        instanceVariables: z
          .array(z.string().min(1))
          .min(1)
          .describe('Its own instance variables that move to the new class'),
        newName: z.string().min(1).describe('The new class, e.g. "Address"'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = refactoringSession();
          const target = refactoringClass(
            session,
            args.className,
            { kind: 'class' },
            args.dictionary,
          );
          const newName = args.newName.trim();
          checkNewClassName(session, newName);
          const own = parseSplitCandidates(
            await candidatesForSplitClass(askStone(session), target.className, target.dictIndex),
          ).instVars.map((v) => v.name);
          const instVars = splitInstVarsFor(target.className, own, args.instanceVariables);
          if ('error' in instVars) throw new Error(instVars.error);
          const analysis = parseSplitAnalysis(
            await analyzeSplitClass(
              askStone(session),
              target.className,
              newName,
              instVars,
              target.dictIndex,
            ),
          );
          if (analysis.decline) throw new Error(analysis.decline);
          return await openRefactoring({ kind: 'splitClass', target, newName, instVars }, session);
        })(),
    );

    server.tool(
      'undo_last_change_in_jasper',
      "Undo the last edit or refactoring made in the user's session, with Jasper's own Undo: " +
        'a refactoring opens a preview of what it reverses, for the user to check and apply; ' +
        'anything else asks the user first. Use it when the user asks to undo or take back ' +
        'what was just done. It always undoes the newest change, so the answer says which one.',
      {},
      async () =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          return await ui.undoLast(session.id);
        })(),
    );

    server.tool(
      'show_method_history_in_jasper',
      "Open Jasper's Method History panel on one method: every version recorded in this stone, " +
        'newest first, with when and by whom it was compiled, a diff of each against the current ' +
        'one, and a button to restore it. Use it when the user asks how a method changed, who ' +
        'changed it, what it used to be, or to undo an edit to it. The answer lists the versions, ' +
        'so you can say what changed when; the user can also see them, with their source, in the ' +
        'chat. History is recorded as methods are edited in Jasper, so a method may have none.',
      {
        className: z.string().min(1).describe('The class, e.g. "OrderLine"'),
        selector: z.string().min(1).describe('The selector, e.g. "total" or "at:put:"'),
        classSide: z
          .boolean()
          .optional()
          .describe('True for a class-side method (OrderLine class>>new)'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name may be defined in more than one'),
      },
      async (args) =>
        await uiTool(() =>
          ui.showMethodHistory(
            args.className,
            args.selector,
            args.classSide === true,
            args.dictionary,
          ),
        )(),
    );

    server.tool(
      'show_configuration_in_jasper',
      "Open Jasper's Session Configuration panel: the stone's and this gem's configuration " +
        'parameters, each with its value, what it is for, and, where allowed, a way to change it. ' +
        'Use it when the user asks about stone or gem settings (cache sizes, timeouts, ' +
        'checkpoint intervals, what a parameter does or is set to). Give a filter to show only ' +
        'the parameters whose names contain it, e.g. "Cache" or "Timeout". The answer lists ' +
        'those parameters and their values, which the user can also see as a table or in the chat.',
      {
        filter: z
          .string()
          .optional()
          .describe('Part of the parameter names to show, e.g. "Cache"; none shows them all'),
      },
      async (args) => await uiTool(() => ui.showConfiguration(args.filter))(),
    );

    server.tool(
      'run_tests_in_jasper',
      "Run SUnit tests in Jasper's Test Explorer, the Testing view, where each shows as passed, " +
        'failed or errored, with its failure message and a way to run or debug it again. Use it ' +
        'whenever the user asks to run tests, or whether tests pass, rather than run_test_class, ' +
        'run_test_method or list_failing_tests. Name a class to run all its tests, or give ' +
        'selectors to run only those. The answer counts the outcomes and gives the message of ' +
        'each test that failed or errored; explain the failures from those, reading the test ' +
        'methods you need, in a few sentences, without listing the tests that passed.',
      {
        title: z.string().min(1).describe('What was run, e.g. "Order tests"'),
        tests: z
          .array(
            z.object({
              className: z.string().min(1).describe('A TestCase subclass, e.g. "OrderTest"'),
              selectors: z
                .array(z.string().min(1))
                .optional()
                .describe('Only these test selectors, e.g. ["testTotal"]; none runs them all'),
              dictionary: z
                .string()
                .min(1)
                .optional()
                .describe('Its symbol dictionary, when the class name is in more than one'),
            }),
          )
          .min(1)
          .max(100),
      },
      async (args) =>
        await uiTool(() =>
          ui.runTests(
            args.title,
            args.tests.map((t) => ({
              className: t.className,
              selectors: t.selectors,
              dictName: t.dictionary,
            })),
          ),
        )(),
    );

    server.tool(
      'debug_test_in_jasper',
      "Debug one SUnit test in Jasper's Debugger: it runs without SUnit catching its failure, so " +
        'the Debugger opens stopped where the test fails or errors, for the user to step through ' +
        'and inspect. Use it when the user asks to debug a test, or why one fails, instead of ' +
        'reproducing its steps with execute_code. Once it has stopped, read the stack with ' +
        'read_debugger_stack and mark the frames that explain the failure with ' +
        'mark_frames_in_jasper.',
      {
        className: z.string().min(1).describe('A TestCase subclass, e.g. "OrderTest"'),
        selector: z.string().min(1).describe('The test selector, e.g. "testTotal"'),
        dictionary: z
          .string()
          .min(1)
          .optional()
          .describe('Its symbol dictionary, when the class name is in more than one'),
      },
      async (args) =>
        await uiTool(() =>
          ui.debugTest({
            className: args.className,
            selector: args.selector,
            dictName: args.dictionary,
          }),
        )(),
    );

    server.tool(
      'show_example_in_workspace',
      'Open a new Workspace in Jasper holding a short example of using a class, so the user can ' +
        'try it with Display It and Inspect It. Use it when the user asks for an example of a ' +
        'class that exists; for classes you propose, pass the example with the proposal ' +
        `instead. ${EXAMPLE_CODE} Jasper compiles each expression without running it and refuses ` +
        'the example if one does not compile or sends a message no class implements.',
      {
        className: z.string().min(1).describe('The class the example uses, e.g. "OrderLine"'),
        code: z.string().min(1).describe('The expressions, separated by blank lines'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const problems = checkExample((code) => executeString(session, code), args.code);
          if (problems.length > 0) {
            throw new Error(
              `The example was not shown. Fix it and try again:\n${problems.join('\n')}`,
            );
          }
          return await ui.showExample(args.className, args.code);
        })(),
    );

    server.tool(
      'show_methods_in_search',
      "Show a set of methods in a new tab of Jasper's Assistant Results panel, as a titled list the user can open. " +
        'Use this whenever the answer is more than a few methods and no source pattern describes ' +
        'them (use show_regex_source_search when one does): ' +
        GUI_RESULT_GUIDANCE +
        ' `code` is Smalltalk run on the stone as the body of a block: it may declare temporaries, ' +
        'must not use ^, and its last expression must be a collection of methods (GsNMethod), e.g. ' +
        'from compiledMethodAt:. Only the first gemstone.omniSearch.maxServerScan (200 by default) are ' +
        'shown, so prefer code that answers a focused set. When the methods were chosen for sending ' +
        'or naming something, pass those selectors or names as `highlight` so each is marked in ' +
        'the source.',
      {
        title: z
          .string()
          .min(1)
          .describe('What the list is, e.g. "Class methods in instance creation"'),
        code: z
          .string()
          .min(1)
          .describe('Smalltalk whose last expression is a collection of methods'),
        highlight: z
          .array(z.string().min(1))
          .optional()
          .describe('Selectors or global names to mark in each method, e.g. ["size", "add:"]'),
      },
      async (args) =>
        await uiTool(async () => {
          const session = getSession();
          if (!session) throw new Error('No active GemStone session. Ask the user to log in.');
          const limit = ui.maxMethods();
          const { methods, more } = methodsFromCode(
            (code) => executeString(session, code),
            args.code,
            limit,
          );
          if (methods.length === 0) {
            return 'The code answered no methods that a dictionary holds, so nothing was shown.';
          }
          // A list from one class notes where reading it starts. Several classes would need a
          // walk of each, and a list that wide is not about reading one class anyway.
          const homes = new Set(methods.map((m) => `${m.dictName}\t${m.className}`));
          const found =
            homes.size === 1
              ? startingPoints(
                  (code) => executeString(session, code),
                  methods[0].className,
                  methods[0].dictName,
                )
              : undefined;
          const shown = await ui.showMethodList(
            args.title,
            methods,
            args.highlight,
            found ? startingPointNotes(found) : undefined,
          );
          return more
            ? `${shown} These are only the first ${limit}; more match. Narrow the code, or the ` +
                'user can raise gemstone.omniSearch.maxServerScan, to see the rest.'
            : shown;
        })(),
    );

    server.tool(
      'show_regex_source_search',
      "Search method source by regular expression in Jasper's GemStone Search pane, where the user " +
        'sees the matching methods as a list they can open, with each match highlighted. Use this ' +
        'whenever the answer is a set of methods whose source a pattern describes: ' +
        GUI_RESULT_GUIDANCE +
        ' Pattern syntax: \\w \\d \\s ' +
        '\\b, [classes], * + ? |, and \\n or \\r to match across lines; a colon is plain text. Not ' +
        'supported: counted repetition a{3}, (?...) groups, lazy quantifiers, backreferences.',
      { pattern: z.string().min(1).describe('The regular expression to search method source for') },
      async (args) => await uiTool(() => ui.showRegexSearch(args.pattern))(),
    );
  }

  server.tool(
    'status',
    "Report information about the user's active GemStone session: user, stone, transaction state, " +
      'whether there are uncommitted changes, and whether the session view was just refreshed. ' +
      'Auto-refreshes the view (via abort) when no uncommitted changes are pending, so subsequent ' +
      'reads reflect the latest committed state — not a stale transaction view from before another ' +
      'process committed.',
    {},
    async () =>
      await wrap<Record<string, unknown>>((session) => {
        // Every value put into the stream must be a CharacterCollection; otherwise
        // nextPutAll: sends do: to it and GemStone complains (e.g. SmallInteger
        // DNU do:). Coerce with asString / printString to keep it robust across
        // GemStone versions where these System methods return different types.
        //
        // Auto-refresh: abort first, when the abort would discard nothing, so the
        // rest of the report (and any follow-up read tool calls) sees committed
        // state landed by other processes. See VIEW_REFRESH_CODE.
        const code = SESSION_STATUS_CODE;
        return executeString(session, code);
      })({}),
  );
}

// ── Helpers (local) ────────────────────────────────────────────────────────

function formatMethodResults(results: queries.MethodSearchResult[], fallback: string): string {
  if (results.length === 0) return fallback;
  return [...results]
    .sort(compareMethods)
    .map(
      (r) =>
        `${r.dictName}\t${r.className}\t${r.isMeta ? 'class' : 'instance'}\t${r.selector}\t${r.category}`,
    )
    .join('\n');
}

function formatTestResult(r: TestRunResult): string {
  const prefix = r.status === 'passed' ? 'PASSED' : r.status === 'failed' ? 'FAILED' : 'ERROR';
  const msg = r.message ? `: ${r.message}` : '';
  return `${prefix}${msg} (${r.durationMs}ms)`;
}

// Render TestFailureDetails as line-oriented text. Agents read this directly,
// so the format is "<key>: <value>\n" — easy to scan, easy to grep, no
// structure beyond the keys the Smalltalk side already provides. stackReport
// is emitted last (and bare, since it's already multi-line) under a header
// so the agent sees the structured fields first and can scroll to the trace.
function formatTestFailureDetails(d: TestFailureDetails): string {
  if (d.status === 'passed') return 'PASSED';
  const lines: string[] = [];
  lines.push(`status: ${d.status}`);
  if (d.exceptionClass) lines.push(`exceptionClass: ${d.exceptionClass}`);
  if (d.errorNumber !== undefined) lines.push(`errorNumber: ${d.errorNumber}`);
  if (d.messageText !== undefined) lines.push(`messageText: ${d.messageText}`);
  if (d.description !== undefined) lines.push(`description: ${d.description}`);
  if (d.mnuReceiver !== undefined) lines.push(`mnuReceiver: ${d.mnuReceiver}`);
  if (d.mnuSelector !== undefined) lines.push(`mnuSelector: ${d.mnuSelector}`);
  if (d.stackReport) {
    lines.push('stackReport:');
    lines.push(d.stackReport);
  }
  return lines.join('\n');
}

function formatTestResults(results: TestRunResult[]): string {
  return results
    .map((r) => {
      const prefix = r.status === 'passed' ? 'PASSED' : r.status === 'failed' ? 'FAILED' : 'ERROR';
      const msg = r.message ? `\n  ${r.message}` : '';
      return `${prefix}: ${r.className} >> ${r.selector}${msg}`;
    })
    .join('\n');
}

export const REFACTORING_NOT_INSTALLED =
  "Jasper's refactoring engine is not installed in this stone, so it can't refactor here. The " +
  'user can install it with the command "Install Server Support (Enhanced Inspector, ' +
  'Refactoring, Regex)", which needs a SystemUser login, and then ask again.';

/** The measures `colourBy` colours a graph by, read now from `session`, which a colouring the
 *  user picks later reads from too; when they cannot be read the graph is shown uncoloured and
 *  `unread` says why. */
async function readColouring(
  session: ActiveSession,
  execute: NbQueryExecutor,
  colourBy: ColourBy | undefined,
  data: Parameters<typeof measurableMethods>[0],
): Promise<{ colouring: Colouring; unread?: string }> {
  const sessionId = session.id;
  if (!colourBy) return { colouring: { sessionId } };
  try {
    const measures = await readMethodMeasures(execute, measurableMethods(data));
    return { colouring: { colourBy, measures, sessionId } };
  } catch (e: unknown) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      colouring: { colourBy, sessionId },
      unread: `The colouring could not be read: ${why}`,
    };
  }
}

function executeString(session: ActiveSession, code: string): string {
  return queries.executeFetchString(session, code);
}

/** Whether `code` times itself: a stopwatch where a profile would say more. Reading the clock
 *  once is a timestamp, so `Time now` and `DateAndTime now` count only when read twice. */
export function timesItself(code: string): boolean {
  const stopwatch =
    /(milli|micro|nano)?seconds?(ToRun|ElapsedTime)|(milli|micro)secondClock|timeToRun/i;
  // `Bench` starts a word in camel case too, as in `runBenchmark`; `workbench` is not a stopwatch.
  if (stopwatch.test(code) || /\bbench|Bench/.test(code)) return true;
  return (code.match(/\b(DateAndTime|Time)\s+now\b/g) ?? []).length >= 2;
}
