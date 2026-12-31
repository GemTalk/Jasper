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
// raise after removing it.
//
// A stop point (setTearDownProbeStop) stops `testFails` in its setUp, its body, or its tearDown
// before that removes the mark, from a given setUp onwards (setUps are counted). It either
// signals a stop itself, a Break with the soft break's error number, or keeps busy long enough
// for a real stop to land.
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
  ((spec at: 1) == phase and: [self selector == #testFails
    and: [(UserGlobals at: #${SET_UPS}) >= (spec at: 2)]]) ifFalse: [^ self].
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

/** Where `selector` comes in the order a run of the probe class runs its tests, counting from 1. */
export function tearDownProbeRunPosition(exec: QueryExecutor, selector: string): number {
  return Number(
    exec(
      `((${TEAR_DOWN_PROBE_CLASS_NAME} suite tests collect: [:t | t selector]) indexOf: #${selector}) printString`,
    ),
  );
}

/** How many times the probe's setUp has run since the fixture was installed. */
export function tearDownProbeSetUps(exec: QueryExecutor): number {
  return Number(exec(`(UserGlobals at: #${SET_UPS}) printString`));
}

// Tests whose verdict depends on what the runner catches or sets up: a Notification signalled and
// carried on past (passes under SUnit), a quiet event of the user's (its default handling resumes,
// so it passes too), a Halt, an exception class of the user's own, an abstract
// class whose suite holds a concrete subclass's tests, and a class needing an unavailable test
// resource, a class that wraps each test in its own runCase, and a test whose first check is a
// resumable failure. An available resource the verdict class uses marks UserGlobals when it is
// reset.
const VERDICT_PROBE_CLASS_NAME = 'JasperVerdictProbeTest';
const ABSTRACT_PROBE_CLASS_NAME = 'JasperAbstractProbeTest';
const CONCRETE_PROBE_CLASS_NAME = 'JasperConcreteProbeTest';
const NEEDS_RESOURCE_PROBE_CLASS_NAME = 'JasperNeedsResourceProbeTest';
const WRAPPED_PROBE_CLASS_NAME = 'JasperWrappedProbeTest';
const RESUMABLE_PROBE_CLASS_NAME = 'JasperResumableProbeTest';
const WRAPPER_CALLS = 'JasperProbeWrapperCalls';
const WRAPPED_TEAR_DOWNS = 'JasperProbeWrappedTearDowns';
const RESUMED_PAST = 'JasperProbeResumedPast';
const RESOURCE_RESET_MARK = 'JasperProbeResourceReset';
const NEEDS_RESOURCE_SET_UPS = 'JasperNeedsResourceSetUps';

const VERDICT_PROBE_SOURCE = `[| define verdict abstract concrete ownEx quiet available unavailable needs wrapped resumable compile |
define := [:name :superclass | UserGlobals at: name asSymbol ifAbsent: [
  superclass
    subclass: name
    instVarNames: #()
    classVars: #()
    classInstVars: #()
    poolDictionaries: #()
    inDictionary: UserGlobals]].
compile := [:cls :src | cls compileMethod: src dictionaries: System myUserProfile symbolList category: 'probe'].
ownEx := define value: 'JasperProbeOwnException' value: Exception.
quiet := define value: 'JasperProbeQuietEvent' value: Exception.
compile value: quiet value: 'defaultAction  ^ nil'.
available := define value: 'JasperProbeAvailableResource' value: TestResource.
unavailable := define value: 'JasperProbeUnavailableResource' value: TestResource.
verdict := define value: '${VERDICT_PROBE_CLASS_NAME}' value: TestCase.
abstract := define value: '${ABSTRACT_PROBE_CLASS_NAME}' value: TestCase.
concrete := define value: '${CONCRETE_PROBE_CLASS_NAME}' value: abstract.
needs := define value: '${NEEDS_RESOURCE_PROBE_CLASS_NAME}' value: TestCase.
compile value: available value: 'tearDown  UserGlobals at: #${RESOURCE_RESET_MARK} put: true'.
compile value: unavailable value: 'isAvailable  ^ false'.
compile value: verdict class value: 'resources  ^ Array with: JasperProbeAvailableResource'.
compile value: needs class value: 'resources  ^ Array with: JasperProbeUnavailableResource'.
compile value: needs value: 'setUp  UserGlobals at: #${NEEDS_RESOURCE_SET_UPS} put: (UserGlobals at: #${NEEDS_RESOURCE_SET_UPS} ifAbsent: [0]) + 1'.
compile value: needs value: 'testNeedsResource  self assert: true'.
#('testNotifies  Notification signal: ''just saying''. self assert: true'
  'testHalts  self halt'
  'testRaisesOwnException  JasperProbeOwnException new signal: ''my own trouble'''
  'testSignalsQuietEvent  JasperProbeQuietEvent new signal. self assert: true') do: [:src |
    compile value: verdict value: src].
wrapped := define value: '${WRAPPED_PROBE_CLASS_NAME}' value: TestCase.
compile value: wrapped value: 'runCase  UserGlobals at: #${WRAPPER_CALLS} put: (UserGlobals at: #${WRAPPER_CALLS}) + 1. super runCase'.
compile value: wrapped value: 'tearDown  UserGlobals at: #${WRAPPED_TEAR_DOWNS} put: (UserGlobals at: #${WRAPPED_TEAR_DOWNS}) + 1'.
compile value: wrapped value: 'testPasses  self assert: true'.
compile value: wrapped value: 'testFails  self assert: false description: ''wrapped and failed'''.
resumable := define value: '${RESUMABLE_PROBE_CLASS_NAME}' value: TestCase.
compile value: resumable value: 'testResumes  self assert: false description: ''first check'' resumable: true.
  UserGlobals at: #${RESUMED_PAST} put: true.
  self assert: false description: ''second check'' resumable: true'.
UserGlobals removeKey: #${RESOURCE_RESET_MARK} ifAbsent: [].
UserGlobals removeKey: #${RESUMED_PAST} ifAbsent: [].
UserGlobals at: #${NEEDS_RESOURCE_SET_UPS} put: 0.
UserGlobals at: #${WRAPPER_CALLS} put: 0.
UserGlobals at: #${WRAPPED_TEAR_DOWNS} put: 0.
abstract class
  compileMethod: 'isAbstract  ^ self == ${ABSTRACT_PROBE_CLASS_NAME}'
  dictionaries: System myUserProfile symbolList
  category: 'testing'.
abstract
  compileMethod: 'testInherited  self assert: false'
  dictionaries: System myUserProfile symbolList
  category: 'tests'.
'ok'] value`;

export const VERDICT_PROBE_TEST_CLASS = VERDICT_PROBE_CLASS_NAME;
export const ABSTRACT_PROBE_TEST_CLASS = ABSTRACT_PROBE_CLASS_NAME;
export const CONCRETE_PROBE_TEST_CLASS = CONCRETE_PROBE_CLASS_NAME;
export const NEEDS_RESOURCE_PROBE_TEST_CLASS = NEEDS_RESOURCE_PROBE_CLASS_NAME;
export const WRAPPED_PROBE_TEST_CLASS = WRAPPED_PROBE_CLASS_NAME;
export const RESUMABLE_PROBE_TEST_CLASS = RESUMABLE_PROBE_CLASS_NAME;

/** How many times the wrapping class's own runCase, and its tearDown, have run. */
export function wrappedProbeCounts(exec: QueryExecutor): { runCase: number; tearDown: number } {
  const [runCase, tearDown] = exec(
    `(UserGlobals at: #${WRAPPER_CALLS}) printString, ' ', (UserGlobals at: #${WRAPPED_TEAR_DOWNS}) printString`,
  )
    .split(' ')
    .map(Number);
  return { runCase, tearDown };
}

/** Whether the resumable probe's test ran on past its first failed check. */
export function resumableProbeRanOn(exec: QueryExecutor): boolean {
  return exec(`(UserGlobals includesKey: #${RESUMED_PAST}) printString`) === 'true';
}

/** Whether the verdict class's test resource has been reset since the fixture was installed. */
export function probeResourceWasReset(exec: QueryExecutor): boolean {
  return exec(`(UserGlobals includesKey: #${RESOURCE_RESET_MARK}) printString`) === 'true';
}

/** How many times the class needing an unavailable resource has run its setUp. */
export function needsResourceSetUps(exec: QueryExecutor): number {
  return Number(exec(`(UserGlobals at: #${NEEDS_RESOURCE_SET_UPS}) printString`));
}

export function installVerdictProbeFixture(exec: QueryExecutor): void {
  exec(VERDICT_PROBE_SOURCE);
}
