// Throwaway TestCase fixture for the SUnit-family integration tests.
//
// Creating a real `JasperProbeTest` class once per test lets the
// tests assert on concrete results (e.g. "running JasperProbeTest reports
// exactly one passed, one failed, one errored") without depending on
// whatever production tests happen to exist on the stone. Installed inside
// each test's own transaction, so the harness's per-test abort cleans it up
// automatically — no explicit teardown needed.

import { QueryExecutor } from '../types';

const PROBE_CLASS_NAME = 'JasperProbeTest';

const SETUP_SOURCE = `[| probe |
probe := UserGlobals at: #'${PROBE_CLASS_NAME}' ifAbsent: [
  TestCase
    subclass: '${PROBE_CLASS_NAME}'
    instVarNames: #()
    classVars: #()
    classInstVars: #()
    poolDictionaries: #()
    inDictionary: UserGlobals].
probe
  compileMethod: 'testPasses  self assert: 1 = 1'
  dictionaries: System myUserProfile symbolList
  category: 'tests'.
probe
  compileMethod: 'testFails  self assert: 1 = 2'
  dictionaries: System myUserProfile symbolList
  category: 'tests'.
probe
  compileMethod: 'testErrors  ^ Object doesNotUnderstandWHATEVER'
  dictionaries: System myUserProfile symbolList
  category: 'tests'.
'ok'] value`;

export const SUNIT_PROBE_TEST_CLASS = PROBE_CLASS_NAME;
export const SUNIT_PROBE_PASSING_SELECTOR = 'testPasses';
export const SUNIT_PROBE_FAILING_SELECTOR = 'testFails';
export const SUNIT_PROBE_ERRORING_SELECTOR = 'testErrors';

export function installSunitProbeFixture(exec: QueryExecutor): void {
  exec(SETUP_SOURCE);
}

// A test class whose setUp leaves a mark in UserGlobals and whose tearDown removes it, so a test
// can see whether tearDown ran. `testSetUpFails` makes setUp raise after leaving the mark. A
// tearDown mode (setTearDownProbeMode) makes tearDown hit a Break before removing the mark, or
// raise after removing it; it is off by default because a Break would also stop SUnit's own run.
//
// A stop point (setTearDownProbeStop) stops the run in setUp, in `testFails`, or in tearDown
// before it removes the mark, from a given setUp onwards (setUps are counted), so it can land in
// a class run's re-run of a failing test and not in SUnit's own run before it. It either signals
// a stop itself, a Break with the soft break's error number, or keeps busy long enough for a real
// stop to land.
const TEAR_DOWN_PROBE_CLASS_NAME = 'JasperTearDownProbeTest';
const TEAR_DOWN_MARK = 'JasperTearDownProbeMark';
const TEAR_DOWN_MODE = 'JasperTearDownProbeMode';
const STOP_SPEC = 'JasperTearDownProbeStop';
const SET_UPS = 'JasperTearDownProbeSetUps';

const TEAR_DOWN_PROBE_SOURCE = `[| probe |
probe := UserGlobals at: #'${TEAR_DOWN_PROBE_CLASS_NAME}' ifAbsent: [
  TestCase
    subclass: '${TEAR_DOWN_PROBE_CLASS_NAME}'
    instVarNames: #()
    classVars: #()
    classInstVars: #()
    poolDictionaries: #()
    inDictionary: UserGlobals].
#('setUp
  UserGlobals at: #${SET_UPS} put: (UserGlobals at: #${SET_UPS} ifAbsent: [0]) + 1.
  UserGlobals at: #${TEAR_DOWN_MARK} put: true.
  self stopPoint: #setUp.
  self selector == #testSetUpFails ifTrue: [self error: ''setUp failed'']'
  'tearDown
  | mode |
  mode := UserGlobals at: #${TEAR_DOWN_MODE} ifAbsent: [nil].
  mode == #break ifTrue: [Break new signal].
  self stopPoint: #tearDown.
  UserGlobals removeKey: #${TEAR_DOWN_MARK} ifAbsent: [].
  mode == #raise ifTrue: [self error: ''tearDown failed'']'
  'stopPoint: phase
  | spec end n |
  spec := UserGlobals at: #${STOP_SPEC} ifAbsent: [^ self].
  ((spec at: 1) == phase and: [(UserGlobals at: #${SET_UPS}) >= (spec at: 2)]) ifFalse: [^ self].
  (spec at: 3) = 0 ifTrue: [^ (Break new _number: 6003; yourself) signal: ''stopped in '', phase].
  end := Time millisecondClockValue + (spec at: 3).
  n := 0.
  [Time millisecondClockValue < end] whileTrue: [n := n + 1]'
  'testPasses  ^ self'
  'testFails
  self stopPoint: #body.
  self assert: false'
  'testErrors  ^ nil foo'
  'testSetUpFails  self error: ''the test ran after setUp raised''') do: [:src |
    probe
      compileMethod: src
      dictionaries: System myUserProfile symbolList
      category: 'tests'].
UserGlobals removeKey: #${TEAR_DOWN_MARK} ifAbsent: [].
UserGlobals removeKey: #${TEAR_DOWN_MODE} ifAbsent: [].
UserGlobals removeKey: #${STOP_SPEC} ifAbsent: [].
UserGlobals at: #${SET_UPS} put: 0.
'ok'] value`;

export const TEAR_DOWN_PROBE_TEST_CLASS = TEAR_DOWN_PROBE_CLASS_NAME;

export function installTearDownProbeFixture(exec: QueryExecutor): void {
  exec(TEAR_DOWN_PROBE_SOURCE);
}

/** Whether a probe test's setUp mark is still in UserGlobals: true means its tearDown never ran. */
export function tearDownProbeMarkLeft(exec: QueryExecutor): boolean {
  return exec(`(UserGlobals includesKey: #${TEAR_DOWN_MARK}) printString`) === 'true';
}

/** Makes the probe's tearDown hit a Break before removing the mark, or raise after removing it. */
export function setTearDownProbeMode(exec: QueryExecutor, mode: 'break' | 'raise'): void {
  exec(`UserGlobals at: #${TEAR_DOWN_MODE} put: #${mode}. 'ok'`);
}

export type TearDownProbePhase = 'setUp' | 'body' | 'tearDown';

/**
 * Stops the probe's run in `phase` from its `fromSetUp`th setUp onwards. With `busyMs` 0 the
 * probe signals the stop itself; otherwise it keeps busy that long, for a real stop to land.
 */
export function setTearDownProbeStop(
  exec: QueryExecutor,
  phase: TearDownProbePhase,
  fromSetUp: number,
  busyMs = 0,
): void {
  exec(
    `UserGlobals at: #${STOP_SPEC} put: (Array with: #${phase} with: ${fromSetUp} with: ${busyMs}). 'ok'`,
  );
}

/** How many times the probe's setUp has run since the fixture was installed. */
export function tearDownProbeSetUps(exec: QueryExecutor): number {
  return Number(exec(`(UserGlobals at: #${SET_UPS}) printString`));
}
