import { ActiveSession } from '../sessionManager';
import { clearFailedRun } from '../activeSession';
import {
  GCI_ERR_OP_IN_PROGRESS,
  OOP_NIL,
  OOP_TRUE,
  OOP_ILLEGAL,
  OOP_CLASS_STRING,
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_INTERPRETED,
  toBigInt,
} from '../gciConstants';
import type { GciError } from '../gciLibrary';
import { logInfo, logError } from '../gciLog';
import { explainGciError, GciLibraryError } from '../gciLibraryError';
import {
  ClearOptions,
  clearInBackground,
  processToClear,
  discardStoppedProcess,
  runNbCall,
  NbRunOptions,
} from '../nbRunner';
import {
  DUMP_PAYLOAD_TEMPS,
  dumpPayloadPrelude,
  splitDumpRows,
  unescapeDumpField,
} from '../queries/dumpPayload';
import { homeDictionaryNameExpr, isAscii, textExpression } from '../queries/util';
import { cappedPrintExpr } from '../queries/resultPrint';
import { executeFetchStringAsync, executeFetchStringWithLimit } from '../browserQueries';

const MAX_RESULT = 256 * 1024;

// ── Helpers ─────────────────────────────────────────────

/**
 * The error a failed call throws. A refusal keeps GemStone's number, so a caller can offer the
 * same run again; others stay plain, since a GciLibraryError's number triggers session-wide
 * handling elsewhere (a gem auto-abort's, say) that these callers have never had.
 */
function gciFailure(err: GciError, fallback: string): Error {
  if (err.number === GCI_ERR_OP_IN_PROGRESS) return GciLibraryError.fromGciError(err);
  return new Error(explainGciError(err) || fallback);
}

function gciPerform(
  session: ActiveSession,
  receiver: bigint,
  selector: string,
  args: bigint[] = [],
): bigint {
  const { result, err } = session.GciTsPerform(receiver, OOP_ILLEGAL, selector, args, 0, 0);
  if (err.number !== 0) {
    clearFailedRun(session, err, [receiver]);
    throw gciFailure(err, `GCI error ${err.number} in ${selector}`);
  }
  return result;
}

function gciPerformFetchString(
  session: ActiveSession,
  receiver: bigint,
  selector: string,
  args: bigint[] = [],
): string {
  const { data, err } = session.GciTsPerformFetchBytes(receiver, selector, args, MAX_RESULT);
  if (err.number !== 0) {
    clearFailedRun(session, err, [receiver]);
    throw gciFailure(err, `GCI error ${err.number} in ${selector}`);
  }
  return data;
}

/**
 * The typed `expression` as a string on the server, ready for
 * `evaluateInContext:symbolList:`. `GciTsNewString` stores the UTF-8 bytes one
 * per character (`'Zürich'` arrives as `'ZÃ¼rich'`), so non-ASCII text is
 * built on the server instead; see {@link textExpression} for why not as Unicode.
 */
function newExpressionString(session: ActiveSession, expression: string): bigint {
  const { result, err } = isAscii(expression)
    ? session.GciTsNewString(expression)
    : session.GciTsExecute(
        textExpression(expression),
        OOP_CLASS_STRING,
        OOP_ILLEGAL,
        OOP_NIL,
        0,
        0,
      );
  if (err.number !== 0) {
    clearFailedRun(session, err);
    throw gciFailure(err, 'Cannot create expression string');
  }
  return result;
}

function oopToInt(session: ActiveSession, oop: bigint): number {
  return Number(session.oopToInteger(oop));
}

function intToOop(session: ActiveSession, n: number): bigint {
  const { result, err } = session.GciTsI64ToOop(BigInt(n));
  if (err.number !== 0) {
    throw new Error(explainGciError(err) || `GCI error ${err.number} in I64ToOop`);
  }
  return result;
}

function executeAndFetchString(session: ActiveSession, code: string): string {
  try {
    return session.executeAndFetchString(code);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logError(session.id, msg);
    throw e;
  }
}

// ── Frame info ──────────────────────────────────────────

/**
 * Smalltalk shared by the frame doits. Defines two blocks, each taking
 * `(fetchFrame, level, frameContents, depth)` — `fetchFrame` being a one-argument
 * block answering the contents of a level (or nil), so a caller that has already
 * read every frame can hand over an in-memory lookup instead of re-sending
 * `_frameContentsAt:`:
 *
 * - `homeFrameOf` — the frame contents of the nearest enclosing activation of a
 *   block frame's home method, or nil (not a block frame, or the home activation
 *   has already returned).
 * - `frameSelfOf` — the frame's `self` by the rules {@link getFrameInfo}
 *   documents: slot 8 when the kernel filled it (a plain frame, or a block that
 *   captured `self`), else the home activation's own `self`. It answers **nil**
 *   rather than falling back to slot 10, because slot 10 in a block frame is the
 *   ExecBlock and that is exactly the wrong answer; each caller decides what to
 *   do with nil. The variable panes fall back to slot 10 — a pane showing a
 *   frame is better off naming the object that is really there than showing
 *   nothing — while the eval bar refuses to bind `self` at all rather than
 *   evaluate against a receiver it would only be guessing at (see
 *   {@link getFrameEvalContext}).
 *
 * Four `value:` arguments is the GemStone ExecBlock maximum, so nothing more can
 * be passed in without wrapping the arguments in an Array.
 */
export const FRAME_SELF_SMALLTALK = `homeFrameOf := [:fetchFrame :aLvl :arr :depth | | res |
  (arr at: 7) ifNil: [nil] ifNotNil: [:home |
    aLvl + 1 to: depth do: [:j |
      res isNil ifTrue: [ | fj |
        fj := fetchFrame value: j.
        (fj notNil and: [(fj at: 1) == home]) ifTrue: [ res := fj ] ] ].
    res ] ].
frameSelfOf := [:fetchFrame :aLvl :arr :depth |
  (arr at: 8) ifNil: [
    (homeFrameOf value: fetchFrame value: aLvl value: arr value: depth)
      ifNil: [nil]
      ifNotNil: [:hArr | (hArr at: 8) ifNil: [hArr at: 10]]
  ] ifNotNil: [:s | s]].`;

export interface FrameInfo {
  methodOop: bigint;
  ipOffset: number;
  /**
   * The frame's `self` — what an expression typed at this frame must evaluate
   * against, and the object whose instVars the frame shows. In a *block* frame
   * this is the HOME method's receiver, not the ExecBlock that slot 10 of the
   * frame contents holds; see {@link getFrameInfo} for how it is recovered.
   * `OOP_NIL` for a doit frame, and for a block frame whose home activation has
   * already returned (see {@link selfIsUnavailable}).
   */
  selfOop: bigint;
  /**
   * True when this is a block frame whose `self` could NOT be recovered: the
   * block never captured `self` AND its home activation is no longer on the
   * stack. `selfOop` is then `OOP_NIL`, and only the block's own arguments and
   * shared temporaries can be resolved — callers should say so rather than
   * evaluate against a receiver that is wrong.
   */
  selfIsUnavailable: boolean;
  /**
   * Oop of the home (enclosing) method when this frame runs a block, `OOP_NIL`
   * otherwise — straight from slot 7, so it doubles as the "is this a block
   * frame?" test without a second round trip.
   */
  homeMethodOop: bigint;
  argAndTempNames: string[];
  argAndTempOops: bigint[];
}

export interface MethodInfo {
  className: string;
  selector: string;
}

export interface MethodBlockInfo {
  /** True when the frame's method is the compiled method of a block. */
  isBlock: boolean;
  /**
   * Oop of the home (enclosing) method. GsNMethod>>homeMethod returns self for
   * non-block methods, so this is always safe to use for naming. A block
   * method's own inClass/selector are NOT the displayable class/selector
   * (inClass returns the home method), so resolve names from this oop.
   */
  homeMethodOop: bigint;
}

export interface MethodUriInfo {
  dictName: string;
  className: string;
  isMeta: boolean;
  category: string;
  selector: string;
}

/**
 * Returns the number of stack frames in the suspended process.
 */
export function getStackDepth(session: ActiveSession, gsProcess: bigint): number {
  const oop = gciPerform(session, gsProcess, 'localStackDepth');
  return oopToInt(session, oop);
}

/**
 * Returns frame details at the given level (1-based, 1 = top).
 *
 * `GsProcess>>_frameContentsAt:` (the INSTANCE method — see the warning below)
 * returns an Array, per its own kernel comment:
 *   [1] method (GsNMethod)
 *   [2] ipOffset (SmallInteger)
 *   [3] frameOffset — always nil on Gs64 v3
 *   [4] varContext (a VariableContext, or nil before temps are allocated)
 *   [5] saveProtectedMode — always nil on v3
 *   [6] markerOrException — always nil on v3
 *   [7] homeMethod when [1] is a block's method, nil otherwise
 *   [8] self
 *   [9] argAndTempNames (Array of Symbols/Strings; unnamed eval-stack temps
 *       come through as `.t1`, `.t2`, … appended by the kernel)
 *   [10] receiver
 *   [11..] arg and temp values, positionally matching [9]
 *
 * **[8] and [10] are not the same thing in a block frame.** [10] is the frame's
 * literal receiver, which for a block activation is the *ExecBlock*; [8] is the
 * home method's receiver, which the kernel derives as `receiver selfValue`. The
 * compiler only copies `self` into a block that mentions it, so [8] is nil for a
 * block that never used `self` (the kernel comment says as much: "possibly nil in
 * a ComplexBlock"). We recover that case by walking out to the home activation —
 * one extra doit, and only for such a frame. Everything that means `self` (the
 * eval bar, the Variables pane, instVar reads and writes, browse/implement) must
 * use {@link FrameInfo.selfOop}, never slot 10.
 *
 * Beware the CLASS-side `GsProcess class >> _frameContentsAt:`, which reports the
 * *running* process: its own comment says slots 4, 8 and 9 are always nil there.
 * The debugger always holds a suspended process, so it uses the instance method
 * and gets real values — but a probe written in topaz against the live stack will
 * see nil `self` in every frame and look like a bug that isn't there.
 */
export function getFrameInfo(session: ActiveSession, gsProcess: bigint, level: number): FrameInfo {
  const levelOop = intToOop(session, level);
  const arrayOop = gciPerform(session, gsProcess, '_frameContentsAt:', [levelOop]);

  // Fetch the size of the returned array
  const { result: sizeRaw, err: sizeErr } = session.GciTsFetchSize(arrayOop);
  if (sizeErr.number !== 0) {
    throw new Error(sizeErr.message || `Cannot fetch array size`);
  }
  const size = Number(sizeRaw);

  // Fetch all OOPs from the array (1-based indexing in GemStone, 0-based in GciTsFetchOops)
  const { oops, err: fetchErr } = session.GciTsFetchOops(arrayOop, 1n, size);
  if (fetchErr.number !== 0) {
    throw new Error(fetchErr.message || `Cannot fetch frame contents`);
  }

  const methodOop = oops[0]; // [1] method
  const ipOffsetOop = oops[1]; // [2] ipOffset
  const homeMethodOop = oops[6] ?? OOP_NIL; // [7] homeMethod, nil unless a block frame
  const frameSelfOop = oops[7] ?? OOP_NIL; // [8] self
  const receiverOop = oops[9] ?? OOP_NIL; // [10] receiver (the ExecBlock in a block frame)
  const namesArrayOop = oops[8]; // [9] argAndTempNames (0-indexed: 8)

  // Slot 8 already IS the home receiver for a block that captured `self`, and
  // equals slot 10 for a plain method frame — so only a block frame that came
  // back with nil needs the walk out to its home activation.
  const isBlockFrame = homeMethodOop !== OOP_NIL;
  let selfOop = frameSelfOop;
  let selfIsUnavailable = false;
  if (selfOop === OOP_NIL && isBlockFrame) {
    selfOop = findHomeFrameSelf(session, gsProcess, level);
    selfIsUnavailable = selfOop === OOP_NIL;
  } else if (selfOop === OOP_NIL) {
    selfOop = receiverOop; // defensive: a frame the kernel left slot 8 empty on
  }

  const ipOffset = oopToInt(session, ipOffsetOop);

  // Fetch arg and temp names from the names array
  const argAndTempNames: string[] = [];
  if (namesArrayOop !== OOP_NIL) {
    const { result: namesSizeRaw } = session.GciTsFetchSize(namesArrayOop);
    const namesSize = Number(namesSizeRaw);
    if (namesSize > 0) {
      const { oops: nameOops } = session.GciTsFetchOops(namesArrayOop, 1n, namesSize);
      for (const nameOop of nameOops) {
        const name = gciPerformFetchString(session, nameOop, 'asString');
        argAndTempNames.push(name);
      }
    }
  }

  // Arg and temp values start at index 10 (0-indexed) = Smalltalk index 11
  const argAndTempOops = oops.slice(10);

  return {
    methodOop,
    ipOffset,
    selfOop,
    selfIsUnavailable,
    homeMethodOop,
    argAndTempNames,
    argAndTempOops,
  };
}

/**
 * Answers a block frame's `self` by walking OUT from `level` (towards older
 * frames) to the first activation of the block's home method, or `OOP_NIL` when
 * that activation is no longer on the stack — a block stored somewhere and
 * evaluated after its home method returned. Only called for a block frame whose
 * slot 8 came back nil; see {@link FRAME_SELF_SMALLTALK} for the rule itself.
 *
 * One doit rather than a `_frameContentsAt:` perform per level, because
 * `getFrameInfo` is itself called once per frame when the stack is listed and a
 * per-level walk would make that quadratic in GCI round trips.
 *
 * Nearest-activation-wins is a heuristic: under recursion, or when a block is
 * passed to another activation of its own home method, the innermost enclosing
 * activation is not provably the block's own. GemStone's frame contents expose
 * no link from the block frame back to its defining activation, so there is
 * nothing more exact to use — and for a block that mentions `self`, slot 8
 * already answered exactly and this never runs.
 */
function findHomeFrameSelf(session: ActiveSession, gsProcess: bigint, level: number): bigint {
  try {
    const oopString = executeAndFetchString(
      session,
      `| proc fetch arr homeFrameOf frameSelfOf |
proc := Object _objectForOop: ${gsProcess}.
fetch := [:j | [proc _frameContentsAt: j] on: Error do: [:e | nil]].
arr := fetch value: ${level}.
${FRAME_SELF_SMALLTALK}
(arr isNil
  ifTrue: [nil]
  ifFalse: [frameSelfOf value: fetch value: ${level} value: arr value: proc localStackDepth])
    asOop printString`,
    );
    return BigInt(oopString.trim());
  } catch {
    return OOP_NIL; // best-effort: caller degrades to block-locals-only
  }
}

/**
 * Returns class name and selector for a method OOP.
 */
export function getMethodInfo(session: ActiveSession, methodOop: bigint): MethodInfo {
  const classOop = gciPerform(session, methodOop, 'inClass');
  const className = gciPerformFetchString(session, classOop, 'name');
  const selector = gciPerformFetchString(session, methodOop, 'selector');
  return { className, selector };
}

/**
 * Reports whether a frame's method is a block method, plus the oop of its home
 * (enclosing) method. Used to render block frames as `[] in Class>>selector`,
 * mirroring GsNMethod>>printOn:. Resolve the displayed class/selector from
 * homeMethodOop, not the block method itself.
 */
export function getMethodBlockInfo(session: ActiveSession, methodOop: bigint): MethodBlockInfo {
  const isBlock = gciPerform(session, methodOop, 'isMethodForBlock') === OOP_TRUE;
  const homeMethodOop = gciPerform(session, methodOop, 'homeMethod');
  return { isBlock, homeMethodOop };
}

/**
 * Returns everything needed to construct a gemstone:// URI for a method.
 * Uses a single Smalltalk execution to minimise GCI round-trips.
 *
 * `dictName` is the defining class's home dictionary through the shared
 * `homeDictionaryNameExpr`, so it is the slot binding THAT class rather than the
 * last one holding its name — a shadowed name otherwise built a URI onto a
 * same-named class in another dictionary, which the source pane then opened and
 * offered to edit. '' when no slot binds it under its own name.
 *
 * Undefined for a doit's method, which has no class (`inClass` is nil): the
 * "Executed Code" frame of every workspace run. The query answers '' rather
 * than send `theNonMetaClass` to nil, which logged a GCI ERROR for every such
 * frame each time the debugger opened.
 */
export function getMethodUriInfo(
  session: ActiveSession,
  methodOop: bigint,
): MethodUriInfo | undefined {
  try {
    const code = `| method class baseClass dictName category |
method := Object _objectForOop: ${methodOop}.
class := method inClass.
class isNil ifTrue: [ '' ] ifFalse: [
  baseClass := class theNonMetaClass.
  dictName := ${homeDictionaryNameExpr('baseClass')}.
  category := (class categoryOfSelector: method selector environmentId: 0) ifNil: ['as yet unclassified'].
  dictName, (String with: Character tab),
    baseClass name, (String with: Character tab),
    (class isMeta ifTrue: ['class'] ifFalse: ['instance']), (String with: Character tab),
    category, (String with: Character tab),
    method selector asString ]`;

    const data = executeAndFetchString(session, code);

    const parts = data.split('\t');
    if (parts.length < 5) return undefined;
    return {
      dictName: parts[0],
      className: parts[1],
      isMeta: parts[2] === 'class',
      category: parts[3],
      selector: parts[4],
    };
  } catch {
    return undefined;
  }
}

/**
 * Returns the source code of a method.
 */
export function getMethodSource(session: ActiveSession, methodOop: bigint): string {
  return gciPerformFetchString(session, methodOop, 'sourceString');
}

/**
 * Where to add a method on a given object's class. `className` is the (non-meta)
 * class name; `isMeta` is true when the object IS a class (so a class-side
 * method is wanted). `dictName` is the dictionary that class lives in (for the
 * gemstone:// new-method URI); '' when the class isn't in the user's symbol
 * list. Mirrors the class-resolution tail of DnuInfo, but for an arbitrary
 * object (a debugger frame's receiver) rather than a doesNotUnderstand: send.
 */
export interface ClassHomeInfo {
  className: string;
  isMeta: boolean;
  dictName: string;
  /** True when this class ALREADY implements the selector (it's an edit target,
   *  and — if more specific than the chosen target — a shadowing implementation). */
  implementsSelector?: boolean;
}

/**
 * The receiver's full class chain — its class and every superclass along the
 * lookup chain — as candidate places to implement (override) `selector`. Ordered
 * most-specific first (the receiver's class), so callers can pre-select it. The
 * walk starts at `rcvr class`, so a class receiver gets its metaclass chain and
 * each row reports its own side (`cls isMeta`) — a class-side method lives on
 * the metaclass, and the chain crosses into `Class` and its superclasses, which
 * are instance-side. For each
 * class: its home dictionary (the symbol-list dictionary that binds the class
 * object under its own name, through the shared `homeDictionaryNameExpr`; ''
 * when nothing in the symbol list binds it, so not an editable target) and
 * whether it ALREADY implements `selector` (so the caller can open the existing
 * source instead of clobbering it with a stub, and warn about a subclass
 * implementation shadowing a superclass override). Returns [] on any failure so
 * callers degrade gracefully.
 */
export function getReceiverClassChain(
  session: ActiveSession,
  receiverOop: bigint,
  selector: string,
): ClassHomeInfo[] {
  try {
    // selector is a method selector (no quotes), but guard the quote anyway.
    const sel = selector.replace(/'/g, "''");
    const code = `| rcvr cls sel rows base nm dn impl |
rcvr := Object _objectForOop: ${receiverOop}.
cls := rcvr class.
sel := '${sel}' asSymbol.
rows := OrderedCollection new.
[ cls notNil ] whileTrue: [
  base := cls theNonMetaClass.
  nm := base name asString.
  dn := ${homeDictionaryNameExpr('base')}.
  impl := cls includesSelector: sel.
  rows add: nm, (String with: Character tab),
    (cls isMeta ifTrue: ['class'] ifFalse: ['instance']), (String with: Character tab),
    dn, (String with: Character tab), (impl ifTrue: ['1'] ifFalse: ['0']).
  cls := cls superclass ].
rows inject: '' into: [:acc :r | acc isEmpty ifTrue: [r] ifFalse: [acc, (String with: Character lf), r]]`;

    const data = executeAndFetchString(session, code);

    return data
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => {
        const parts = line.split('\t');
        return {
          className: parts[0],
          isMeta: parts[1] === 'class',
          dictName: parts[2] ?? '',
          implementsSelector: parts[3] === '1',
        };
      });
  } catch {
    return [];
  }
}

/** Where a frame's running method actually lives — for the "Browse" action. */
export interface BrowseTarget {
  /** The class (non-meta name) that DEFINES the running method (via method lookup
   *  on the receiver), which may be a superclass of the receiver's class. */
  className: string;
  /** True when the method is class-side (the receiver is a class). */
  isMeta: boolean;
  /** The defining class's home dictionary, '' when nothing in the user's symbol
   *  list binds the class under its own name. */
  dictName: string;
  /** The method's category in the defining class ('' when uncategorized). */
  category: string;
}

/**
 * Resolve where a frame's running `selector` is actually DEFINED — the class
 * method lookup finds for the receiver (the receiver's own class or a superclass
 * for an inherited method), so "Browse" lands on the source that is really
 * executing. Walks the receiver's class chain for the first class that
 * `includesSelector:` (the lookup result), then reports that class's home
 * dictionary (the shared `homeDictionaryNameExpr`: the symbol-list dictionary
 * that binds the class object under its own name) and the selector's method
 * category. The walk starts at `rcvr class`, so a class receiver walks its
 * METACLASS chain — a class-side method is not in its class's own method
 * dictionary, and starting at the class itself found no class-side frame
 * browsable at all — and `isMeta` comes from the definer, since that chain runs
 * on into `Class` and its instance-side superclasses. Returns undefined when the
 * selector can't be found anywhere in the chain or on any failure, so the caller
 * degrades to a clear message rather than opening a misleading browser.
 */
export function getBrowseTarget(
  session: ActiveSession,
  receiverOop: bigint,
  selector: string,
): BrowseTarget | undefined {
  try {
    const sel = selector.replace(/'/g, "''");
    const code = `| rcvr cls sel def base dn |
rcvr := Object _objectForOop: ${receiverOop}.
cls := rcvr class.
sel := '${sel}' asSymbol.
def := nil.
[ cls notNil and: [ def isNil ] ] whileTrue: [
  (cls includesSelector: sel) ifTrue: [ def := cls ].
  cls := cls superclass ].
def isNil ifTrue: [ '' ] ifFalse: [
  base := def theNonMetaClass.
  dn := ${homeDictionaryNameExpr('base')}.
  base name asString, (String with: Character tab),
    (def isMeta ifTrue: ['class'] ifFalse: ['instance']), (String with: Character tab),
    dn, (String with: Character tab),
    ((def categoryOfSelector: sel environmentId: 0) ifNil: ['']) ]`;

    const data = executeAndFetchString(session, code);

    if (data.length === 0) return undefined; // selector not found in the chain

    const parts = data.split('\t');
    return {
      className: parts[0],
      isMeta: parts[1] === 'class',
      dictName: parts[2] ?? '',
      category: parts[3] ?? '',
    };
  } catch {
    return undefined;
  }
}

/**
 * The pieces needed to create the method a `doesNotUnderstand:` is asking for.
 * `className` is the (non-meta) name of the class the method should be added to;
 * `isMeta` is true when the unknown message was sent to a *class* (so a
 * class-side method is wanted). `dictName` is that class's home dictionary via
 * the shared `homeDictionaryNameExpr` — resolved by identity, since this URI is
 * where a new method gets WRITTEN and a shadowed name must not send it to the
 * wrong class; '' when nothing in the symbol list binds it under its own name.
 * `selector` / `argCount` come straight from the failed send.
 */
export interface DnuInfo {
  className: string;
  isMeta: boolean;
  dictName: string;
  selector: string;
  argCount: number;
}

/**
 * If the suspended process is parked on a `doesNotUnderstand:` (a
 * MessageNotUnderstood), return what's needed to create the missing method;
 * otherwise undefined. Walks the process's frames top-down for the
 * `Object>>doesNotUnderstand: aMessageDescriptor` frame, then reads the receiver
 * and the descriptor (`aMessageDescriptor at: 1` is the selector, `at: 2` the
 * args — see Object>>doesNotUnderstand:). A class receiver means the missing
 * method is class-side.
 *
 * One Smalltalk round-trip (mirrors getMethodUriInfo's execute-and-split shape);
 * returns undefined on any failure so callers degrade to "no Create button".
 */
export function getDoesNotUnderstandInfo(
  session: ActiveSession,
  gsProcess: bigint,
): DnuInfo | undefined {
  try {
    // Walk all frames for the doesNotUnderstand:/_doesNotUnderstand:… machinery
    // (selectors containing 'doesNotUnderstand'). `dnuTop` is the `doesNotUnderstand:`
    // frame (it carries `aMessageDescriptor` — `at: 1` selector, `at: 2` args);
    // `dnuBot` is the deepest such frame, so `dnuBot + 1` is the sender frame that
    // made the failing send (the one to restart). A class receiver ⇒ class-side.
    const code = `| p depth dnuTop dnuBot |
p := Object _objectForOop: ${gsProcess}.
depth := p localStackDepth.
dnuTop := nil. dnuBot := nil.
1 to: depth do: [:i | | m sel |
  m := (p _frameContentsAt: i) at: 1.
  sel := m isNil ifTrue: [nil] ifFalse: [m selector].
  (sel notNil and: [ (sel asString indexOfSubCollection: 'doesNotUnderstand') > 0 ]) ifTrue: [
    dnuTop isNil ifTrue: [ dnuTop := i ].
    dnuBot := i ] ].
dnuTop isNil
  ifTrue: [ '' ]
  ifFalse: [ | arr rcvr descr sel base meta dn |
    arr := p _frameContentsAt: dnuTop.
    rcvr := arr at: 10.
    descr := arr at: 11.
    sel := descr at: 1.
    (rcvr isKindOf: Class)
      ifTrue: [ base := rcvr. meta := true ]
      ifFalse: [ base := rcvr class. meta := false ].
    dn := ${homeDictionaryNameExpr('base')}.
    base name asString, (String with: Character tab),
      (meta ifTrue: ['class'] ifFalse: ['instance']), (String with: Character tab),
      dn, (String with: Character tab),
      sel asString, (String with: Character tab),
      (descr at: 2) size printString ]`;

    const data = executeAndFetchString(session, code);
    if (data === '') return undefined; // not parked on a doesNotUnderstand:

    const parts = data.split('\t');
    if (parts.length < 5) return undefined;
    const argCount = parseInt(parts[4], 10);
    return {
      className: parts[0],
      isMeta: parts[1] === 'class',
      dictName: parts[2],
      selector: parts[3],
      argCount: Number.isNaN(argCount) ? 0 : argCount,
    };
  } catch {
    return undefined;
  }
}

/**
 * Maps an IP offset to a source line number.
 */
export function getLineForIp(session: ActiveSession, methodOop: bigint, ipOffset: number): number {
  const ipOop = intToOop(session, ipOffset);
  const lineOop = gciPerform(session, methodOop, '_lineNumberForIp:', [ipOop]);
  return oopToInt(session, lineOop);
}

/**
 * Returns a method's source offsets — GemStone `_sourceOffsets`, a 1-based array
 * where index i holds the source-string character offset of step point i. Mirrors
 * queries.getSourceOffsets but works straight from the method OOP, so it serves
 * executed-code (doit) frames, which have no class>>selector to look up. Returns
 * an empty array on any failure (best-effort; callers fall back to line-level).
 */
export function getSourceOffsetsForMethod(session: ActiveSession, methodOop: bigint): number[] {
  const arrayOop = gciPerform(session, methodOop, '_sourceOffsets');
  if (arrayOop === OOP_NIL) return [];
  const { result: sizeRaw, err: sizeErr } = session.GciTsFetchSize(arrayOop);
  if (sizeErr.number !== 0) return [];
  const size = Number(sizeRaw);
  if (size <= 0) return [];
  const { oops, err: fetchErr } = session.GciTsFetchOops(arrayOop, 1n, size);
  if (fetchErr.number !== 0) return [];
  return oops.map((oop) => oopToInt(session, oop));
}

/**
 * Set a step-point breakpoint on a method addressed by its OOP — for "Run to
 * Cursor" on an Executed Code (doit) frame, whose anonymous `GsNMethod` has no
 * class>>selector to resolve. `setBreakAtStepPoint:` is method-wide (it resolves
 * the step point to the owning block via `_meth_ip_ForStepPoint:`), so a break at
 * a user-code step point in a nested block halts when reached. Performed straight
 * on the method OOP — the same way `getSourceOffsetsForMethod` reads
 * `_sourceOffsets`.
 */
export function setBreakAtStepPointByOop(
  session: ActiveSession,
  methodOop: bigint,
  stepPoint: number,
): void {
  gciPerform(session, methodOop, 'setBreakAtStepPoint:', [intToOop(session, stepPoint)]);
}

/** Clear a step-point breakpoint set by OOP (see setBreakAtStepPointByOop). */
export function clearBreakAtStepPointByOop(
  session: ActiveSession,
  methodOop: bigint,
  stepPoint: number,
): void {
  gciPerform(session, methodOop, 'clearBreakAtStepPoint:', [intToOop(session, stepPoint)]);
}

/**
 * Returns the step point for the frame at the given level (1-based, 1 = top),
 * or undefined when the frame has no step point. Uses GsProcess>>_stepPointAt:,
 * the same primitive the topaz debugger uses — it accounts for native-stack
 * and async-callee frames, which a raw ipOffset→stepPoint mapping would not.
 */
export function getStepPoint(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
): number | undefined {
  const levelOop = intToOop(session, level);
  const resultOop = gciPerform(session, gsProcess, '_stepPointAt:', [levelOop]);
  if (resultOop === OOP_NIL) return undefined;
  return oopToInt(session, resultOop);
}

// ── Variables ───────────────────────────────────────────

/**
 * An object's print, up to `maxChars` characters, and whether it was cut. It is
 * built by {@link cappedPrintExpr}, so a huge print stops at the cap rather than
 * being built whole.
 *
 * A print is cut when it runs past the cap, or when GemStone's own collection
 * limit stops it first, which ends it in `...` or `...)`.
 */
export function fetchPrintString(
  session: ActiveSession,
  oop: bigint,
  maxChars: number,
): { value: string; truncated: boolean } {
  try {
    const raw = executeFetchStringWithLimit(
      session,
      'printString',
      `${cappedPrintExpr(`(Object _objectForOop: ${oop})`, maxChars)} encodeAsUTF8`,
      // UTF-8 takes up to 4 bytes a character; the margin covers a full stream's
      // ellipsis and a collection's overshoot of the cap.
      (maxChars + 64) * 4,
    );
    const truncated = raw.length > maxChars || /\.\.\.\s*\)?\s*$/.test(raw);
    return { value: raw.slice(0, maxChars), truncated };
  } catch (e) {
    return { value: `<error: ${e instanceof Error ? e.message : String(e)}>`, truncated: false };
  }
}

/** The most characters of an object's printString that {@link fetchFullPrintString} fetches. */
export const FULL_PRINT_STRING_MAX_CHARS = 1_000_000;

/** An object's printString, up to a cap. */
export interface FullPrintString {
  text: string;
  /** The cap that cut the text short, or 0 when it is whole. */
  cutShortAt: number;
}

/** Why {@link fetchFullPrintString} has no print to show. */
export interface FullPrintStringFailure {
  error: string;
}

/**
 * Smalltalk that prints the object at `oop` into a `PrintStream` limited to
 * `maxChars`, answering `T` or `F` (cut short or not) followed by the text.
 *
 * `printString` caps far lower: 700 characters for a collection on 3.7.4.1 and
 * later, 100,000 for anything else. On those versions `printOn:` into a plain
 * `WriteStream` has no cap at all, so an object of any size would be built in
 * the gem and fetched. 3.6.2's collections still stop at about 700 characters
 * here: that limit is inside their `printOn:`, so no stream can get past it.
 *
 * The stream is one character larger than the cap because a `PrintStream`
 * reports `isFull` once it holds `maxSize` characters, on 3.6.2 and 3.7.x alike.
 * A print of exactly `maxChars` therefore still reads as whole. A full stream's
 * text ends in GemStone's own ellipsis (`...` on 3.7.x, `. . .` on 3.6.2), and a
 * collection can overshoot by the few characters of the element it was writing.
 * Once full, the stream also stops the print itself: on 3.7.5 a 32 MB collection
 * print took 2.3 s uncapped and 92 ms at a 1,000,000 cap.
 *
 * Unlike {@link cappedPrintExpr} it always prints through `printOn:`, even for a
 * class that overrides `printString`: Collection's `printString` stops at 700
 * characters on 3.7.4.1 and later, and this is the print that shows more.
 */
export function fullPrintStringCode(oop: bigint, maxChars: number): string {
  return `| ws |
ws := PrintStream printingOn: String new maxSize: ${maxChars + 1}.
(Object _objectForOop: ${oop}) printOn: ws.
(ws isFull ifTrue: ['T'] ifFalse: ['F']) , ws _collection`;
}

/** Split {@link fullPrintStringCode}'s answer, for the same `maxChars`, into the text and where it was cut. */
export function parseFullPrintString(raw: string, maxChars: number): FullPrintString {
  return { text: raw.slice(1), cutShortAt: raw.startsWith('T') ? maxChars : 0 };
}

/**
 * An object's printString up to `maxChars`, for an inspector's full-text view,
 * fetched without blocking the extension host while the gem builds it.
 * Reading the result back still blocks, which is why it is capped.
 *
 * Never rejects: a failure, a busy session or a Cancel answers the reason as a
 * {@link FullPrintStringFailure}, kept apart from a print so an inspector can
 * keep what it was showing and let the user try again.
 */
export async function fetchFullPrintString(
  session: ActiveSession,
  oop: bigint,
  maxChars: number = FULL_PRINT_STRING_MAX_CHARS,
): Promise<FullPrintString | FullPrintStringFailure> {
  try {
    const raw = await executeFetchStringAsync(
      session,
      fullPrintStringCode(oop, maxChars),
      'GemStone: Printing the object…',
    );
    return parseFullPrintString(raw, maxChars);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** An object's print, up to `maxChars` characters; see {@link fetchPrintString}. */
export function getObjectPrintString(
  session: ActiveSession,
  oop: bigint,
  maxChars: number = 1024,
): string {
  return fetchPrintString(session, oop, maxChars).value;
}

/** One variable row of a whole-stack dump (#10/#11): which frame, which group. */
export interface StackDumpRow {
  /** Server frame level (1 = top) the row belongs to. */
  serverLevel: number;
  /** Variable group: matches the Variables-pane grouping. */
  group: 'receiver' | 'instvars' | 'argtemps' | 'stacktemps';
  name: string;
  /** printString (truncated server-side), already un-escaped. */
  value: string;
  /** The object's OOP as a decimal string. */
  oop: string;
}

/**
 * Parse the tab/newline payload produced by fetchStackDump's doit into rows.
 * One record per line; fields are `level <tab> group <tab> name <tab> value <tab>
 * oop`. `name`/`value` are escaped (the only fields that can contain delimiters),
 * so splitting on raw tab/newline is unambiguous. Exported for unit testing.
 */
export function parseStackDump(data: string): StackDumpRow[] {
  const rows: StackDumpRow[] = [];
  for (const f of splitDumpRows(data, 5)) {
    const serverLevel = parseInt(f[0], 10);
    if (Number.isNaN(serverLevel)) continue;
    rows.push({
      serverLevel,
      group: f[1] as StackDumpRow['group'],
      name: unescapeDumpField(f[2]),
      value: unescapeDumpField(f[3]),
      oop: f[4],
    });
  }
  return rows;
}

/**
 * Fetch EVERY frame's variables (receiver, instVars, args/temps) for the whole
 * suspended process in ONE round trip — for the Copy Stack / Dump Stack detail
 * (#10/#11). A single server doit walks the stack and streams a tab/newline
 * payload (printStrings escaped + capped) which we parse client-side; this
 * replaces the old one-`fetchVariables`-call-per-frame approach (F×(1+vars) GCI
 * round trips → 1). Mirrors the Variables pane's grouping so Copy/Dump match it.
 *
 * Best-effort: a frame the server can't introspect contributes no rows; a failed
 * fetch returns [] (the dump then shows headings without variables).
 */
export function fetchStackDump(session: ActiveSession, gsProcess: bigint): StackDumpRow[] {
  try {
    return parseStackDump(executeAndFetchString(session, stackDumpCode(gsProcess)));
  } catch {
    return [];
  }
}

/** The doit behind {@link fetchStackDump}, for {@link parseStackDump} to read. `throughLevel`
 *  stops it at that frame, and `maxFieldChars` caps each value sooner. */
export function stackDumpCode(
  gsProcess: bigint,
  { throughLevel, maxFieldChars }: { throughLevel?: number; maxFieldChars?: number } = {},
): string {
  // self of each row is built server-side; names/printStrings are escaped (\\ \t
  // \n \r) so the tab/newline framing is safe, and printStrings are capped so one
  // huge object can't blow the payload. `_frameContentsAt:` layout matches
  // getFrameInfo: [7]=homeMethod-if-block, [8]=self, [9]=argAndTempNames,
  // [10]=receiver, [10+i]=ith arg/temp value.
  // `row` writes one record: level, group, escaped name, escaped printString,
  // and oop — a 4-arg block (GemStone ExecBlocks cap at 4 value: args, so it
  // takes the object and derives printString+oop rather than passing 5 fields).
  // Frame-contents indexing (at:9 names, at:10 receiver, at:10+i values) matches
  // the kernel's own GsProcess>>stackReportToLevel:… so it's correct on a
  // suspended process (it is NOT indexable on the running process).
  // Every frame's contents are read ONCE into `frames` up front: resolving a
  // block frame's `self` walks out to its home activation, and re-sending
  // `_frameContentsAt:` inside that walk would make the whole dump quadratic.
  return `| proc out ${DUMP_PAYLOAD_TEMPS} row depth frames homeFrameOf frameSelfOf |
proc := Object _objectForOop: ${gsProcess}.
out := WriteStream on: String new.
${dumpPayloadPrelude(maxFieldChars)}row := [:lvl :grp :nm :obj |
  out nextPutAll: lvl printString; nextPutAll: tab;
      nextPutAll: grp; nextPutAll: tab;
      nextPutAll: (esc value: nm); nextPutAll: tab;
      nextPutAll: (psOf value: obj); nextPutAll: tab;
      nextPutAll: obj asOop printString; nextPut: Character lf].
depth := proc localStackDepth.
frames := Array new: depth.
1 to: depth do: [:lvl |
  frames at: lvl put: ([proc _frameContentsAt: lvl] on: Error do: [:e | nil]) ].
${FRAME_SELF_SMALLTALK}
1 to: ${throughLevel === undefined ? 'depth' : `(depth min: ${throughLevel})`} do: [:lvl |
  [ | arr slf names |
    arr := frames at: lvl.
    slf := (frameSelfOf value: [:j | frames at: j] value: lvl value: arr value: depth)
      ifNil: [arr at: 10].
    names := arr at: 9.
    row value: lvl value: 'receiver' value: 'self' value: slf.
    [ slf class allInstVarNames keysAndValuesDo: [:i :nm |
        row value: lvl value: 'instvars' value: nm asString value: (slf instVarAt: i) ]
    ] on: Error do: [:e | ].
    names isNil ifFalse: [
      1 to: names size do: [:i | | nm |
        nm := (names at: i) asString.
        (nm beginsWith: '__vsc') ifFalse: [
          row value: lvl
              value: ((nm beginsWith: '.') ifTrue: ['stacktemps'] ifFalse: ['argtemps'])
              value: nm value: (arr at: 10 + i) ] ] ]
  ] on: Error do: [:e | ] ].
out contents`;
}

/** One variable of a single frame (receiver / instVar / arg-temp / stack-temp). */
export interface FrameVarRow {
  /**
   * `homeargtemps` is the enclosing method's arguments and temporaries, present
   * only on a block frame and only for names the block does not have of its own.
   */
  group: 'receiver' | 'instvars' | 'argtemps' | 'homeargtemps' | 'stacktemps';
  name: string;
  /** printString (escaped server-side then un-escaped here, capped). */
  value: string;
  /** The object's OOP as a decimal string. */
  oop: string;
  /**
   * 1-based write index for an editable slot: instVar index (`instVarAt:put:`) or
   * arg/temp index into the frame's `argAndTempNames` (`_frameAt:tempAt:put:`).
   * 0 for the receiver, the stack temps and the enclosing method's names (not
   * editable) — see {@link fetchFrameVariables} for why a home name cannot carry
   * a write index resolved at this level.
   */
  index: number;
}

/**
 * Parse the tab/newline payload from `fetchFrameVariables`'s doit: one record per
 * line, fields `group <tab> name <tab> value <tab> oop <tab> index`. Exported for
 * unit testing.
 */
export function parseFrameVars(data: string): FrameVarRow[] {
  const rows: FrameVarRow[] = [];
  for (const f of splitDumpRows(data, 5)) {
    rows.push({
      group: f[0] as FrameVarRow['group'],
      name: unescapeDumpField(f[1]),
      value: unescapeDumpField(f[2]),
      oop: f[3],
      index: parseInt(f[4], 10) || 0,
    });
  }
  return rows;
}

/**
 * Fetch ALL of one frame's variables — self, instVars, args/temps — in ONE
 * round trip (a single server doit streams an escaped tab/newline payload),
 * replacing the old per-variable approach (1 getFrameInfo + getInstVarNames +
 * getNamedInstVarOops + N getObjectPrintString → 1 call). Mirrors fetchStackDump
 * but for a single level and additionally emits each editable slot's write index.
 * Best-effort: a frame the server can't introspect returns []. The `row` block
 * takes 4 args (GemStone ExecBlocks cap value: at 4): group, name, object, index.
 *
 * The `receiver` row and the instVars under it are the frame's **self**, not slot
 * 10 — in a block frame those differ, and self (the home method's receiver, with
 * the home object's instance variables) is what the pane is for. See
 * {@link FRAME_SELF_SMALLTALK}.
 *
 * On a block frame the enclosing method's arguments and temporaries come back
 * too, as a separate `homeargtemps` group, so the pane lists everything the eval
 * bar can resolve there ({@link getFrameEvalContext} binds the same names) — a
 * name you can type is a name you can see. Only names the block does not already
 * have of its own are emitted: a temp the block shares with its home is one slot,
 * and listing it twice would suggest two.
 *
 * Those rows are NOT editable, and carry index 0 for that reason. `index` is an
 * offset into THIS frame's `argAndTempNames`, which is what
 * `_frameAt:tempAt:put:` at this level applies it to; a home name's offset
 * belongs to the home frame and would land on the wrong slot. Editing them is
 * done from the home activation's own row in the stack.
 *
 * The name filters test with `beginsWith:`. GemStone has no `String>>startsWith:`
 * on 3.6.2 or 3.7.5 — sending it raises a MessageNotUnderstood on the FIRST name,
 * the enclosing `on: Error do: []` swallows it, and the payload ends after the
 * instVars with every argument and temporary silently missing.
 */
export function fetchFrameVariables(
  session: ActiveSession,
  gsProcess: bigint,
  serverLevel: number,
): FrameVarRow[] {
  try {
    return parseFrameVars(
      executeAndFetchString(session, frameVariablesCode(gsProcess, serverLevel)),
    );
  } catch {
    return [];
  }
}

/** The doit behind {@link fetchFrameVariables}, for {@link parseFrameVars} to read. */
export function frameVariablesCode(gsProcess: bigint, serverLevel: number): string {
  return `| proc out ${DUMP_PAYLOAD_TEMPS} row arr slf names depth hArr hNames homeFrameOf frameSelfOf |
proc := Object _objectForOop: ${gsProcess}.
out := WriteStream on: String new.
${dumpPayloadPrelude()}row := [:grp :nm :obj :idx |
  out nextPutAll: grp; nextPutAll: tab;
      nextPutAll: (esc value: nm); nextPutAll: tab;
      nextPutAll: (psOf value: obj); nextPutAll: tab;
      nextPutAll: obj asOop printString; nextPutAll: tab;
      nextPutAll: idx printString; nextPut: Character lf].
${FRAME_SELF_SMALLTALK}
[ depth := proc localStackDepth.
  arr := proc _frameContentsAt: ${serverLevel}.
  slf := (frameSelfOf
    value: [:j | [proc _frameContentsAt: j] on: Error do: [:e | nil]]
    value: ${serverLevel}
    value: arr
    value: depth) ifNil: [arr at: 10].
  hArr := homeFrameOf
    value: [:j | [proc _frameContentsAt: j] on: Error do: [:e | nil]]
    value: ${serverLevel}
    value: arr
    value: depth.
  names := arr at: 9.
  row value: 'receiver' value: 'self' value: slf value: 0.
  [ slf class allInstVarNames keysAndValuesDo: [:i :nm |
      row value: 'instvars' value: nm asString value: (slf instVarAt: i) value: i ]
  ] on: Error do: [:e | ].
  names isNil ifFalse: [
    1 to: names size do: [:i | | nm |
      nm := (names at: i) asString.
      (nm beginsWith: '__vsc') ifFalse: [
        row value: ((nm beginsWith: '.') ifTrue: ['stacktemps'] ifFalse: ['argtemps'])
            value: nm value: (arr at: 10 + i) value: i ] ] ].
  hNames := hArr isNil ifTrue: [nil] ifFalse: [hArr at: 9].
  hNames isNil ifFalse: [
    1 to: hNames size do: [:i | | nm |
      nm := (hNames at: i) asString.
      ((nm beginsWith: '.')
        or: [(nm beginsWith: '__vsc') or: [nm size = 4 and: [nm beginsWith: 'self']]]) ifFalse: [
        (names notNil and: [(names detect: [:n | n asString = nm] ifNone: [nil]) notNil]) ifFalse: [
          (10 + i) <= hArr size ifTrue: [
            row value: 'homeargtemps' value: nm value: (hArr at: 10 + i) value: 0 ] ] ] ] ]
] on: Error do: [:e | ].
out contents`;
}

/**
 * Returns the class name of an object.
 */
export function getObjectClassName(session: ActiveSession, oop: bigint): string {
  try {
    const classOop = gciPerform(session, oop, 'class');
    return gciPerformFetchString(session, classOop, 'name');
  } catch {
    return '<Unknown>';
  }
}

/**
 * Returns true if the OOP is a special (immediate) value — SmallInteger, Character, etc.
 */
export function isSpecialOop(session: ActiveSession, oop: bigint): boolean {
  return session.GciTsOopIsSpecial(oop);
}

/**
 * Returns named instvar names for an object's class.
 */
export function getInstVarNames(session: ActiveSession, oop: bigint): string[] {
  const classOop = gciPerform(session, oop, 'class');
  const namesArrayOop = gciPerform(session, classOop, 'allInstVarNames');
  const { result: sizeRaw } = session.GciTsFetchSize(namesArrayOop);
  const size = Number(sizeRaw);
  const names: string[] = [];
  if (size > 0) {
    const { oops } = session.GciTsFetchOops(namesArrayOop, 1n, size);
    for (const nameOop of oops) {
      names.push(gciPerformFetchString(session, nameOop, 'asString'));
    }
  }
  return names;
}

/**
 * Fetches OOPs of named instance variables.
 *
 * Uses absolute GciTsFetchOops rather than GciTsFetchNamedOops (which does not
 * exist in GemStone 3.6.2). Named instance variables are the first slots of an
 * object, so the absolute 1-based index of named var N is simply N.
 */
export function getNamedInstVarOops(session: ActiveSession, oop: bigint, count: number): bigint[] {
  if (count <= 0) return [];
  const { oops, err } = session.GciTsFetchOops(oop, 1n, count);
  if (err.number !== 0) return [];
  return oops;
}

/**
 * Returns the varying (indexed) size of an object.
 */
export function getIndexedSize(session: ActiveSession, oop: bigint): number {
  const { result, err } = session.GciTsFetchVaryingSize(oop);
  if (err.number !== 0) return 0;
  return Number(result);
}

/**
 * Fetches OOPs of varying (indexed) elements. `startIndex` is 1-based within
 * the varying region.
 *
 * Uses absolute GciTsFetchOops rather than GciTsFetchVaryingOops (which does
 * not exist in GemStone 3.6.2). Varying elements follow the named instance
 * variables, so varying element `startIndex` is at absolute index
 * namedSize + startIndex.
 */
export function getIndexedOops(
  session: ActiveSession,
  oop: bigint,
  startIndex: number,
  count: number,
): bigint[] {
  if (count <= 0) return [];
  const { info, err: infoErr } = session.GciTsFetchObjInfo(oop, false, 0);
  if (infoErr.number !== 0) return [];
  const { oops, err } = session.GciTsFetchOops(oop, BigInt(info.namedSize + startIndex), count);
  if (err.number !== 0) return [];
  return oops;
}

// ── Stepping ────────────────────────────────────────────

/**
 * Outcome of a step/continue. `completed` means the process ran to completion
 * (not stopped at another step point/error); when it does, `resultOop` is the
 * process's result — for a wrapped doit, the user code's value — which the
 * caller can display (e.g. a halted Display It that the user resumes).
 */
export interface StepResult {
  completed: boolean;
  resultOop?: bigint;
  errorMessage?: string;
  errorContext?: bigint;
  /** GemStone error number when the op stopped on an error (0/undefined otherwise). */
  errorNumber?: number;
}

/** A GCI call's answer as a {@link StepResult}, an error said in plain words. */
export function stepResultOf({ result, err }: { result: bigint; err: GciError }): StepResult {
  if (err.number === 0) return { completed: true, resultOop: result };
  return {
    completed: false,
    errorMessage: explainGciError(err) || `GemStone error ${err.number}`,
    errorContext: toBigInt(err.context ?? 0n),
    errorNumber: err.number,
  };
}

// ── Interpreted execution for stepping ───────────────────────────────────────
//
// GemStone cannot single-step or set breakpoints in NATIVE code (error 6014):
// a `halt`/error parks execution in native signal machinery that can't be
// stepped while the gem runs native code (GemNativeCodeEnabled, on by default
// where supported). A process must START interpreted to be steppable, so every
// execution that may end up in the debugger passes GCI_PERFORM_FLAG_INTERPRETED
// (see codeExecutor), and the step/continue performs below carry it too so
// resumed execution stays interpreted. This replaces the previous scheme of
// toggling a breakpoint on a benign kernel method (topaz-style), which relied
// on session-global state and on that method existing in every stone version.

const STEP_FLAGS = GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED;

/**
 * Sends a step message (e.g. gciStepOverFromLevel:) to the GsProcess
 * via blocking GciTsPerform. The step message both configures and
 * executes the step — it blocks until the process stops at the next
 * step point, breakpoint, or error.
 */
function performStep(
  session: ActiveSession,
  gsProcess: bigint,
  selector: string,
  args: bigint[],
): StepResult {
  const { result, err } = session.GciTsPerform(
    gsProcess,
    OOP_ILLEGAL,
    selector,
    args,
    STEP_FLAGS,
    0,
  );
  // gciStep…FromLevel: returns the completion result when the process finishes.
  return stepResultOf({ result, err });
}

export function stepOver(session: ActiveSession, gsProcess: bigint, level: number): StepResult {
  const levelOop = intToOop(session, level);
  logInfo(`[Session ${session.id}] Debug: stepOver from level ${level}`);
  return performStep(session, gsProcess, 'gciStepOverFromLevel:', [levelOop]);
}

export function stepInto(session: ActiveSession, gsProcess: bigint, level: number): StepResult {
  const levelOop = intToOop(session, level);
  logInfo(`[Session ${session.id}] Debug: stepInto from level ${level}`);
  return performStep(session, gsProcess, 'gciStepIntoFromLevel:', [levelOop]);
}

export function stepOut(session: ActiveSession, gsProcess: bigint, level: number): StepResult {
  const levelOop = intToOop(session, level);
  logInfo(`[Session ${session.id}] Debug: stepThru from level ${level}`);
  return performStep(session, gsProcess, 'gciStepThruFromLevel:', [levelOop]);
}

// ── Non-blocking step variants ──────────────────────────
//
// Same step messages as performStep, but issued via GciTsNbPerform and polled to
// completion off the main thread (see nbRunner.ts) so a slow step — crawling
// hidden machinery, or stepping a method that loops — never freezes the whole
// extension host, and can be cancelled. Used by the webview debugger; the DAP
// session keeps the simpler blocking variants (intentionally left alone).

/**
 * Issue a step message non-blocking and resolve with its StepResult. A halt /
 * breakpoint / error stopping the process is a normal outcome (completed=false
 * with errorMessage), NOT a thrown error — only an outright GCI failure rejects.
 *
 * The level's OOP is made inside the start, like every GCI call here, so none
 * is made before runNbCall knows the session is free (see whenSessionFree).
 */
function performStepNb(
  session: ActiveSession,
  gsProcess: bigint,
  selector: string,
  level: number,
  opts: NbRunOptions,
): Promise<StepResult> {
  return runNbCall(
    session,
    () =>
      session.GciTsNbPerform(
        gsProcess,
        OOP_ILLEGAL,
        selector,
        [intToOop(session, level)],
        STEP_FLAGS,
        0,
      ),
    () => {
      return stepResultOf(session.GciTsNbResult());
    },
    // No `disposableProcess`: a break here stops the process the debugger
    // is showing, and clearing it would unwind the stack the panel still offers
    // to step. The step's caller resumes or terminates it instead.
    opts,
  );
}

export async function stepOverNb(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
  opts: NbRunOptions = {},
): Promise<StepResult> {
  logInfo(`[Session ${session.id}] Debug: stepOver (nb) from level ${level}`);
  return await performStepNb(session, gsProcess, 'gciStepOverFromLevel:', level, {
    title: 'GemStone: stepping over…',
    ...opts,
  });
}

export async function stepIntoNb(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
  opts: NbRunOptions = {},
): Promise<StepResult> {
  logInfo(`[Session ${session.id}] Debug: stepInto (nb) from level ${level}`);
  return await performStepNb(session, gsProcess, 'gciStepIntoFromLevel:', level, {
    title: 'GemStone: stepping into…',
    ...opts,
  });
}

export async function stepThruNb(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
  opts: NbRunOptions = {},
): Promise<StepResult> {
  logInfo(`[Session ${session.id}] Debug: stepThru (nb) from level ${level}`);
  return await performStepNb(session, gsProcess, 'gciStepThruFromLevel:', level, {
    title: 'GemStone: stepping through…',
    ...opts,
  });
}

// ── Continue / Terminate ────────────────────────────────

/**
 * Continues execution of a suspended process. This is blocking in GCI,
 * so we use it synchronously (the caller should handle UI responsiveness).
 *
 * Returns true if execution completed normally, false if it hit another error.
 */
export function continueExecution(session: ActiveSession, gsProcess: bigint): StepResult {
  logInfo(`[Session ${session.id}] Debug: continue`);
  // replaceTopOfStack = OOP_ILLEGAL means "resume as-is, don't touch the top
  // frame's evaluation stack". Per the GciTsContinueWith contract that is also
  // the right value for a normal halt: when the top frame is AbstractException
  // >>signal it auto-replaces TOS with nil (same as AbstractException>>resume).
  //
  // We previously passed OOP_NIL, which *forces* TOS := nil. That happens to be
  // harmless for a halt (top frame is a signal frame), but after an edit-and-
  // continue / restart-frame `trimStackToLevel:` the top frame is a method reset
  // to its FIRST instruction with a fresh, empty evaluation stack — clobbering
  // its TOS with nil corrupts the frame, so continuing it never returns (the gem
  // hangs). OOP_ILLEGAL handles both cases correctly.
  const { result, err } = session.GciTsContinueWith(gsProcess, OOP_ILLEGAL, null, STEP_FLAGS);
  // On normal completion GciTsContinueWith returns the process's result oop.
  return stepResultOf({ result, err });
}

/**
 * Clears the stack of a suspended process (aborts it), in the background: see
 * {@link clearInBackground}, which `then` and `opts` are handed to.
 */
export function clearStack(
  session: ActiveSession,
  gsProcess: bigint,
  then?: () => void,
  opts?: ClearOptions,
): Promise<void> {
  logInfo(`[Session ${session.id}] Debug: clearStack`);
  return clearInBackground(session, gsProcess, then, [], opts);
}

/**
 * Trims the stack to just below the given level (for restart frame / edit-and-continue).
 */
export function trimStackToLevel(session: ActiveSession, gsProcess: bigint, level: number): void {
  const levelOop = intToOop(session, level);
  logInfo(`[Session ${session.id}] Debug: trimStackToLevel ${level}`);
  gciPerform(session, gsProcess, 'trimStackToLevel:', [levelOop]);
}

/**
 * Non-blocking trimStackToLevel: (restart-frame / edit-and-continue). The public
 * `trimStackToLevel:` evaluates unwind/ensure: blocks with an INFINITE timeout,
 * so a hung unwind block would freeze the host on the blocking path — running it
 * non-blocking (and cancellable) avoids that. Flags 0, matching the blocking
 * variant (no debug-stop during the trim's unwind).
 */
export async function trimStackToLevelNb(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
  opts: NbRunOptions = {},
): Promise<void> {
  logInfo(`[Session ${session.id}] Debug: trimStackToLevel (nb) ${level}`);
  return await runNbCall(
    session,
    // The level's OOP is made inside the start; see performStepNb.
    () =>
      session.GciTsNbPerform(
        gsProcess,
        OOP_ILLEGAL,
        'trimStackToLevel:',
        [intToOop(session, level)],
        0,
        0,
      ),
    () => {
      const { err } = session.GciTsNbResult();
      if (err.number !== 0) {
        throw new Error(
          explainGciError(err) || `GemStone error ${err.number} in trimStackToLevel:`,
        );
      }
    },
    // No `disposableProcess`, for the reason in performStepNb: the trim runs in
    // the process the debugger is showing.
    { title: 'GemStone: restarting frame…', ...opts },
  );
}

// ── Evaluate ────────────────────────────────────────────

/**
 * Evaluates an expression in the context of a stack frame and returns the
 * printString of the result.
 *
 * `self` is always bound to the frame's `self` — {@link FrameInfo.selfOop}, the
 * HOME method's receiver in a block frame, never the ExecBlock — via
 * `String>>evaluateInContext:symbolList:`, so instance variables, class
 * variables and globals resolve through it exactly as they do in a plain method
 * frame. The frame's named arguments/temps are bound alongside: a transient
 * `SymbolDictionary` mapping each name → its current value is prepended to the
 * user's symbol list so a bare identifier like `amount` resolves to the frame's
 * temp. The dictionary shadows globals, while globals still resolve through the
 * appended user list.
 *
 * In a block frame the home method's own arguments and temporaries are bound
 * too, UNDER the block's — so `coll` and `tag` from the enclosing method resolve
 * even though the block never copied them, while a block argument named the same
 * as a home temp still wins, matching Smalltalk's own scoping. The home bindings
 * are read from the home activation on the stack, so they are the live values.
 *
 * Limitation: temps are bound for *reads* only — assigning to a temp in the
 * eval bar writes the transient dictionary, not the live frame.
 *
 * Limitation: for a block frame whose home activation has already returned
 * ({@link FrameInfo.selfIsUnavailable}), nothing beyond the block's own
 * arguments and shared temporaries can be bound — `self` evaluates as nil rather
 * than against a receiver we would be guessing at, and a failure that follows
 * says so (see {@link withSelfUnavailableNote}).
 *
 * Throws when the frame's contents cannot be read at all, which is a different
 * thing from the frame having no `self`: there is then nothing to evaluate
 * against, and doing it anyway would answer as confidently as a real evaluation.
 * See {@link getFrameEvalContext}.
 *
 * (The earlier `_framePerform:withArgs:onLevel:` primitive does NOT exist on
 * GemStone 3.7.x — and it performed a *selector*, not an expression, so it
 * raised a NameError trying to intern the source as a Symbol.)
 */
export function evaluateInFrame(
  session: ActiveSession,
  gsProcess: bigint,
  expression: string,
  level: number,
): string {
  return getObjectPrintString(session, evaluateInFrameToOop(session, gsProcess, expression, level));
}

/**
 * Like {@link evaluateInFrame} but returns the result *OOP* rather than its
 * printString. Used by the Variables-pane editor (T1) to evaluate the typed
 * expression in the frame, then write the resulting object back into the frame
 * temp / instVar. A compile or runtime error surfaces as a thrown GCI error
 * (same as the eval bar), so the caller can keep the editor open on failure.
 */
/**
 * Non-blocking sibling of {@link evaluateInFrame}: evaluate `expression` in the
 * frame and resolve with the result's printString, issued via GciTsNbPerform and
 * polled off the main thread. The eval-bar uses this so a long/looping/runaway
 * expression neither freezes the panel nor blocks the host — and can be cancelled
 * (see {@link NbRunOptions.onStart}). The frame setup (receiver, symbol list,
 * expression string) is still blocking, but cheap; only the evaluation itself —
 * the part that can run away — is non-blocking.
 */
export async function evaluateInFrameNb(
  session: ActiveSession,
  gsProcess: bigint,
  expression: string,
  level: number,
  opts: NbRunOptions = {},
): Promise<string> {
  const selector = 'evaluateInContext:symbolList:';
  let selfIsUnavailable = false;

  return await runNbCall(
    session,
    // The frame setup is GCI calls too, so it goes inside the start, which
    // runNbCall makes only once the session is free; see whenSessionFree.
    () => {
      const context = getFrameEvalContext(session, gsProcess, level);
      selfIsUnavailable = context.selfIsUnavailable;

      const exprOop = newExpressionString(session, expression);

      const symbolListOop =
        buildFrameSymbolList(session, context.names, context.oops) ?? sessionSymbolListOop(session);
      return session.GciTsNbPerform(
        exprOop,
        OOP_ILLEGAL,
        selector,
        [context.selfOop, symbolListOop],
        0,
        0,
      );
    },
    async () => {
      const { result, err } = session.GciTsNbResult();
      if (err.number !== 0) {
        if (!discardStoppedProcess(session, err)) {
          await clearInBackground(session, processToClear(session, err.context));
        }
        throw new Error(
          withSelfUnavailableNote(
            explainGciError(err) || `GCI error ${err.number} in ${selector}`,
            selfIsUnavailable,
          ),
        );
      }
      return getObjectPrintString(session, result);
    },
    // Disposable: the receiver is the expression, not the process. The
    // evaluation gets a process of its own, with the frame's values bound, and
    // the debugged process is untouched by it.
    { ...opts, disposableProcess: true },
  );
}

/**
 * Explains a failed in-frame evaluation when the frame could offer no `self`.
 * Without it the user gets a bare "undefined symbol limit" and no hint that the
 * frame, not the expression, is what is missing something — and the condition is
 * obscure enough (a block outliving its home activation) that nobody would guess.
 * Appended only to a failure: an expression built from the block's own names
 * still works, and saying anything then would be noise.
 */
function withSelfUnavailableNote(message: string, selfIsUnavailable: boolean): string {
  if (!selfIsUnavailable) return message;
  return (
    `${message}\n\nThis frame runs a block whose home method has already returned, and the ` +
    'block did not capture `self`, so nothing reached through the receiver — `self`, ' +
    "instance variables, class variables — can be resolved here. The block's own " +
    'arguments and the temporaries it shares still can.'
  );
}

export function evaluateInFrameToOop(
  session: ActiveSession,
  gsProcess: bigint,
  expression: string,
  level: number,
): bigint {
  // The frame's `self` — the home receiver in a block frame — becomes `self` for
  // the evaluation.
  const { selfOop, selfIsUnavailable, names, oops } = getFrameEvalContext(
    session,
    gsProcess,
    level,
  );

  const exprOop = newExpressionString(session, expression);

  // Bind the frame's named args/temps on top of the session's own symbol list;
  // with nothing to bind, that list alone. See {@link sessionSymbolListOop} for
  // why the one-argument `evaluateInContext:` is never sent.
  const symbolListOop = buildFrameSymbolList(session, names, oops) ?? sessionSymbolListOop(session);
  try {
    return gciPerform(session, exprOop, 'evaluateInContext:symbolList:', [selfOop, symbolListOop]);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(withSelfUnavailableNote(message, selfIsUnavailable), { cause: e });
  }
}

/** Everything one round trip has to bring back to evaluate in a frame. */
export interface FrameEvalContext {
  /** OOP to bind as `self`; `OOP_NIL` when the frame has none to offer. */
  selfOop: bigint;
  /**
   * True when this is a block frame whose home activation has already returned,
   * so `selfOop` is `OOP_NIL` and the block's own names are all there is to bind.
   * Never set for a frame we simply failed to read — that throws; see
   * {@link getFrameEvalContext}.
   */
  selfIsUnavailable: boolean;
  /**
   * Names to bind, in binding order: the home method's arguments and temporaries
   * FIRST when the frame runs a block, then the frame's own — so a block name
   * shadows a home name of the same spelling, as Smalltalk scoping requires.
   * Unnamed eval-stack `.tN` temps, Jasper's own `__vsc` glue and the copied
   * `self` slot are left out; `self` is bound as the receiver, not as a variable.
   */
  names: string[];
  /** Values positionally matching {@link names}. */
  oops: bigint[];
}

/**
 * Gathers a frame's evaluation context — `self` plus every name that must
 * resolve in it — in ONE server round trip.
 *
 * A block frame is the reason this is a doit rather than a few `getFrameInfo`
 * calls: resolving it needs the home activation as well, found by walking out
 * from this level, and doing that walk over GCI would be a round trip per level.
 * See {@link getFrameInfo} for the slot layout this reads and why slot 8, not
 * slot 10, is `self`.
 *
 * THROWS when the frame cannot be read — the doit failed, or it answered a
 * payload with no `self` record because `_frameContentsAt:` gave it nil. It is
 * deliberately not best-effort: an empty context still evaluates, and quietly
 * answers `nil` for `self` and "undefined symbol" for every name, which reads as
 * a verdict on the expression rather than on the frame. See
 * {@link frameUnreadable}. A frame that WAS read but has no `self` to offer is a
 * different thing, and stays best-effort — see {@link FrameEvalContext.selfIsUnavailable}.
 *
 * Note the roundabout `size = 4 and: [… beginsWith: 'self']` test. A doit's
 * String literals arrive as Unicode strings, and `aString = aUnicodeString`
 * raises ArgumentError 2718, "Unicode argument disallowed in String comparison"
 * — which would fail the whole doit and make every evaluation in the frame
 * report itself unreadable. `beginsWith:` has no such restriction.
 */
export function getFrameEvalContext(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
): FrameEvalContext {
  const code = `| proc lvl depth out tab arr fetch hArr slf emit homeFrameOf frameSelfOf |
proc := Object _objectForOop: ${gsProcess}.
lvl := ${level}.
out := WriteStream on: String new.
tab := String with: Character tab.
fetch := [:j | [proc _frameContentsAt: j] on: Error do: [:e | nil]].
arr := fetch value: lvl.
${FRAME_SELF_SMALLTALK}
arr notNil ifTrue: [
  depth := proc localStackDepth.
  hArr := homeFrameOf value: fetch value: lvl value: arr value: depth.
  slf := frameSelfOf value: fetch value: lvl value: arr value: depth.
  out nextPutAll: 'self'; nextPutAll: tab; nextPutAll: slf asOop printString;
      nextPutAll: tab;
      nextPutAll: (((arr at: 7) notNil and: [slf isNil]) ifTrue: ['1'] ifFalse: ['0']);
      nextPut: Character lf.
  emit := [:a | | nms |
    nms := a at: 9.
    nms isNil ifFalse: [
      1 to: nms size do: [:i | | nm |
        nm := (nms at: i) asString.
        ((nm beginsWith: '.')
          or: [(nm beginsWith: '__vsc') or: [nm size = 4 and: [nm beginsWith: 'self']]]) ifFalse: [
          (10 + i) <= a size ifTrue: [
            out nextPutAll: 'b'; nextPutAll: tab; nextPutAll: nm; nextPutAll: tab;
                nextPutAll: (a at: 10 + i) asOop printString; nextPut: Character lf ] ] ] ] ].
  hArr notNil ifTrue: [ emit value: hArr ].
  emit value: arr ].
out contents`;

  let data: string;
  try {
    data = executeAndFetchString(session, code);
  } catch (e: unknown) {
    throw new Error(frameUnreadable(level, e instanceof Error ? e.message : String(e)), {
      cause: e,
    });
  }
  const context = parseFrameEvalContext(data);
  if (!context) {
    // The doit emits nothing at all when `_frameContentsAt:` answers nil, and
    // any other payload without a `self` record is one we cannot interpret.
    throw new Error(frameUnreadable(level, 'the server returned no frame contents'));
  }
  return context;
}

/**
 * Message for a frame whose contents could not be read at all — as opposed to a
 * frame that was read and simply has no `self` to offer, which is
 * {@link withSelfUnavailableNote}'s case.
 *
 * We report it rather than evaluating against an empty context, because an empty
 * context is indistinguishable from a real answer: `self` would print `nil` and
 * a temp would come back as a bare "undefined symbol", both blaming the
 * expression for a failure that belongs to the frame.
 */
function frameUnreadable(level: number, reason: string): string {
  return (
    `Could not read the contents of frame ${level}, so this expression has no frame ` +
    `to evaluate in — no self, no arguments, no temporaries (${reason}).`
  );
}

/** Parse {@link getFrameEvalContext}'s payload. Exported for unit testing. */
export function parseFrameEvalContext(data: string): FrameEvalContext | undefined {
  const names: string[] = [];
  const oops: bigint[] = [];
  let selfOop: bigint | undefined;
  let selfIsUnavailable = false;
  for (const line of data.split('\n')) {
    if (line.length === 0) continue;
    const f = line.split('\t');
    if (f[0] === 'self' && f.length >= 3) {
      selfOop = BigInt(f[1]);
      selfIsUnavailable = f[2] === '1';
    } else if (f[0] === 'b' && f.length >= 3) {
      names.push(f[1]);
      oops.push(BigInt(f[2]));
    }
  }
  if (selfOop === undefined) return undefined;
  return { selfOop, selfIsUnavailable, names, oops };
}

/**
 * Writes `valueOop` into a method argument / temporary of the suspended frame,
 * via the kernel `GsProcess>>_frameAt:tempAt:put:` primitive (the same one GBS
 * and GT use). `offset` is the 1-based index into the frame's `argAndTempNames`
 * (so it matches the index `getFrameInfo` reads). Handles method temps,
 * VariableContext temps, copying-block args, and the eval-stack `.tN` temps.
 */
export function setFrameTemp(
  session: ActiveSession,
  gsProcess: bigint,
  level: number,
  offset: number,
  valueOop: bigint,
): void {
  gciPerform(session, gsProcess, '_frameAt:tempAt:put:', [
    intToOop(session, level),
    intToOop(session, offset),
    valueOop,
  ]);
}

/**
 * Writes `valueOop` into the `index`-th (1-based) named instance variable of
 * `receiverOop`, via `instVarAt:put:`.
 */
export function setInstVar(
  session: ActiveSession,
  receiverOop: bigint,
  index: number,
  valueOop: bigint,
): void {
  gciPerform(session, receiverOop, 'instVarAt:put:', [intToOop(session, index), valueOop]);
}

/** Reads the OOP of the `index`-th (1-based) named instance variable. Used by
 *  variable-revert to capture the original value before it's overwritten. */
export function getInstVarOop(session: ActiveSession, receiverOop: bigint, index: number): bigint {
  return gciPerform(session, receiverOop, 'instVarAt:', [intToOop(session, index)]);
}

/**
 * Evaluates `expression` with `receiverOop` bound as `self`, and answers the
 * result's OOP. The inspector's evaluation pane and its slot editor both run
 * through here.
 *
 * The receiver arrives as an *argument*, not through `GciTsExecute`'s
 * `contextObject`: the expression String is the receiver of an
 * `evaluateInContext:` send, which is a kernel method and so needs no
 * server-side support installed. `evaluateInFrameToOop` above uses the same
 * mechanism for a debugger frame; the only difference is where `self` comes
 * from.
 */
export function evaluateWithReceiverToOop(
  session: ActiveSession,
  receiverOop: bigint,
  expression: string,
): bigint {
  return gciPerform(
    session,
    newExpressionString(session, expression),
    'evaluateInContext:symbolList:',
    [receiverOop, sessionSymbolListOop(session)],
  );
}

/**
 * Writes `valueOop` into the `index`-th (1-based) indexed element of
 * `receiverOop`, via `at:put:`. The indexed-slot counterpart of
 * {@link setInstVar}.
 */
export function setIndexedVar(
  session: ActiveSession,
  receiverOop: bigint,
  index: number,
  valueOop: bigint,
): void {
  gciPerform(session, receiverOop, 'at:put:', [intToOop(session, index), valueOop]);
}

/** Reads the OOP of the `index`-th (1-based) indexed element, via `at:`. */
export function getIndexedVarOop(
  session: ActiveSession,
  receiverOop: bigint,
  index: number,
): bigint {
  return gciPerform(session, receiverOop, 'at:', [intToOop(session, index)]);
}

/** Writes `valueOop` at `keyOop` in a dictionary, via `at:put:`. */
export function setDictionaryValue(
  session: ActiveSession,
  dictionaryOop: bigint,
  keyOop: bigint,
  valueOop: bigint,
): void {
  gciPerform(session, dictionaryOop, 'at:put:', [keyOop, valueOop]);
}

/** Reads the OOP stored at `keyOop` in a dictionary, via `at:`. */
export function getDictionaryValueOop(
  session: ActiveSession,
  dictionaryOop: bigint,
  keyOop: bigint,
): bigint {
  return gciPerform(session, dictionaryOop, 'at:', [keyOop]);
}

/**
 * Pins objects against garbage collection by adding them to the session's export
 * set (`GciTsSaveObjs`). Variable-revert uses this to keep a slot's original
 * value alive after the slot is overwritten — otherwise it could be scavenged
 * and its OOP number reused for a different object, so revert would restore the
 * wrong object. No-op for an empty list; immediates need not be saved.
 *
 * The raw GCI call, which knows nothing about who else on this session wants
 * the object kept: the export set is not ref-counted, so a second save adds
 * nothing and the first release undoes both. Holders that can coexist on one
 * session — debugger panels' revert bookkeeping, Inspectors' root objects — pin through
 * `exportSetPins.ts` instead, which counts claims and calls this once.
 */
export function saveObjs(session: ActiveSession, oops: bigint[]): void {
  if (oops.length === 0) return;
  const { success, err } = session.GciTsSaveObjs(oops);
  if (!success || err.number !== 0) {
    throw new Error(explainGciError(err) || 'GciTsSaveObjs failed');
  }
}

/** Releases objects previously pinned with {@link saveObjs} (`GciTsReleaseObjs`).
 *  Targeted release only — never ReleaseAllObjs, since a session may host more
 *  than one debugger panel. No-op for an empty list. Call it through
 *  `exportSetPins.ts` rather than directly, so an object another holder on the
 *  same session still needs isn't unpinned out from under it. */
export function releaseObjs(session: ActiveSession, oops: bigint[]): void {
  if (oops.length === 0) return;
  const { success, err } = session.GciTsReleaseObjs(oops);
  if (!success || err.number !== 0) {
    throw new Error(explainGciError(err) || 'GciTsReleaseObjs failed');
  }
}

/** Resolve a global (e.g. a class name) to its OOP; null if it doesn't resolve. */
function resolveGlobalOop(session: ActiveSession, name: string): bigint | null {
  try {
    return session.resolveSymbol(name);
  } catch {
    return null;
  }
}

/**
 * The session's own symbol list — `System myUserProfile symbolList` — so an
 * evaluation sees the globals the user would see in a workspace.
 *
 * Every `evaluateInContext:` send passes one. The single-argument
 * `String>>evaluateInContext:` looks like the leaner choice for an evaluation
 * that needs no extra bindings, but it does not exist before GemStone 3.7: on a
 * 3.6.x stone that perform fails with NameError 2404, "There is no Symbol with
 * the specified value". The two-argument form is present on every supported
 * release, so it is the only one used.
 *
 * Memoized on the session, because it is three synchronous round trips
 * (`System`, `myUserProfile`, `symbolList`) on the interactive path of every
 * Display It, Execute It and inspector slot edit, and it answers the same
 * persistent object each time: the profile's SymbolList is reached from the
 * profile, and adding or removing a dictionary mutates that object rather than
 * replacing it. Only `UserProfile>>symbolList:`, installing a whole new list,
 * would leave the memo stale — and it dies with the session anyway.
 */
function sessionSymbolListOop(session: ActiveSession): bigint {
  if (session.symbolListOop !== undefined) return session.symbolListOop;
  const systemClass = resolveGlobalOop(session, 'System');
  if (systemClass === null) throw new Error('Cannot resolve System to build a symbol list');
  const listOop = gciPerform(
    session,
    gciPerform(session, systemClass, 'myUserProfile'),
    'symbolList',
  );
  session.symbolListOop = listOop;
  return listOop;
}

/**
 * Builds a SymbolList whose first entry is a transient SymbolDictionary mapping
 * each *named* (non-synthetic) arg/temp to its current value, prepended to the
 * user's own symbol list — so bare identifiers like `amount` resolve to the
 * frame's temps while globals still resolve through the appended user list.
 * Returns null when the frame has no bindable named temps, or if any of the
 * required globals can't be resolved — the caller then evaluates against
 * {@link sessionSymbolListOop} on its own rather than failing.
 *
 * The synthetic `.tN` eval-stack temporaries have no source name (and `.t1`
 * isn't a legal identifier), so they are skipped — {@link getFrameEvalContext}
 * already leaves them out, and this is the belt-and-braces check.
 *
 * `names` is in binding order and a later entry overwrites an earlier one of the
 * same spelling, which is how a block frame's own names come to shadow the home
 * method names layered underneath them.
 */
function buildFrameSymbolList(
  session: ActiveSession,
  names: string[],
  oops: bigint[],
): bigint | null {
  const bindings: { name: string; oop: bigint }[] = [];
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const oop = oops[i];
    if (!name || name.startsWith('.') || oop === undefined) continue;
    bindings.push({ name, oop });
  }
  if (bindings.length === 0) return null;

  const symDictClass = resolveGlobalOop(session, 'SymbolDictionary');
  const symListClass = resolveGlobalOop(session, 'SymbolList');
  const systemClass = resolveGlobalOop(session, 'System');
  if (symDictClass === null || symListClass === null || systemClass === null) return null;

  const dictOop = gciPerform(session, symDictClass, 'new');
  for (const { name, oop } of bindings) {
    const { result: symOop, err } = session.GciTsNewSymbol(name);
    if (err.number !== 0) continue; // skip un-internable names defensively
    gciPerform(session, dictOop, 'at:put:', [symOop, oop]);
  }

  // (SymbolList with: dict) , (System myUserProfile symbolList)
  const profileOop = gciPerform(session, systemClass, 'myUserProfile');
  const userListOop = gciPerform(session, profileOop, 'symbolList');
  const frontOop = gciPerform(session, symListClass, 'with:', [dictOop]);
  return gciPerform(session, frontOop, ',', [userListOop]);
}
