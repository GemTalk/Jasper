import type { TestItem } from 'vscode';
import * as vscode from 'vscode';
import {
  buildClassDefinitionUri,
  buildMethodUri,
  parseMethodUri,
} from './gemstoneFileSystemProvider';
import { isBusyRefusal, quietly } from './browserQueries';
import { debugTestMethodCode } from './queries/debugTestMethod';
import { logInfo } from './gciLog';
import { NbCancelledError, NbSessionBusyError, whenSessionFree } from './nbRunner';
import { RetryWhenFree } from './retryWhenFree';
import { ActiveSession, SessionManager } from './sessionManager';
import * as sunit from './sunitQueries';

/**
 * Test item ID scheme (dictionary-qualified — the same class name can exist
 * in two dictionaries as two genuinely different test suites, so the
 * dictionary is part of every id and is always known before a test runs):
 *   Class:  sunit/<sessionId>/<dictName>/<className>
 *   Method: sunit/<sessionId>/<dictName>/<className>/<selector>
 *
 * These three functions are the single source of truth for that layout — build
 * ids only via make*Id and read them only via parseTestId, so the segment
 * offsets live in one place. (Segments are raw, not encoded: GemStone
 * dictionary names, class names, and test selectors cannot contain '/'.)
 */
function makeClassId(sessionId: number, dictName: string, className: string): string {
  return `sunit/${sessionId}/${dictName}/${className}`;
}

function makeMethodId(
  sessionId: number,
  dictName: string,
  className: string,
  selector: string,
): string {
  return `${makeClassId(sessionId, dictName, className)}/${selector}`;
}

interface ParsedTestId {
  dictName: string;
  className: string;
  /** undefined for a class id; present for a method id. */
  selector?: string;
}

function parseTestId(id: string): ParsedTestId {
  const [, , dictName, className, selector] = id.split('/');
  return { dictName, className, selector };
}

/**
 * Publish whether a test run is in flight, for the `when` clause of the ■ on the
 * Testing view's rows. A context key is global rather than per-row — VS Code has
 * no per-test-item key — so the button appears on every test row during a run,
 * not only the one executing. That is the honest reading anyway: one session runs
 * one thing at a time, and stopping is stopping THE run.
 */
async function setTestRunningContext(running: boolean): Promise<void> {
  await vscode.commands.executeCommand('setContext', 'gemstone.testRunning', running);
}

/**
 * How a test was launched. Everything above the innermost "execute one test"
 * step is shared between the two — discovery, id parsing, reporting, and the
 * result store all behave identically, so a debugged test lights up the same
 * places a run one does.
 */
export type SunitRunKind = 'run' | 'debug';

/**
 * What the controller needs in order to run one test under the GemStone
 * debugger. Narrower than the whole code executor on purpose: the two share the
 * one debug-enabled execution path (suspend on error, hand the process to a
 * debugger) without the controller depending on the rest of it.
 */
export interface SunitDebugExecutor {
  executeWithDebugger(
    session: ActiveSession,
    code: string,
    label: string,
    options?: { askFirst?: boolean },
  ): Promise<SunitDebugOutcome>;
}

/** What became of one test run under the debugger. */
export interface SunitDebugOutcome {
  /** True when the test raised and the suspended process went to a debugger. */
  raised: boolean;
  /** True when the user cancelled the run. Distinct from
   *  `raised`: a cancel is the user's decision, not a test outcome, so the caller
   *  leaves no verdict rather than blaming the test. */
  cancelled?: boolean;
  /** The GemStone error message, when it raised. */
  message?: string;
}

/** State of the most recent run of one test class or test method. */
export type SunitOutcome = 'running' | 'passed' | 'failed' | 'error';

/** Tests the Assistant asks to run: a class's every test, or only `selectors`. Without
 *  `dictName`, the class must be a test class in only one dictionary. */
export interface AssistantTestTarget {
  className: string;
  dictName?: string;
  selectors?: readonly string[];
}

/** One test's outcome in an Assistant run. `notRun`: the run was stopped or refused first. */
export interface AssistantTestResult {
  dictName: string;
  className: string;
  selector: string;
  category: string;
  outcome: 'passed' | 'failed' | 'error' | 'notRun';
  message?: string;
  durationMs?: number;
}

/** How an Assistant debug run of one test ended. `raised`: it stopped in the Debugger, which
 *  now owns it, with `message`; `notFound`: `message` says why nothing ran. */
export type AssistantDebugOutcome =
  | { outcome: 'raised'; message?: string }
  | { outcome: 'passed' | 'notRun' }
  | { outcome: 'notFound'; message?: string };

export interface AssistantTestRun {
  tests: AssistantTestResult[];
  /** One sentence per name that was not a test, in the order asked. */
  notFound: string[];
}

/** What one test's debug run settled as, for a class-debug loop to act on:
 *  it passed, it raised (a debugger took the process), or the user cancelled. */
type DebugStepResult = 'passed' | 'raised' | 'cancelled';

/**
 * The last-known outcome of a class or method, kept so the tree rows, code
 * lenses, and anything else outside the Test Explorer can show it. Written in
 * exactly one place (`setResult`, reached only from `reportOutcome`), so every
 * entry point — Explorer button, gutter, code lens, Test Explorer — produces
 * the same indicator.
 */
export interface SunitResult {
  outcome: SunitOutcome;
  /** One-line failure/error text. Empty for a pass. */
  message?: string;
  /** Elapsed time as measured on the stone. Absent when it wasn't measured. */
  durationMs?: number;
  /** Class rows only: how many of the class's tests passed, out of how many. */
  passedCount?: number;
  totalCount?: number;
  /**
   * Running results only: whether this run can be broken. True for an ordinary
   * run, which goes through the interruptible path; false under the debugger,
   * where the gem is deliberately suspended and belongs to the debugger — its
   * own Terminate is what ends it, and a stop button of ours would be a button
   * that does nothing.
   */
  stoppable?: boolean;
  /**
   * True once code has been compiled since this result was produced, so the
   * outcome may no longer describe the code in the stone. Stale results are
   * shown dimmed rather than dropped — "this was green before your edit" is
   * more useful than a blank row, as long as it doesn't masquerade as current.
   */
  stale?: boolean;
}

/** Key into the result store. Session-scoped implicitly: the store is cleared
 * whenever the selected session changes, so ids need no session segment. */
function resultKey(dictName: string, className: string, selector?: string): string {
  return selector === undefined
    ? `${dictName}/${className}`
    : `${dictName}/${className}/${selector}`;
}

/** Test items are one-method (or one class-definition) documents, so the run
 * icon always belongs on the first line. */
function topOfDocument(): vscode.Range {
  return new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0));
}

/** VS Code shows a message wrapped, and offers to peek it beside the code, only
 * when the message has a location; without one it is a single clipped line.
 * `line` is the failing line of the method (1 = the selector line), when known. */
function messageAt(item: vscode.TestItem, text: string, line?: number): vscode.TestMessage {
  const message = new vscode.TestMessage(text);
  if (item.uri && item.range) {
    const at = line ? new vscode.Position(line - 1, 0) : item.range.start;
    message.location = new vscode.Location(item.uri, at);
  }
  return message;
}

/**
 * What to call one run in the Test Results panel. VS Code names an unnamed run
 * `Test run at <timestamp>`, which says nothing about WHICH tests ran — with
 * several classes in the tree every entry in the history reads alike.
 *
 * Names come from the items' own labels, not from the raw class name, so a
 * class whose name exists in two dictionaries keeps the `{Dictionary}`
 * qualifier discovery gave it.
 */
function runLabel(queue: vscode.TestItem[]): string | undefined {
  if (queue.length === 0) return undefined;

  // A method item's class label lives on its parent; fall back to the id's
  // class name for an item that has no parent (nothing in the tree does, but
  // `parent` is optional in the API).
  const classLabelOf = (item: vscode.TestItem): string =>
    parseTestId(item.id).selector === undefined
      ? item.label
      : (item.parent?.label ?? parseTestId(item.id).className);

  if (queue.length === 1) {
    const [item] = queue;
    return parseTestId(item.id).selector === undefined
      ? classLabelOf(item)
      : `${classLabelOf(item)}>>${item.label}`;
  }

  const methodCount = queue.filter((i) => parseTestId(i.id).selector !== undefined).length;
  if (methodCount === 0) return `${queue.length} test classes`;

  const classLabels = new Set(queue.map(classLabelOf));
  if (methodCount < queue.length) return `${queue.length} test selections`;
  return classLabels.size === 1
    ? `${[...classLabels][0]} (${queue.length} tests)`
    : `${queue.length} tests in ${classLabels.size} classes`;
}

/**
 * Integrates GemStone SUnit tests with VS Code's Test Explorer.
 */
export class SunitTestController implements vscode.Disposable {
  private controller: vscode.TestController;
  private disposables: vscode.Disposable[] = [];

  /** category cache populated during method discovery, keyed by dictName/className/selector */
  private methodCategory = new Map<string, string>();

  /** SymbolList index per class item id, captured at discovery — needed to
   * build `?dict=N` URIs that match the documents the editor actually opens. */
  private classDictIndex = new Map<string, number | undefined>();

  /** What a run refused to list, listed again once it ends: the classes, and ids of class items. */
  private classListRefused = false;
  private refusedClasses = new Set<string>();
  private retryWhenFree: RetryWhenFree;

  /** Ids of tests the Assistant is debugging: their Debugger opens without the modal prompt. */
  private readonly debugWithoutAsking = new Set<string>();

  /** Last-known outcome per class/method. See SunitResult. */
  private results = new Map<string, SunitResult>();
  private resultsDirty = false;

  private _onDidChangeResults = new vscode.EventEmitter<void>();
  /**
   * Fires when one or more stored results changed, or the test classes were
   * listed after a run refused them. Batched: a class run of
   * fourteen tests fires twice (all-running, then all-done), not twenty-eight
   * times, so a listening tree view refreshes twice too.
   */
  readonly onDidChangeResults = this._onDidChangeResults.event;

  constructor(
    private sessionManager: SessionManager,
    /**
     * Absent only where nothing can be debugged anyway (tests of the run path).
     * The extension always supplies one, so the Debug profile is always there
     * for a user.
     */
    private debugExecutor?: SunitDebugExecutor,
  ) {
    this.controller = vscode.tests.createTestController('gemstone-sunit', 'GemStone SUnit Tests');
    this.retryWhenFree = new RetryWhenFree(sessionManager, {
      retry: (id) => void this.listRefusedAgain(id),
    });

    this.controller.resolveHandler = async (item) => {
      if (!item) {
        await this.discoverTests();
      } else {
        await this.resolveTestMethods(item);
      }
    };

    this.controller.createRunProfile(
      'Run Tests',
      vscode.TestRunProfileKind.Run,
      (request, token) => this.runTests(request, token),
      true,
    );

    if (this.debugExecutor) {
      this.controller.createRunProfile(
        'Debug Tests',
        vscode.TestRunProfileKind.Debug,
        (request, token) => this.runTests(request, token, 'debug'),
        true,
      );
    }

    this.controller.refreshHandler = async () => {
      this.resetDiscovery();
      await this.discoverTests();
    };

    this.disposables.push(
      vscode.window.onDidChangeVisibleTextEditors((editors) => this.revealLines(editors)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (!e.document.isDirty) this.resyncItemRange(e.document.uri);
      }),
      sessionManager.onDidChangeSelection(async () => {
        // Results belong to the stone they ran against, so a different session
        // means every stored outcome is meaningless, not merely stale.
        this.clearResults();
        this.resetDiscovery();
        await this.discoverTests();
      }),
    );
  }

  dispose(): void {
    this.retryWhenFree.dispose();
    this.controller.dispose();
    this._onDidChangeResults.dispose();
    for (const d of this.disposables) d.dispose();
  }

  /**
   * Every URI a test item currently points at. Clicking a row in the Testing
   * view opens one, and that open is indistinguishable from any other — no API
   * says where it came from. The Explorer consults this to leave its panes alone
   * for a click it did not cause.
   */
  private readonly itemUris = new Map<string, vscode.TestItem>();
  /** Line per test document URI, waiting to be scrolled to once the document is
   *  on screen. One scroll per run, so switching back to the tab later leaves
   *  the editor where the user put it. */
  private readonly linesToReveal = new Map<string, number>();
  /** Test documents scrolled to a failing line, to be put back at the top once
   *  the message has no line of its own (the test passes, say). */
  private readonly scrolledForFailure = new Set<string>();
  /** Test-method count per class id, as discovery reported it. null when the stone
   *  answered something unparseable. See isTestClass. */
  private readonly classTestCount = new Map<string, number | null>();

  /** True when `uri` is the document some test item points at. */
  isTestItemUri(uri: vscode.Uri): boolean {
    return this.itemUris.has(uri.toString());
  }

  /**
   * Show a class, or one of its test methods, in the Testing view — selected and
   * scrolled to, the mirror of Reveal in GemStone Explorer.
   *
   * Answers false when there is nothing to reveal (not a test class, or a
   * selector SUnit doesn't run), so the caller can say so instead of appearing
   * to do nothing. A list a run refused is asked for again; refused again, it
   * answers true, the busy notice saying why nothing showed. A method's row is
   * listed on demand: the class's methods are discovered lazily, and revealing
   * one is exactly a reason to have it.
   */
  async revealInTestExplorer(
    dictName: string,
    className: string,
    selector?: string,
  ): Promise<boolean> {
    const session = this.sessionManager.getSelectedSession();
    if (!session) return false;
    const classId = makeClassId(session.id, dictName, className);
    let classItem = this.controller.items.get(classId);
    if (!classItem && this.classListRefused) {
      if (!(await this.discoverTests())) return this.classListRefused;
      classItem = this.controller.items.get(classId);
    }
    if (!classItem) return false;

    let target: vscode.TestItem = classItem;
    if (selector !== undefined) {
      if (classItem.children.size === 0 && !(await this.resolveTestMethods(classItem))) {
        return this.refusedClasses.has(classItem.id);
      }
      const child = classItem.children.get(makeMethodId(session.id, dictName, className, selector));
      if (!child) return false;
      target = child;
    }
    // Bring the Testing view up FIRST. Revealing into a view that isn't showing
    // scrolls something nobody can see, which reads as the reveal having done
    // nothing. (Where in the list it lands is VS Code's to decide — there is no
    // API to centre a revealed test item.)
    await vscode.commands.executeCommand('workbench.view.testing.focus');
    await vscode.commands.executeCommand('vscode.revealTestInExplorer', target);
    return true;
  }

  /**
   * True when this class was discovered as a TestCase subclass. Known as soon as
   * discovery has run — unlike its test methods, which are listed lazily — so a
   * view that builds rows synchronously can still ask.
   */
  isTestClass(dictName: string, className: string): boolean {
    const session = this.sessionManager.getSelectedSession();
    if (!session) return false;
    const id = makeClassId(session.id, dictName, className);
    if (!this.controller.items.get(id)) return false;
    // A TestCase subclass with no tests of its own — an abstract base, or one
    // whose tests all live in subclasses — has nothing to run. Offering a ▶ on it
    // promises a run that would do nothing. An unknown count (the stone answered
    // something unparseable) is treated as runnable: better a button that reports
    // "no tests found" than one silently missing.
    const count = this.classTestCount.get(id);
    return count === undefined || count === null || count > 0;
  }

  /**
   * Stops the run currently executing in the stone, the way the progress
   * notification's Cancel does. Set while a run is in flight and cleared when it
   * settles.
   */
  private activeCancel: (() => void) | undefined;
  /** How many runs are in flight, so the row ■ stays while any of them is. */
  private activeRuns = 0;
  /** Each run in flight's way to skip the rest of its queue; see cancelActiveRun. */
  private readonly queueStops = new Set<() => void>();

  /** True when a run is in flight and can be stopped. */
  get isRunning(): boolean {
    return this.activeCancel !== undefined;
  }

  /**
   * Stop the run in progress. Answers false when there was nothing to stop, so a
   * caller can say so rather than pretending it did something.
   */
  cancelActiveRun(): boolean {
    const cancel = this.activeCancel;
    if (!cancel) {
      logInfo('SUnit: stop requested, but no run is in flight to stop.');
      return false;
    }
    logInfo('SUnit: stop requested — sending a soft break.');
    cancel();
    // A stop is of the run, not only of the test in flight. The Testing view's own
    // Stop cancels the run's token as well; a row's ■ only comes here, and without
    // this the rest of the queue would run on, or be refused one by one.
    this.queueStops.forEach((stop) => stop());
    return true;
  }

  /** Clear items and let resolveHandler re-discover on next view. */
  refresh(): void {
    this.resetDiscovery();
  }

  private resetDiscovery(): void {
    this.methodCategory.clear();
    this.classDictIndex.clear();
    this.classTestCount.clear();
    this.itemUris.clear();
    this.classListRefused = false;
    this.refusedClasses.clear();
    this.retryWhenFree.forgetAll();
    this.controller.items.replace([]);
  }

  // discoverTests and resolveTestMethods make their query before their first await,
  // so the query runs quietly.
  private async listRefusedAgain(sessionId: number): Promise<void> {
    // Another session's refusals were dropped when the selection changed.
    if (this.sessionManager.getSelectedSession()?.id !== sessionId) return;
    if (this.classListRefused) {
      this.classListRefused = false;
      if (!(await quietly(() => this.discoverTests()))) return;
      // The Explorer marks test classes from this list, and redraws on this event.
      this._onDidChangeResults.fire();
    }
    const refused = [...this.refusedClasses];
    this.refusedClasses.clear();
    for (const id of refused) {
      const classItem = this.controller.items.get(id);
      if (classItem?.children.size === 0) void quietly(() => this.resolveTestMethods(classItem));
    }
  }

  // ── Result store ───────────────────────────────────────────

  /**
   * The last-known outcome for a class (omit `selector`) or one of its test
   * methods, or undefined if it hasn't run since the last invalidation.
   */
  resultFor(dictName: string, className: string, selector?: string): SunitResult | undefined {
    return this.results.get(resultKey(dictName, className, selector));
  }

  private setResult(
    dictName: string,
    className: string,
    selector: string | undefined,
    result: SunitResult,
  ): void {
    this.results.set(resultKey(dictName, className, selector), result);
    this.resultsDirty = true;
  }

  private flushResultChanges(): void {
    if (!this.resultsDirty) return;
    this.resultsDirty = false;
    this._onDidChangeResults.fire();
  }

  /** Drop every stored result (e.g. the session changed underneath them). */
  clearResults(): void {
    this.linesToReveal.clear();
    this.scrolledForFailure.clear();
    if (this.results.size > 0) {
      this.results.clear();
      this.resultsDirty = true;
    }
    this.flushResultChanges();
  }

  /**
   * A method was recompiled: its own result and its class's roll-up no longer
   * describe what is in the stone, so they go. The class's other methods are
   * marked stale rather than dropped — recompiling one method can change what a
   * sibling test does, but only the edited one is known to be wrong.
   *
   * Staleness stops at the edited class. Earlier this staled every result in
   * every dictionary, so saving one method greyed the whole tree — a test in an
   * unrelated class has no reason to doubt its outcome because this method
   * changed. (A subclass that inherits this method arguably should go stale too;
   * that hierarchy walk isn't done here yet.)
   */
  invalidateForMethod(dictName: string, className: string, selector: string): void {
    this.deleteResult(dictName, className, selector);
    this.deleteResult(dictName, className);
    this.markClassStale(dictName, className);
    this.flushResultChanges();
  }

  /**
   * A class definition was recompiled: every result for that class goes (its
   * methods may not even exist any more). Other classes keep their outcomes —
   * redefining this class says nothing certain about a test elsewhere.
   */
  invalidateForClass(dictName: string, className: string): void {
    const classPrefix = `${resultKey(dictName, className)}/`;
    const classOwn = resultKey(dictName, className);
    for (const key of [...this.results.keys()]) {
      if (key === classOwn || key.startsWith(classPrefix)) {
        this.results.delete(key);
        this.resultsDirty = true;
      }
    }
    this.flushResultChanges();
  }

  private deleteResult(dictName: string, className: string, selector?: string): void {
    if (this.results.delete(resultKey(dictName, className, selector))) this.resultsDirty = true;
  }

  /** Mark one class's settled results stale — its roll-up and its methods, and
   *  nothing in any other class. A running test is left alone: it is about to be
   *  overwritten with a fresh outcome anyway. */
  private markClassStale(dictName: string, className: string): void {
    const classOwn = resultKey(dictName, className);
    const classPrefix = `${classOwn}/`;
    for (const [key, result] of this.results) {
      if (key !== classOwn && !key.startsWith(classPrefix)) continue;
      if (result.stale || result.outcome === 'running') continue;
      this.results.set(key, { ...result, stale: true });
      this.resultsDirty = true;
    }
  }

  // ── Named entry points (Explorer rows, browser menus, code lenses) ──

  /** Run all tests in a named class. */
  async runClassByName(
    dictName: string,
    className: string,
    kind: SunitRunKind = 'run',
  ): Promise<void> {
    const classItem = await this.ensureClassItem(dictName, className);
    if (!classItem) return;
    await this.runTestItems([classItem], kind, className);
  }

  /**
   * Run all tests in the provided class names, all within one dictionary,
   * using a single TestRun.
   */
  async runClassesByName(
    dictName: string,
    classNames: string[],
    kind: SunitRunKind = 'run',
  ): Promise<void> {
    if (!this.requireSession()) return;
    // Not listed: the user has been told why, and "No tests found" would be wrong.
    if (!(await this.discoverTests())) return;
    const classItems: TestItem[] = this.itemsForClasses(dictName, classNames);

    await this.runTestItems(classItems, kind, classNames.join(', '));
  }

  /** Run all test methods in a method category from browser context menus. */
  async runMethodCategoryByName(
    dictName: string,
    className: string,
    category: string,
    kind: SunitRunKind = 'run',
  ): Promise<void> {
    const classItem = await this.ensureClassItem(dictName, className);
    if (!classItem) return;

    const methodItems: TestItem[] = [];
    classItem.children.forEach((child) => {
      if (this.methodCategory.get(`${dictName}/${className}/${child.label}`) === category) {
        methodItems.push(child);
      }
    });

    await this.runTestItems(methodItems, kind, `${className} category '${category}'`);
  }

  /** Run named test methods of one class. */
  async runTestsByName(
    dictName: string,
    className: string,
    selectors: string[],
    kind: SunitRunKind = 'run',
  ): Promise<void> {
    const classItem = await this.ensureClassItem(dictName, className);
    if (!classItem) return;

    const methodItems = selectors
      .map((selector) => this.itemForMethodNamed(classItem, selector))
      .filter((result) => result !== undefined);

    await this.runTestItems(
      methodItems,
      kind,
      selectors.map((selector) => `${className}>>${selector}`).join(', '),
    );
  }

  /**
   * Run the tests the Assistant named, as one run of the Testing view, and answer each test's
   * outcome. A class with no selectors runs all its tests. Names that are not tests come back in
   * `notFound`, for the model to say, rather than as a warning to the user. Throws when there is
   * no session, or the tests could not be listed (busy, say: the user has been told why).
   */
  async runForAssistant(targets: readonly AssistantTestTarget[]): Promise<AssistantTestRun> {
    const { items, notFound } = await this.assistantTestItems(targets);

    const methods: TestItem[] = [];
    for (const item of items) {
      if (parseTestId(item.id).selector === undefined) {
        item.children.forEach((child) => void methods.push(child));
      } else {
        methods.push(item);
      }
    }
    // A run refused before it starts leaves every result as it was, so only a result this run
    // stored counts: one that is the same object as before is an older run's.
    const before = new Map(methods.map((m) => [m, this.resultOf(m)]));
    if (items.length > 0) await this.runTestItems(items);

    const tests = methods.map((method): AssistantTestResult => {
      const { dictName, className, selector = '' } = parseTestId(method.id);
      const result = this.resultOf(method);
      const fresh = result !== before.get(method) ? result : undefined;
      const outcome = fresh && fresh.outcome !== 'running' ? fresh.outcome : 'notRun';
      const ran = outcome !== 'notRun';
      return {
        dictName,
        className,
        selector,
        category: this.methodCategory.get(`${dictName}/${className}/${selector}`) ?? '',
        outcome,
        message: ran ? fresh?.message : undefined,
        durationMs: ran ? fresh?.durationMs : undefined,
      };
    });
    return { tests, notFound };
  }

  /**
   * The test items for `targets`, each run once, with a sentence for each name that is not a
   * test. Throws when the stone's tests could not be listed.
   */
  private async assistantTestItems(
    targets: readonly AssistantTestTarget[],
  ): Promise<{ items: TestItem[]; notFound: string[] }> {
    if (!this.sessionManager.getSelectedSession()) {
      throw new Error('No active GemStone session. Ask the user to log in.');
    }
    const notListed = new Error(
      "Jasper could not list the stone's test classes just now, and has told the user why.",
    );
    if (!(await this.discoverTests())) throw notListed;

    const notFound: string[] = [];
    const items: TestItem[] = [];
    for (const target of targets) {
      const classItems = this.classItemsNamed(target.className, target.dictName);
      if (classItems.length === 0) {
        notFound.push(this.notATestClassErrorMessage(target.className));
        continue;
      }
      if (classItems.length > 1) {
        const dicts = classItems.map((i) => parseTestId(i.id).dictName).join(', ');
        notFound.push(
          `${target.className} is a test class in more than one dictionary (${dicts}): ` +
            'name the dictionary.',
        );
        continue;
      }
      const classItem = classItems[0];
      if (!(await this.resolveTestMethods(classItem))) throw notListed;
      if (!target.selectors?.length) {
        // The whole class runs once: drop its tests named earlier.
        const { dictName, className } = parseTestId(classItem.id);
        const ofClass = (i: TestItem) =>
          i !== classItem && this.classItemMatches(i, dictName, className);
        for (let at = items.length - 1; at >= 0; at--) if (ofClass(items[at])) items.splice(at, 1);
        if (!items.includes(classItem)) items.push(classItem);
        continue;
      }
      for (const selector of target.selectors) {
        const item = this.itemForMethodNamed(classItem, selector);
        if (item) {
          if (!items.includes(item) && !items.includes(classItem)) items.push(item);
        } else {
          notFound.push(`${target.className}>>${selector} is not a test of ${target.className}.`);
        }
      }
    }
    return { items, notFound };
  }

  /**
   * Debug one test the Assistant named in Jasper's Debugger, opened without asking, as one run
   * of the Testing view. Answers once the test has stopped in the Debugger (`raised`), passed,
   * or was stopped or refused first (`notRun`). Throws as runForAssistant does.
   */
  async debugForAssistant(
    target: AssistantTestTarget & { selector: string },
  ): Promise<AssistantDebugOutcome> {
    const { items, notFound } = await this.assistantTestItems([
      { ...target, selectors: [target.selector] },
    ]);
    const item = items[0];
    if (!item) return { outcome: 'notFound', message: notFound[0] };
    const before = this.resultOf(item);
    this.debugWithoutAsking.add(item.id);
    try {
      await this.runTestItems([item], 'debug');
    } finally {
      this.debugWithoutAsking.delete(item.id);
    }
    const result = this.resultOf(item);
    if (!result || result === before || result.outcome === 'running') return { outcome: 'notRun' };
    if (result.outcome === 'passed') return { outcome: 'passed' };
    return { outcome: 'raised', message: result.message };
  }

  private resultOf(item: TestItem): SunitResult | undefined {
    const { dictName, className, selector } = parseTestId(item.id);
    return this.resultFor(dictName, className, selector);
  }

  /** The class items named `className`, in `dictName` when given, else in every dictionary. */
  private classItemsNamed(className: string, dictName?: string): TestItem[] {
    const found: TestItem[] = [];
    this.controller.items.forEach((item) => {
      const id = parseTestId(item.id);
      if (id.className === className && (dictName === undefined || id.dictName === dictName)) {
        found.push(item);
      }
    });
    return found;
  }

  /**
   * The class item for a named class, with its methods resolved — discovering
   * first if it isn't known yet. Answers undefined when the class isn't a test
   * class, or its tests can't be listed, after the user has been told which, so
   * every named entry point above fails the same way.
   *
   * The method list is re-read from the stone on EVERY named run, not just when
   * it is empty. Writing a test and immediately running it is the ordinary loop,
   * and a class listed before that method existed keeps a stale child list: the
   * new method is missing from it, so running it by name reported "No tests
   * found" and running its whole class silently skipped it, until the user
   * happened to hit Refresh SUnit Tests (issue #532). The cost is one
   * `discoverTestMethods` query per run — next to running the tests themselves,
   * nothing. The lazy path in the Testing view is untouched: it lists a class's
   * methods when its row is expanded, where nothing has just been written.
   */
  private async ensureClassItem(
    dictName: string,
    className: string,
  ): Promise<TestItem | undefined> {
    if (!this.requireSession()) return undefined;

    // Not listed: the user has been told why, and "not a test class" would be wrong.
    let classItem = this.findClassItem(dictName, className);
    if (!classItem) {
      if (!(await this.discoverTests())) return undefined;
      classItem = this.findClassItem(dictName, className);
    }

    if (!classItem) {
      vscode.window.showWarningMessage(this.notATestClassErrorMessage(className));
      return undefined;
    }

    if (!(await this.resolveTestMethods(classItem))) return undefined;

    return classItem;
  }

  /**
   * The selected session, or undefined after telling the user there isn't one.
   * Checked before anything else so a logged-out user is told that, rather than
   * that their class "is not a test class" — which is what an empty discovery
   * would otherwise look like.
   */
  private requireSession(): ActiveSession | undefined {
    const session = this.sessionManager.getSelectedSession();
    if (!session) {
      vscode.window.showErrorMessage('No active GemStone session.');
      return undefined;
    }
    return session;
  }

  public notATestClassErrorMessage(className: string) {
    return `${className} is not a test class.`;
  }

  /** "No tests found" on its own leaves the user guessing which name was looked up — the very thing
   *  they need to see when a just-written test won't run. `looked` names what was searched for;
   *  without it (a run started from the Testing view's own selection) the bare message stands. */
  public noTestsFoundErrorMessage(looked?: string) {
    return looked ? `No tests found for ${looked}` : `No tests found`;
  }

  // ── Discovery ──────────────────────────────────────────────

  /** Whether the classes were listed. */
  private async discoverTests(): Promise<boolean> {
    const session = this.sessionManager.getSelectedSession();
    if (!session) return false;

    try {
      const classes = sunit.discoverTestClasses(session);
      const items: vscode.TestItem[] = [];
      // items.replace below drops every existing item, methods included, so the
      // URIs they were reachable at stop being test URIs at the same moment.
      this.itemUris.clear();
      this.classTestCount.clear();

      // A class name is ambiguous when it exists in more than one dictionary.
      // Only then do we qualify the label with the dictionary — the Test
      // Results tab renders only labels (not the dimmed description), so this
      // is the one place the dictionary can disambiguate same-named classes
      // there. Unique names stay clean.
      const nameCounts = new Map<string, number>();
      for (const cls of classes) {
        nameCounts.set(cls.className, (nameCounts.get(cls.className) ?? 0) + 1);
      }

      for (const cls of classes) {
        const ambiguous = (nameCounts.get(cls.className) ?? 0) > 1;
        const label = ambiguous ? `${cls.className} {${cls.dictName}}` : cls.className;

        const id = makeClassId(session.id, cls.dictName, cls.className);
        const classItem = this.controller.createTestItem(
          id,
          label,
          this.classDefinitionUri(session.id, cls.dictName, cls.className, cls.dictIndex),
        );
        classItem.canResolveChildren = true;
        // A range is what puts the run/status icon in the editor gutter — but
        // only for an item that exists when the document is open, which is what
        // ensureTestsForDocument is for. The class definition is its own
        // document, so line 1 is the definition itself.
        classItem.range = topOfDocument();
        // Dimmed qualifier (sidebar only): test count. The dictionary never
        // goes here — it lives in the label, and only when the name is
        // ambiguous. A null count means the stone returned an unparseable
        // value; show "(?)" rather than a misleading "(0)".
        classItem.description = cls.testCount === null ? '(?)' : `(${cls.testCount})`;
        this.classDictIndex.set(id, cls.dictIndex);
        this.classTestCount.set(id, cls.testCount);
        if (classItem.uri) this.itemUris.set(classItem.uri.toString(), classItem);
        items.push(classItem);
      }

      this.controller.items.replace(items);
      // A test method may already be open — a session switch or a window
      // reload discovers with the editor sitting there — and replacing the
      // items just dropped whatever item its gutter icon was drawn from.
      await this.ensureTestsForDocument(vscode.window.activeTextEditor?.document.uri);
      return true;
    } catch (e: unknown) {
      if (isBusyRefusal(e)) {
        // Not a failure: the busy notice has said what holds the session. A list
        // already shown is still right, so only an empty one is listed again.
        if (this.controller.items.size === 0) {
          this.classListRefused = true;
          this.retryWhenFree.refused(session.id);
        }
        return false;
      }
      const msg = e instanceof Error ? e.message : String(e);
      vscode.window.showErrorMessage(`SUnit discovery failed: ${msg}`);
      return false;
    }
  }

  /** Whether the class's methods were listed. */
  private async resolveTestMethods(classItem: vscode.TestItem): Promise<boolean> {
    const session = this.sessionManager.getSelectedSession();
    if (!session) return false;

    // dictName and className come from the class item's own id, so the
    // methods are discovered from the exact class the user is looking at (not
    // a same-named class in another dictionary). The label is NOT the class
    // name — for ambiguous names it carries a " {Dict}" suffix.
    const { dictName, className } = parseTestId(classItem.id);
    const dictIndex = this.classDictIndex.get(classItem.id);

    try {
      const methods = sunit.discoverTestMethods(session, className, dictName);
      const children: vscode.TestItem[] = [];

      for (const [index, { selector, category }] of methods.entries()) {
        this.methodCategory.set(`${dictName}/${className}/${selector}`, category);

        const methodItem = this.controller.createTestItem(
          makeMethodId(session.id, dictName, className, selector),
          selector,
          this.methodUri(session.id, dictName, className, category, selector, dictIndex),
        );
        // Gutter icon on line 1 of the method's own document (see above).
        methodItem.range = topOfDocument();
        // The Test Explorer re-sorts siblings by sortText, else by label with plain
        // localeCompare (test10 before test2); this keeps discoverTestMethods' order.
        methodItem.sortText = String(index).padStart(6, '0');
        if (methodItem.uri) this.itemUris.set(methodItem.uri.toString(), methodItem);
        children.push(methodItem);
      }

      classItem.children.replace(children);
      classItem.error = undefined;
      return true;
    } catch (e: unknown) {
      if (isBusyRefusal(e)) {
        // Not a failure: the busy notice has said what holds the session.
        this.refusedClasses.add(classItem.id);
        this.retryWhenFree.refused(session.id);
        return false;
      }
      const msg = e instanceof Error ? e.message : String(e);
      classItem.error = new vscode.MarkdownString(`Discovery failed: ${msg}`);
      return false;
    }
  }

  /**
   * Make sure the test item a just-opened document could carry a gutter icon
   * for actually exists.
   *
   * Test methods are discovered lazily — normally when someone expands the
   * class row in the Testing view — but VS Code can only draw the icon for a
   * test item it already knows about. Opening a test method straight from the
   * Explorer never expands that row, so without this the gutter stays empty
   * for the one workflow most likely to want it.
   *
   * Idempotent and cheap: it does nothing unless the document is a method of a
   * class already discovered as a TestCase subclass, and nothing again once
   * that class's methods are listed.
   */
  async ensureTestsForDocument(uri: vscode.Uri | undefined): Promise<void> {
    if (!uri) return;
    const method = parseMethodUri(uri);
    if (!method) return;

    // Items are per-session. A document left open from a session that is no
    // longer selected has no item here, and must not resolve one against
    // whichever stone happens to be selected now.
    const session = this.sessionManager.getSelectedSession();
    if (!session || session.id !== method.sessionId) return;

    const classItem = this.controller.items.get(
      makeClassId(session.id, method.dictName, method.className),
    );
    // Not a test class, or its methods are already listed.
    if (!classItem || classItem.children.size > 0) return;
    await this.resolveTestMethods(classItem);
  }

  /**
   * The URIs below must be built with the same builders the editor uses, not
   * assembled by hand: VS Code matches a test item to an open document by exact
   * URI, so a differing query string or a hand-encoded segment silently costs
   * the gutter icon. A name the builder rejects (a dictionary or class name
   * containing '/') makes it throw — answer undefined rather than lose the whole
   * discovery pass; the item still works everywhere except the gutter. A category
   * with a slash is fine: it is escaped in the path, same as a selector.
   */
  private classDefinitionUri(
    sessionId: number,
    dictName: string,
    className: string,
    dictIndex: number | undefined,
  ): vscode.Uri | undefined {
    try {
      return buildClassDefinitionUri(sessionId, dictName, className, dictIndex);
    } catch {
      return undefined;
    }
  }

  private methodUri(
    sessionId: number,
    dictName: string,
    className: string,
    category: string,
    selector: string,
    dictIndex: number | undefined,
  ): vscode.Uri | undefined {
    try {
      return buildMethodUri({
        kind: 'method',
        sessionId,
        dictName,
        className,
        isMeta: false,
        category: category || 'as yet unclassified',
        selector,
        environmentId: 0,
        dictIndex,
      });
    } catch {
      return undefined;
    }
  }

  // ── Test Execution ─────────────────────────────────────────

  private async runTests(
    request: vscode.TestRunRequest,
    token: vscode.CancellationToken,
    kind: SunitRunKind = 'run',
  ): Promise<void> {
    const session = this.sessionManager.getSelectedSession();
    if (!session) {
      vscode.window.showErrorMessage('No active GemStone session.');
      return;
    }

    const queue = this.getTestsToRun(request);
    const run = this.controller.createTestRun(request, runLabel(queue));
    // Once for the whole queue, and before any row is touched: a run refused
    // here must leave alone the rows of a stopped run that is still finishing,
    // and say so once, not once per test.
    try {
      await whenSessionFree(session, () => undefined);
    } catch (e) {
      run.end();
      if (!this.wasRefused(e)) throw e;
      return;
    }
    // The Testing view's stop button. It could do nothing before: the run held the
    // extension host inside a synchronous GCI call, so this event could not even
    // be delivered until the run had already finished.
    const stopped = token.onCancellationRequested(() => this.cancelActiveRun());
    // Drives the ■ on the Testing view's rows. VS Code draws its own ▶ there and
    // gives no way to replace it, but an extension may contribute inline actions —
    // so the stop appears BESIDE the run icon, on class and method rows alike, and
    // only while there is a run to stop.
    let queueStopped = false;
    const stopQueue = (): void => {
      queueStopped = true;
    };
    this.queueStops.add(stopQueue);
    this.activeRuns += 1;
    await setTestRunningContext(true);

    try {
      for (const item of queue) {
        if (token.isCancellationRequested || queueStopped) {
          run.skipped(item);
          continue;
        }

        const { dictName, className, selector } = parseTestId(item.id);

        if (selector === undefined) {
          await this.runClassTests(session, run, item, className, dictName, kind);
        } else {
          await this.runSingleTest(session, run, item, className, selector, dictName, kind);
        }
      }
    } finally {
      stopped.dispose();
      this.queueStops.delete(stopQueue);
      // Not simply false: a run refused while a stopped one is still finishing
      // ends first, and must not take the stopped run's ■ with it.
      this.activeRuns -= 1;
      await setTestRunningContext(this.activeRuns > 0);
      run.end();
      this.flushResultChanges();
    }
  }

  private getTestsToRun(request: vscode.TestRunRequest): vscode.TestItem[] {
    const queue: vscode.TestItem[] = [];

    if (request.include) {
      for (const item of request.include) {
        queue.push(item);
      }
    } else {
      this.controller.items.forEach((item) => queue.push(item));
    }

    const excluded = new Set(request.exclude?.map((i) => i.id) ?? []);
    return queue.filter((i) => !excluded.has(i.id));
  }

  private async runSingleTest(
    session: ActiveSession,
    run: vscode.TestRun,
    item: vscode.TestItem,
    className: string,
    selector: string,
    dictName: string,
    kind: SunitRunKind,
  ): Promise<void> {
    run.started(item);
    // A debug run is not stoppable — see SunitResult.stoppable.
    await this.markRunning([item], kind !== 'debug');

    if (kind === 'debug' && this.debugExecutor) {
      await this.debugSingleTest(session, run, item, className, selector, dictName);
      return;
    }

    try {
      const result = await this.whileCancellable(
        (onStart) => sunit.runTestMethodNb(session, className, selector, dictName, onStart),
        (r) => r.status === 'error' && r.message.startsWith('Break: '),
      );
      this.reportResult(run, item, result);
    } catch (e: unknown) {
      if (this.wasStopped(e)) {
        // Stopped on purpose. A test whose run was interrupted has no outcome —
        // saying "error" would blame the test for the user's decision.
        this.reportSkipped(run, item);
        return;
      }
      if (this.wasRefused(e)) {
        this.reportSkipped(run, item);
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      this.reportError(run, item, `Execution error: ${msg}`);
    }
  }

  /**
   * Whether a failed run failed because it was stopped. A run the runner stopped
   * waiting for rejects with NbCancelledError. One that answered the soft break
   * raises a Break instead: a class
   * run's SUnit does not catch it, so the run fails like any other, while a single
   * test's runner catches it and answers it as the test's error. Either is
   * indistinguishable from a real one except that a stop was asked for, so
   * whileCancellable rethrows both as NbCancelledError too.
   */
  private wasStopped(e: unknown): boolean {
    return e instanceof NbCancelledError;
  }

  /**
   * Whether a run never started because the session still had another on it.
   * It has no outcome — calling it an error would blame the
   * test — so it leaves no verdict, as a stopped run does.
   */
  private wasRefused(e: unknown): boolean {
    // Already told: the refusal raises its own notice.
    return e instanceof NbSessionBusyError;
  }

  /**
   * Run one interruptible stone call, holding onto its canceller for as long as
   * it is in flight. Only one runs at a time on a session: a second is refused
   * with NbSessionBusyError, before it hands out a canceller of its own.
   *
   * `isBreak` picks out an answer that is the stop itself, for a call that
   * answers a soft break rather than failing with it. Either counts as stopped
   * only when a stop was asked for — by this view, or by the progress
   * notification's Cancel, which this view never hears about — so a test that
   * raises a Break of its own keeps its verdict.
   */
  private async whileCancellable<T>(
    call: (onStart: (cancel: () => void, stopRequested: () => boolean) => void) => Promise<T>,
    isBreak: (value: T) => boolean = () => false,
  ): Promise<T> {
    let mine: (() => void) | undefined;
    let stopRequested = (): boolean => false;
    try {
      const value = await call((cancel, requested) => {
        mine = cancel;
        stopRequested = requested;
        this.activeCancel = cancel;
      });
      if (stopRequested() && isBreak(value)) throw new NbCancelledError();
      return value;
    } catch (e) {
      if (stopRequested() && !(e instanceof NbCancelledError)) throw new NbCancelledError();
      throw e;
    } finally {
      if (mine && this.activeCancel === mine) this.activeCancel = undefined;
    }
  }

  /**
   * Run one test under the debugger. Reports into the same store as an ordinary
   * run — the whole point is that a test debugged from a row or a gutter icon
   * leaves the same mark as one that was merely run.
   */
  private async debugSingleTest(
    session: ActiveSession,
    run: vscode.TestRun,
    item: vscode.TestItem,
    className: string,
    selector: string,
    dictName: string,
  ): Promise<DebugStepResult> {
    try {
      const outcome = await this.debugExecutor!.executeWithDebugger(
        session,
        debugTestMethodCode(className, selector, dictName),
        `${className}>>${selector}`,
        { askFirst: !this.debugWithoutAsking.has(item.id) },
      );

      if (outcome.cancelled) {
        // The user cancelled the debug run. That was
        // their decision, not a test outcome — leave no verdict, exactly as a
        // stopped ordinary run does (see runSingleTest / wasStopped).
        this.reportSkipped(run, item);
        return 'cancelled';
      }

      if (!outcome.raised) {
        this.reportPassed(run, item);
        return 'passed';
      }

      // Once the process is suspended and a debugger owns it, we no longer know
      // whether an assertion failed or something else was raised — SUnit does
      // that classification inside the handler a debug run deliberately omits.
      // Report the honest "it raised", with the message, rather than guessing.
      this.reportError(run, item, outcome.message ?? 'Test raised an exception.');
      return 'raised';
    } catch (e: unknown) {
      if (this.wasRefused(e)) {
        this.reportSkipped(run, item);
        return 'cancelled';
      }
      const msg = e instanceof Error ? e.message : String(e);
      this.reportError(run, item, `Execution error: ${msg}`);
      return 'raised';
    }
  }

  private async runClassTests(
    session: ActiveSession,
    run: vscode.TestRun,
    classItem: vscode.TestItem,
    className: string,
    dictName: string,
    kind: SunitRunKind,
  ): Promise<void> {
    // Ensure children are resolved
    if (classItem.children.size === 0) {
      await this.resolveTestMethods(classItem);
    }

    if (kind === 'debug' && this.debugExecutor) {
      await this.debugClassTests(session, run, classItem, className, dictName);
      return;
    }

    // Children only: a class the run never settles would sit in the Test
    // Results list spinning forever, and its state is rolled up from these.
    classItem.children.forEach((child) => run.started(child));
    const running: vscode.TestItem[] = [classItem];
    classItem.children.forEach((child) => running.push(child));
    await this.markRunning(running);

    try {
      const results = await this.whileCancellable((onStart) =>
        sunit.runTestClassNb(session, className, dictName, onStart),
      );
      const resultMap = new Map(results.map((r) => [r.selector, r]));

      let passedCount = 0;
      let totalCount = 0;
      classItem.children.forEach((child) => {
        // Children are always method ids, so selector is present.
        const selector = parseTestId(child.id).selector!;
        const result = resultMap.get(selector);

        if (!result) {
          this.reportSkipped(run, child);
          return;
        }

        totalCount += 1;
        this.reportResult(run, child, result);
        if (result.status === 'passed') passedCount += 1;
      });

      // Deliberately no run.passed/failed on the class itself. Every method
      // already reported, and VS Code rolls a parent's state up from its
      // children in the tree — reporting the class too only adds a row to the
      // Test Results list that duplicates the run's own name. The class-level
      // roll-up below is our own store, which the tree rows read.
      if (totalCount === 0) {
        // Nothing ran: every child was reported skipped because no result came
        // back for its selector — an empty answer from the stone, or the
        // selectors moved under us. Storing a roll-up here would put a pass
        // check on the class (`passedCount === totalCount` holds at 0 === 0)
        // over methods that never executed. Leave no verdict, so the class row
        // reads the same as its skipped children.
        this.deleteResult(dictName, className);
      } else {
        const allPassed = passedCount === totalCount;
        this.setResult(dictName, className, undefined, {
          outcome: allPassed ? 'passed' : 'failed',
          passedCount,
          totalCount,
        });
      }
    } catch (e: unknown) {
      if (this.wasStopped(e)) {
        // See runSingleTest: an interrupted run leaves no verdict behind.
        classItem.children.forEach((child) => this.reportSkipped(run, child));
        this.deleteResult(dictName, className);
        this.flushResultChanges();
        return;
      }
      if (this.wasRefused(e)) {
        classItem.children.forEach((child) => this.reportSkipped(run, child));
        this.deleteResult(dictName, className);
        this.flushResultChanges();
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      this.reportError(run, classItem, `Execution error: ${msg}`);
      classItem.children.forEach((child) => {
        this.reportError(run, child, `Class execution error: ${msg}`);
      });
    }
  }

  /**
   * Debug every test in a class, one at a time — a suite run would install the
   * handler that makes a failure undebuggable — and stop at the first test that
   * raises, because from that moment a debugger owns the suspended process and
   * running the next test on top of it would be nonsense. Tests after that one
   * are left with no result rather than a made-up one.
   */
  private async debugClassTests(
    session: ActiveSession,
    run: vscode.TestRun,
    classItem: vscode.TestItem,
    className: string,
    dictName: string,
  ): Promise<void> {
    const children: vscode.TestItem[] = [];
    classItem.children.forEach((child) => children.push(child));

    // See runClassTests: the class stays out of the run's own reporting; the
    // store below is what a tree row reads.
    await this.markRunning([classItem], false);

    let passedCount = 0;
    for (const child of children) {
      const selector = parseTestId(child.id).selector!;
      run.started(child);
      await this.markRunning([child], false);

      const result = await this.debugSingleTest(session, run, child, className, selector, dictName);
      if (result === 'cancelled') {
        // Stopped mid-debug, or refused because the session was busy: leave no
        // class verdict, the same as a stopped run. The child already reported
        // skipped; the ones already run keep their outcome.
        this.deleteResult(dictName, className);
        return;
      }
      if (result === 'raised') {
        // The child already reported the raise; see runClassTests for why the
        // class itself stays out of the results list.
        this.setResult(dictName, className, undefined, {
          outcome: 'error',
          passedCount,
          totalCount: children.length,
        });
        return;
      }
      passedCount += 1;
    }

    this.setResult(dictName, className, undefined, {
      outcome: 'passed',
      passedCount,
      totalCount: children.length,
    });
  }

  /**
   * Show the tests as running before the stone call starts, having first shown
   * them as never-run.
   *
   * Both yields matter, and the blank frame is why. Re-running a test that failed
   * and fails again would otherwise repaint the ✗ it was already showing, leaving
   * no way to tell the run happened; clearing to blank and then to "running" makes
   * the re-run visible — but each intermediate state only paints if the event loop
   * gets a turn, hence the yield after each. (The queries no longer block the host
   * — runTestClassNb/runTestMethodNb went non-blocking in this PR — so this is now
   * purely about letting those frames paint, not about unblocking a synchronous
   * call.)
   */
  private async markRunning(items: vscode.TestItem[], stoppable = true): Promise<void> {
    for (const item of items) {
      const { dictName, className, selector } = parseTestId(item.id);
      this.deleteResult(dictName, className, selector);
      // A method's outcome is also part of its class's roll-up, which would
      // otherwise keep showing the old verdict beside a test being re-run.
      if (selector !== undefined) this.deleteResult(dictName, className);
    }
    this.flushResultChanges();
    await new Promise((resolve) => setImmediate(resolve));

    for (const item of items) {
      const { dictName, className, selector } = parseTestId(item.id);
      this.setResult(dictName, className, selector, { outcome: 'running', stoppable });
    }
    this.flushResultChanges();
    await new Promise((resolve) => setImmediate(resolve));
  }

  private reportResult(
    run: vscode.TestRun,
    item: vscode.TestItem,
    result: sunit.TestRunResult,
  ): void {
    switch (result.status) {
      case 'passed':
        run.passed(item, result.durationMs);
        break;
      case 'failed':
        run.failed(item, messageAt(item, result.message, result.line), result.durationMs);
        break;
      case 'error':
        run.errored(item, messageAt(item, result.message, result.line), result.durationMs);
        break;
    }
    this.noteFailingLine(item, result.status === 'passed' ? undefined : result.line);
    this.reportOutcome(item, {
      outcome: result.status,
      message: result.message,
      durationMs: result.durationMs,
    });
  }

  /** A pass with no measured duration — a debugged test's elapsed time is the
   * user's stepping time, which would be a lie on the row. */
  private reportPassed(run: vscode.TestRun, item: vscode.TestItem): void {
    run.passed(item);
    this.reportOutcome(item, { outcome: 'passed' });
  }

  private reportError(run: vscode.TestRun, item: vscode.TestItem, message: string): void {
    run.errored(item, messageAt(item, message));
    this.reportOutcome(item, { outcome: 'error', message });
  }

  /** A test the class run didn't report on — it has no current outcome at all,
   * so drop any older one rather than leave a result the run didn't produce. */
  private reportSkipped(run: vscode.TestRun, item: vscode.TestItem): void {
    run.skipped(item);
    const { dictName, className, selector } = parseTestId(item.id);
    this.deleteResult(dictName, className, selector);
  }

  private noteFailingLine(item: vscode.TestItem, line: number | undefined): void {
    if (!item.uri) return;
    const key = item.uri.toString();
    if (line !== undefined) {
      this.scrolledForFailure.add(key);
      this.linesToReveal.set(key, line);
    } else if (this.scrolledForFailure.delete(key)) {
      // An editor already showing it is where the user just fixed the failure:
      // leave it there, and open the method at the top only if it shows later.
      if (vscode.window.visibleTextEditors.some((e) => e.document.uri.toString() === key)) {
        this.linesToReveal.delete(key);
        return;
      }
      this.linesToReveal.set(key, 1);
    } else {
      this.linesToReveal.delete(key);
      return;
    }
    this.revealLines(vscode.window.visibleTextEditors);
  }

  /** Scroll each editor showing a test that just ran to the line its result is
   *  on, leaving the view alone when that line is already on screen. */
  private revealLines(editors: readonly vscode.TextEditor[]): void {
    for (const editor of editors) {
      const key = editor.document.uri.toString();
      const line = this.linesToReveal.get(key);
      if (line === undefined) continue;
      this.linesToReveal.delete(key);
      const at = new vscode.Position(line - 1, 0);
      editor.revealRange(
        new vscode.Range(at, at),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport,
      );
    }
  }

  /**
   * VS Code keeps a test's gutter icon as an editor decoration, which moves with
   * edits. When a method's document is reloaded as a whole, the icon drifts
   * from line 1 to the last line and stays there: VS Code only redraws it at
   * the item's range when the extension sets that range again for the
   * document's current version. A reload leaves the document clean; typing
   * leaves it dirty, so typing never gets here.
   */
  private resyncItemRange(uri: vscode.Uri): void {
    const item = this.itemUris.get(uri.toString());
    if (item) item.range = topOfDocument();
  }

  /** The one place a settled outcome enters the store. */
  private reportOutcome(item: vscode.TestItem, result: SunitResult): void {
    const { dictName, className, selector } = parseTestId(item.id);
    this.setResult(dictName, className, selector, result);
  }

  /**
   * True when a class item belongs to dictName and is named className.
   * Both come from the id — the label carries the test-count suffix and is
   * NOT the class name.
   */
  private classItemMatches(item: TestItem, dictName: string, className: string): boolean {
    const { dictName: itemDict, className: itemClass } = parseTestId(item.id);
    return itemDict === dictName && itemClass === className;
  }

  private itemsForClasses(dictName: string, classNames: string[]): TestItem[] {
    const result: TestItem[] = [];

    this.controller.items.forEach((testItem) => {
      const { dictName: itemDict, className: itemClass } = parseTestId(testItem.id);
      if (itemDict === dictName && classNames.includes(itemClass)) {
        result.push(testItem);
      }
    });

    return result;
  }

  private findClassItem(dictName: string, className: string): TestItem | undefined {
    let classItem: TestItem | undefined;

    this.controller.items.forEach((testItem) => {
      if (this.classItemMatches(testItem, dictName, className)) {
        classItem = testItem;
      }
    });

    return classItem;
  }

  private itemForMethodNamed(classItem: TestItem, selector: string): TestItem | undefined {
    let methodItem: TestItem | undefined;

    classItem.children.forEach((child) => {
      if (child.label === selector) {
        methodItem = child;
      }
    });

    return methodItem;
  }

  /**
   * The single funnel every named entry point runs through — so a test started
   * from an Explorer button, a gutter icon, a code lens, or the browser's
   * context menu takes exactly the same path (and gets the same reporting and
   * cancellation) as one started from the Test Explorer itself.
   */
  private async runTestItems(
    testItems: TestItem[],
    kind: SunitRunKind = 'run',
    looked?: string,
  ): Promise<void> {
    if (testItems.length === 0) {
      vscode.window.showWarningMessage(this.noTestsFoundErrorMessage(looked));
      return;
    }

    const tokenSource = new vscode.CancellationTokenSource();
    try {
      await this.runTests(
        {
          include: testItems,
          exclude: undefined,
          preserveFocus: false,
          profile: undefined,
          continuous: false,
        },
        tokenSource.token,
        kind,
      );
    } finally {
      tokenSource.dispose();
    }
  }
}
