import * as vscode from 'vscode';
import { closeEmptyPane } from '../closeEmptyPane';
import {
  multipleSessionMode,
  onDidChangeSessionMode,
  SessionPanelTitle,
  sessionTag,
} from '../activeSessionDisplay';
import { evaluatePaneHtml } from './debuggerEvalPane';
import { EvalMode } from '../evaluateMode';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { ActiveSession } from '../sessionManager';
import * as debug from './debugQueries';
import * as pins from '../exportSetPins';
import * as queries from '../browserQueries';
import { skipLiteral } from '../smalltalkScan';
import { drainTranscript } from '../transcriptSink';
import { SMALLTALK_LANGUAGE } from '../languageIds';
import { appendTranscriptOutput } from '../transcriptChannel';
import { buildLineStarts, stepPointAtOffset, StepPointInfo } from './stepPointModel';
import { routeInspect, InspectorHandle } from '../inspectRouter';
import { logError, logInfo, logWarning } from '../gciLog';
import { buildMethodUri } from '../gemstoneFileSystemProvider';
import {
  NbCancelledError,
  NbRunOptions,
  NbSessionBusyError,
  keepProcessesWhere,
  sayStillRunningUnlessItEnds,
  stoppedRunHolds,
  whenNoStoppedRunHolds,
} from '../nbRunner';
import { SESSION_SIGNAL_ERROR } from '../forceStop';
import { resumeOnWorker } from './conditionalBreakpoints';
import {
  FRAMES_WITH_VARIABLES,
  FrameMark,
  FrameMarks,
  LISTED_VALUE_CHARS,
  MarkedFrame,
  frameDetail,
  innermost,
  parseStoppedSource,
  resolveMarks,
  stackListing,
  stoppedSourceCode,
} from './frameMarks';
import type { NbQueryExecutor } from '../queries/types';
import {
  announceWriteLanded,
  autoCommitAfterWrite,
  holdAutoCommit,
} from '../autoCommit/autoCommitRunner';
import { extensionPathFrom } from '../extensionPath';
import { readWebviewScript } from '../webviewAssets';
import {
  CARVE_RETRY_DELAYS_MS,
  DEFAULT_SOURCE_RATIO,
  EditorGroupLayout,
  columnPaneSizes,
  fitSourceRatio,
  flattenLayoutLeaves,
  planDebuggerGrid,
  setSourceRatioInLayout,
  sourceRatioFromLayout,
} from './debuggerLayout';
import { renderSymbolLegendHtml } from '../symbolGuide/symbolLegendHtml';
import { themeColorVar } from '../symbolGuide/symbolSample';
import { DEBUGGER_ACCENT_RGB, DEBUGGER_WASH_STRENGTH, SYMBOLS } from '../symbolGuide/symbolGuide';

// The webview's DOM behavior lives in a standalone file (like listFilter.js /
// methodListView.js) so it gets IDE support and can be jsdom-tested in isolation
// instead of being trapped inside the inline <script> template literal. The
// webview needs the raw source text to inject into a <script> tag, so we read it
// at runtime rather than importing it as a compiled module.
const debuggerViewJs = readWebviewScript('debuggerView.js', 'debugger');

// The evaluate pane's keys and expression history, shared with the Inspector's
// evaluate tab so the same gesture cannot mean two things (see
// client/src/webview/evaluatePane.js). debuggerView.js wires its pane through the
// global this registers, so it has to be injected first.
const evaluatePaneJs = readWebviewScript('evaluatePane.js', 'webview');

/** The colours of code the Assistant highlights in a method, for the frames it marks here. */
const ASSISTANT_MARK_COLOR = themeColorVar(SYMBOLS.assistantMarkedFrame.color);
const ASSISTANT_MARK_BACKGROUND = themeColorVar(SYMBOLS.assistantHighlight.color);

/**
 * Toolbar glyphs, keyed by `data-cmd`. These are the exact VS Code `codicon`
 * debug-control SVGs the DAP debug toolbar uses (debug-continue / -step-over /
 * -step-into / -step-out / -restart-frame / -stop), inlined so they need no font
 * load or extra `localResourceRoots` and stay within the strict webview CSP
 * (inline SVG markup, not a fetched resource). `fill="currentColor"` lets each
 * button's text colour drive the glyph (so the danger Terminate renders red).
 */
const TOOLBAR_ICONS: Record<string, string> = {
  resume:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M14.578 7.149L7.578 2.186C7.397 2.058 7.198 2 7.003 2C6.484 2 6 2.411 6 3.002V13.003C6 13.594 6.485 14.005 7.004 14.005C7.201 14.005 7.403 13.946 7.585 13.815L14.585 8.777C15.142 8.376 15.139 7.546 14.579 7.15L14.578 7.149ZM7.5 12.027V3.969L13.14 7.968L7.5 12.027ZM3.5 2.75V13.25C3.5 13.664 3.164 14 2.75 14C2.336 14 2 13.664 2 13.25V2.75C2 2.336 2.336 2 2.75 2C3.164 2 3.5 2.336 3.5 2.75Z"/></svg>',
  // "Run to Cursor" (#2): a play triangle aimed at a vertical bar — run until the
  // cursor (the bar). Reads as "continue to this point", distinct from the plain
  // Resume glyph.
  runToCursor:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3 3.8v8.4a.6.6 0 0 0 .92.5l6.3-4.2a.6.6 0 0 0 0-1L3.92 3.3A.6.6 0 0 0 3 3.8z"/><path d="M12.25 3a.75.75 0 0 1 .75.75v8.5a.75.75 0 0 1-1.5 0v-8.5A.75.75 0 0 1 12.25 3z"/></svg>',
  stepOver:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M9.99993 13C9.99993 14.103 9.10293 15 7.99993 15C6.89693 15 5.99993 14.103 5.99993 13C5.99993 11.897 6.89693 11 7.99993 11C9.10293 11 9.99993 11.897 9.99993 13ZM13.2499 2C12.8359 2 12.4999 2.336 12.4999 2.75V4.027C11.3829 2.759 9.75993 2 7.99993 2C5.03293 2 2.47993 4.211 2.06093 7.144C2.00193 7.554 2.28793 7.934 2.69793 7.993C2.73393 7.999 2.76993 8.001 2.80493 8.001C3.17193 8.001 3.49293 7.731 3.54693 7.357C3.86093 5.159 5.77593 3.501 8.00093 3.501C9.52993 3.501 10.9199 4.264 11.7439 5.501H9.75093C9.33693 5.501 9.00093 5.837 9.00093 6.251C9.00093 6.665 9.33693 7.001 9.75093 7.001H13.2509C13.6649 7.001 14.0009 6.665 14.0009 6.251V2.751C14.0009 2.337 13.6649 2.001 13.2509 2.001L13.2499 2Z"/></svg>',
  stepInto:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M10 13C10 14.103 9.10304 15 8.00004 15C6.89704 15 6.00004 14.103 6.00004 13C6.00004 11.897 6.89704 11 8.00004 11C9.10304 11 10 11.897 10 13ZM12.03 5.22C11.737 4.927 11.262 4.927 10.969 5.22L8.74904 7.44V1.75C8.74904 1.336 8.41304 1 7.99904 1C7.58504 1 7.24904 1.336 7.24904 1.75V7.439L5.02904 5.219C4.73604 4.926 4.26104 4.926 3.96804 5.219C3.67504 5.512 3.67504 5.987 3.96804 6.28L7.46804 9.78C7.61404 9.926 7.80604 10 7.99804 10C8.19004 10 8.38204 9.927 8.52804 9.78L12.028 6.28C12.321 5.987 12.321 5.512 12.028 5.219L12.03 5.22Z"/></svg>',
  // "Through" = step through blocks (gciStepThru). The `indent` arrow (turns down
  // into a nested position) reads as stepping into a block, and stays visually
  // distinct from Into's debug-step-into glyph.
  stepThrough:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2.50002 3C2.77602 3 3.00002 3.224 3.00002 3.5V6.5C3.00002 7.327 3.67302 8 4.50002 8H12.293L9.64702 5.354C9.45202 5.159 9.45202 4.842 9.64702 4.647C9.84202 4.452 10.159 4.452 10.354 4.647L13.854 8.147C14.049 8.342 14.049 8.659 13.854 8.854L10.354 12.354C10.256 12.452 10.128 12.5 10 12.5C9.87202 12.5 9.74402 12.451 9.64602 12.354C9.45102 12.159 9.45102 11.842 9.64602 11.647L12.292 9.001H4.49902C3.12002 9.001 1.99902 7.88 1.99902 6.501V3.501C1.99902 3.225 2.22302 3.001 2.49902 3.001L2.50002 3Z"/></svg>',
  restartFrame:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M1 3.5C1 3.22386 1.22386 3 1.5 3H14.5C14.7761 3 15 3.22386 15 3.5C15 3.77614 14.7761 4 14.5 4H1.5C1.22386 4 1 3.77614 1 3.5Z"/><path d="M1 7.5C1 7.22386 1.22386 7 1.5 7H14.5C14.7761 7 15 7.22386 15 7.5C15 7.77614 14.7761 8 14.5 8H1.5C1.22386 8 1 7.77614 1 7.5Z"/><path d="M1 11.5C1 11.2239 1.22386 11 1.5 11H7.99939V11.4994C7.99939 11.6716 8.02899 11.8407 8.08538 12H1.5C1.22386 12 1 11.7761 1 11.5Z"/><path d="M8.99939 9.49939V11.4994C8.99939 11.632 9.05207 11.7592 9.14584 11.8529C9.2396 11.9467 9.36678 11.9994 9.49939 11.9994H11.4994C11.632 11.9994 11.7592 11.9467 11.8529 11.8529C11.9467 11.7592 11.9994 11.632 11.9994 11.4994C11.9994 11.3668 11.9467 11.2396 11.8529 11.1458C11.7592 11.0521 11.632 10.9994 11.4994 10.9994H10.4994C10.5702 10.9049 10.6477 10.8157 10.7314 10.7324C11.2078 10.2778 11.8409 10.0242 12.4994 10.0242C13.1579 10.0242 13.791 10.2778 14.2674 10.7324C14.4996 10.9645 14.6838 11.2402 14.8095 11.5435C14.9352 11.8469 14.9999 12.172 14.9999 12.5004C14.9999 12.8287 14.9352 13.1539 14.8095 13.4573C14.6838 13.7606 14.4996 14.0362 14.2674 14.2684C13.7909 14.7227 13.1578 14.9762 12.4994 14.9762C11.841 14.9762 11.2079 14.7227 10.7314 14.2684C10.6371 14.1773 10.5108 14.1269 10.3797 14.1281C10.2486 14.1292 10.1232 14.1818 10.0305 14.2745C9.93778 14.3672 9.88519 14.4926 9.88405 14.6237C9.88291 14.7548 9.93331 14.8811 10.0244 14.9754C10.6808 15.6318 11.5711 16.0006 12.4994 16.0006C13.4277 16.0006 14.318 15.6318 14.9744 14.9754C15.6308 14.319 15.9996 13.4287 15.9996 12.5004C15.9996 11.5721 15.6308 10.6818 14.9744 10.0254C14.3075 9.38902 13.4212 9.03396 12.4994 9.03396C11.5776 9.03396 10.6912 9.38902 10.0244 10.0254L9.99939 10.0514V9.49939C9.99939 9.36678 9.94671 9.2396 9.85294 9.14584C9.75918 9.05207 9.632 8.99939 9.49939 8.99939C9.36678 8.99939 9.2396 9.05207 9.14584 9.14584C9.05207 9.2396 8.99939 9.36678 8.99939 9.49939Z"/></svg>',
  terminate:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M12.5 3.5V12.5H3.5V3.5H12.5ZM12.5 2H3.5C2.672 2 2 2.672 2 3.5V12.5C2 13.328 2.672 14 3.5 14H12.5C13.328 14 14 13.328 14 12.5V3.5C14 2.672 13.328 2 12.5 2Z"/></svg>',
  // Copy Stack → clipboard glyph; Dump Stack → save-to-file (floppy) glyph.
  copyStack:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M4 4l1-1h5.414L14 6.586V14l-1 1H5l-1-1V4zm9 3l-3-3H5v10h8V7z"/><path d="M3 1L2 2v10l1 1V2h6.414l-1-1H3z"/></svg>',
  dumpStack:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M13.353 1.146l1.5 1.5L15 3v11.5l-.5.5h-13l-.5-.5v-13l.5-.5H13l.353.146zM2 2v12h12V3.207L12.793 2H12v5H4V2H2zm7 0v4h2V2H9z"/></svg>',
  // Maximize / restore the debugger's editor group — the escape hatch for a
  // column squeezed too small to work in. Four corners pushing outward.
  maximize:
    '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2 2h5v1.5H3.5V7H2V2zm12 0v5h-1.5V3.5H9V2h5zM2 14V9h1.5v3.5H7V14H2zm12 0H9v-1.5h3.5V9H14v5z"/></svg>',
};

/**
 * GemStone Debugger — a roomy, Smalltalk-style debugger rendered as a VS Code
 * webview. It is what the error notifier's "Debug" opens, and it owns the
 * suspended `gsProcess` for that error; closing the panel releases (terminates)
 * that process, unless the user bookmarked it (see `ActiveSession.GciTsClearStack`). The DAP debugger is still REGISTERED but is now dormant: its
 * attach configuration requires `sessionId` and `gsProcess`, and nothing
 * surfaces a live process OOP for a user to put in a launch configuration, so
 * the two cannot coexist on one process.
 *
 * This panel is a SECOND consumer of the DAP-free data layer in
 * `debugQueries.ts` (the DAP `GemStoneDebugSession` is the first). It mirrors
 * the webview wiring conventions established in `enhancedInspector.ts`
 * (createWebviewPanel + enableScripts + retainContextWhenHidden +
 * postMessage/onDidReceiveMessage).
 *
 * Stage 0: foundation only — panel lifecycle + a message-handler skeleton that
 * proves the data-layer pipe end-to-end by listing the stack. The real
 * show-everything layout (source / variables / eval / toolbar) lands in Stage 1.
 */

/** Messages the webview sends to the extension host. */
type DebuggerInbound =
  | { command: 'ready' }
  | { command: 'copyStack' }
  | { command: 'dumpStackToFile' }
  | { command: 'openDumpFile'; path: string }
  | { command: 'copyText'; text: string }
  | { command: 'copyFrame'; level: number }
  | { command: 'selectFrame'; level: number }
  | { command: 'evalInFrame'; level: number; expr: string; mode?: EvalMode }
  | { command: 'resume' }
  | { command: 'runToCursor'; level: number }
  | { command: 'terminate' }
  | { command: 'clearMarks' }
  | { command: 'dismissMark'; level: number }
  | { command: 'stepOver'; level: number }
  | { command: 'stepInto'; level: number }
  | { command: 'stepThrough'; level: number }
  | { command: 'restartFrame'; level: number }
  | { command: 'inspectVariable'; oop: string; name: string }
  | { command: 'setVariable'; level: number; kind: 'instvar' | 'temp'; index: number; expr: string }
  | { command: 'revertVariable'; level: number; kind: 'instvar' | 'temp'; index: number }
  | { command: 'createDnuMethod' }
  | { command: 'implementInReceiver'; level: number }
  | { command: 'browseFrame'; level: number }
  | { command: 'implementSubclassResponsibility' }
  | { command: 'cancelOp' }
  | { command: 'saveLayout'; stackBasis?: string; evalCollapsed?: boolean }
  | { command: 'fit'; needed: number; viewport: number }
  | { command: 'maximizePanel' };

/**
 * What's needed to offer "Implement #<selector>" when the process is parked on a
 * `subclassResponsibility` (T4). Detected client-side from the raw stack: the
 * abstract method is the frame just below the `subclassResponsibility[:]` marker,
 * so `selector`/`definingClassName` come from that frame and `senderServerLevel`
 * is the frame below it (the caller, for re-dispatch on save). `definingClassName`
 * bounds the implement target — you implement at-or-below the abstract class.
 */
interface SubclassRespInfo {
  selector: string;
  /** Server level of the abstract-method frame (its receiver → the implement target). */
  abstractServerLevel: number;
  /** Server level of the frame that called the abstract method (-1 if none). */
  senderServerLevel: number;
  /** The abstract method's defining class — the upper bound for the class picker. */
  definingClassName: string;
}

/** A single variable row (name / printString / oop) sent to the webview. */
interface VarRow {
  name: string;
  value: string;
  /** The variable's OOP as a decimal string (drives the dim column + Inspect). */
  oop: string;
  /**
   * When present, this row is editable via the variable evaluator (T1). Carries
   * the server-side write target: `instvar` → `instVarAt:put:` on the receiver,
   * `temp` → `_frameAt:tempAt:put:` on the frame. `index` is 1-based. Absent for
   * the (non-editable) `self` receiver row.
   */
  edit?: { kind: 'instvar' | 'temp'; index: number };
  /**
   * True when this slot has been edited away from its original value this halt,
   * so the webview shows a revert (↺) icon. Set only when true (so unchanged
   * rows stay lean); see the per-panel undo state in DebuggerPanel.
   */
  revertible?: boolean;
}

/**
 * A named group of variable rows: Receiver (`self`), Instance variables, the
 * enclosing method's Arguments & Temps on a block frame, this frame's own
 * Arguments & Temps, and a collapsed `(stack temps)` group for the synthetic
 * eval-stack temporaries.
 *
 * That is also scope order, innermost last, and every consumer relies on it: a
 * later row of the same name shadows an earlier one, so a block temp wins over
 * an enclosing temp of the same spelling, which wins over an instVar.
 */
interface VarGroup {
  title: string;
  kind: 'receiver' | 'instvars' | 'homeargtemps' | 'argtemps' | 'stacktemps';
  vars: VarRow[];
  /** Rendered collapsed by default (used for the noisy `(stack temps)` group). */
  collapsed?: boolean;
}

/**
 * Build the `gemstone://` URI for a method's source. Opening this URI gives the
 * companion source editor all the real-editor features (syntax highlight,
 * senders/implementors, breakpoint gutters, compile-on-save).
 *
 * Delegates to the FS provider's `buildMethodUri` because a '/' in the selector
 * (`SmallInteger>>/`) or category (the stock `File I/O`) has to be escaped to
 * survive the path: percent-encoded as `%2F` it decodes back to a separator.
 *
 * Answers undefined when the method's coordinates can't ride a URI path — a
 * dictionary name holding a '/', which has no escape the way a selector or a
 * category does — so the caller falls back to the read-only view. Logged rather
 * than swallowed: any OTHER failure in here would turn edit-and-continue off
 * just as quietly, and the log is the only place that would say so.
 *
 * Exported so the URI format is unit-testable independently of the panel.
 */
export function buildMethodSourceUri(
  sessionId: number,
  uriInfo: debug.MethodUriInfo,
): vscode.Uri | undefined {
  try {
    return buildMethodUri({
      kind: 'method',
      sessionId,
      dictName: uriInfo.dictName,
      className: uriInfo.className,
      isMeta: uriInfo.isMeta,
      category: uriInfo.category,
      selector: uriInfo.selector,
      environmentId: 0,
    });
  } catch (e: unknown) {
    logWarning(
      `[GemStone Debugger] no source URI for ${uriInfo.className}>>#${uriInfo.selector}: ` +
        `${e instanceof Error ? e.message : String(e)}`,
    );
    return undefined;
  }
}

/** Resolved pieces of a frame label, before formatting. */
export interface FrameLabelParts {
  /** True when the frame's method is a block method. */
  isBlock: boolean;
  /** Class that defines the (home) method, e.g. "Object" or "Foo class". */
  definingClass: string;
  /** The (home) method's selector. */
  selector: string;
  /** Class of the frame's receiver, when available. */
  receiverClass?: string;
}

/**
 * Format a frame label, mirroring GsNMethod>>_descrForStackPadTo:rcvr:
 *   - block frames are prefixed `[] in ` and named by their home method;
 *   - for non-block frames whose receiver's class differs from the class that
 *     defines the method, the receiver is disambiguated as
 *     `ReceiverClass (DefiningClass)` (the standard Smalltalk convention);
 *   - block frames are NOT receiver-disambiguated (the home receiver may not
 *     correspond to the block's defining class).
 */
export function formatFrameLabel(p: FrameLabelParts): string {
  const prefix = p.isBlock ? '[] in ' : '';
  let classPart = p.definingClass;
  if (!p.isBlock && p.receiverClass && p.receiverClass !== p.definingClass) {
    classPart = `${p.receiverClass} (${p.definingClass})`;
  }
  return `${prefix}${classPart}>>#${p.selector}`;
}

/** The dictionary that holds the GemStone kernel classes: a class bound there is
 *  part of the base image rather than the user's own code. */
const BASE_CLASS_DICT = 'Globals';

/**
 * One row of the "implement #<selector> in which class?" QuickPick — the label
 * and its description.
 *
 * The label carries the SIDE (`Foo class`, the way `formatFrameLabel` writes a
 * defining class). The chain crosses from a metaclass into `Class` and its
 * instance-side superclasses, so a class receiver's chain holds BOTH
 * `Object class` and `Object`; the picked row is what supplies `isMeta` for the
 * `gemstone://` URI the method is written to. Bare class names would put two
 * rows spelled `Object` in front of the user and then silently write to
 * whichever one they didn't mean.
 *
 * A class whose home dictionary is `Globals` is a GemStone base class. Those
 * rows are still offered — `Class`, `ClassDescription` and `Behavior` are real
 * places to implement, and a genuine (if heavy) answer — but the row says what
 * it is, because adding to or reimplementing a method there changes behaviour
 * for every object in the stone, not just this receiver.
 */
export function implementTargetRow(
  c: debug.ClassHomeInfo,
  selector: string,
): { label: string; description: string } {
  const label = `${c.className}${c.isMeta ? ' class' : ''}`;
  // No home dictionary → no editable gemstone:// URI; pickAndOpenImplementTemplate
  // refuses such a pick, so the row says why rather than promising an editor.
  if (!c.dictName) return { label, description: '(not in your symbol list)' };
  const home =
    c.dictName === BASE_CLASS_DICT
      ? `in ${c.dictName} — a GemStone base class, take care`
      : `in ${c.dictName}`;
  return {
    label,
    description: c.implementsSelector
      ? `already implements #${selector} — opens it to edit (${home})`
      : `implement here (${home})`,
  };
}

/**
 * Format a frame's position annotation as `@<stepPoint> line <line>` — e.g.
 * `@2 line 12`. Either part is omitted when unavailable; returns '' when both
 * are missing. Kept pure (no `debug`/webview dependency) so it is unit-testable
 * and shared by the data layer rather than reimplemented in the webview script.
 */
export function formatFramePosition(stepPoint?: number, line?: number): string {
  const parts: string[] = [];
  if (stepPoint != null) parts.push(`@${stepPoint}`);
  // A line of 0 means the IP has no source mapping — omit it (don't show "line 0").
  if (line) parts.push(`line ${line}`);
  return parts.join(' ');
}

/** Default category for a method created from a `doesNotUnderstand:`. */
const DNU_METHOD_CATEGORY = 'as yet unclassified';

/**
 * Build a method-template stub for a selector that wasn't understood: the real
 * signature on the first line (so saving compiles the intended method) followed
 * by a comment and a `^nil` placeholder body the user fills in. Handles all three
 * selector shapes — unary (`foo`), binary (`+ arg1`), and keyword
 * (`at: arg1 put: arg2`). Pure/exported so the templating is unit-testable.
 */
export function buildMethodStub(selector: string, argCount: number): string {
  let signature: string;
  if (selector.includes(':')) {
    // Keyword selector: pair each keyword with a generated argument name.
    const keywords = selector.split(':').filter((k) => k.length > 0);
    signature = keywords.map((kw, i) => `${kw}: arg${i + 1}`).join(' ');
  } else if (argCount > 0) {
    signature = `${selector} arg1`; // binary selector (e.g. + or <=)
  } else {
    signature = selector; // unary
  }
  // Keep the comment short so it fits a normal-width source pane (the long
  // version ran off the right edge), and have it state the save step explicitly.
  return (
    `${signature}\n` +
    '\t"Fill in the body, then save (Ctrl+S) to create this method."\n' +
    '\t^nil\n'
  );
}

/**
 * Argument count implied by a selector: the number of colons for a keyword
 * selector, 1 for a binary selector (an operator like `+` / `<=`), else 0
 * (unary). Used to stub an override whose selector comes from the frame (the
 * DNU path instead reads the arg count off the failed send's descriptor).
 */
export function selectorArgCount(selector: string): number {
  if (selector.includes(':')) return (selector.match(/:/g) ?? []).length;
  return /^[A-Za-z_]/.test(selector) ? 0 : 1;
}

/** An in-scope variable for the inline-values overlay (#5). */
export interface InlineVar {
  /** Source name (instVar / arg / temp / `self`). */
  name: string;
  /** Short, single-line printString already truncated for inline display. */
  value: string;
  /** Full printString, shown on hover (un-truncated, may be multi-line). */
  full: string;
  /**
   * When present, this var is editable in-frame from the hover overlay (a `$(edit)`
   * command-link → `gemstone.editInlineValue`), exactly like its row in the
   * Variables pane. Carries the server write target — same `{kind,index}` as the
   * pane's `VarRow.edit`. Absent for `self` and the synthetic `.tN` stack temps.
   */
  edit?: { kind: 'instvar' | 'temp'; index: number };
}

/** One source line's inline overlay: the rendered text + per-var hover parts. */
export interface InlineValueLine {
  /** 0-based document line index. */
  line: number;
  /** The end-of-line annotation, e.g. `amount = 75`. */
  label: string;
  /** The variables shown on this line, in first-appearance order (for hover). */
  vars: InlineVar[];
  /**
   * Left padding (in monospace `ch`) so every annotation lines up in a single
   * right-hand column clear of the code, rather than floating just past each
   * line's own text. The panel turns this into the decoration's `margin-left`.
   */
  padCh: number;
}

/** Options controlling how the inline-value overlay is laid out (#5). */
export interface InlineValueOpts {
  /**
   * When true, annotate EVERY line that references a variable (so a name used on
   * many lines shows on each), instead of just its first use. Helpful for finding
   * a value anywhere in a long method; busier. Toggled by the second CodeLens.
   */
  perLine?: boolean;
  /**
   * True when line 0 is a method signature (`foo: arg` / `at: k put: v`) rather
   * than executed-code (a doit). The signature only DECLARES its keyword args, so
   * the whole line is skipped — the args' values show at their first body use.
   */
  signatureLine?: boolean;
}

/** Whole Smalltalk identifiers (so `total` never matches inside `subtotal`). */
const INLINE_IDENTIFIER_RE = /[A-Za-z_][A-Za-z0-9_]*/g;
/**
 * A temporaries declaration — `| a b c |` (names + whitespace between two bars).
 * Identifiers inside one are declarations, NOT uses, so the overlay skips them:
 * a variable's value should appear where it's first *used/assigned*, not on the
 * `| … |` line. (A bitOr like `a | b | c` can false-match; harmless and rare in
 * debugger source.)
 */
const INLINE_TEMPDECL_RE = /\|[A-Za-z0-9_\s]*\|/g;
/**
 * A block-argument declaration — `:each` in `[:each | …]` (a colon NOT preceded
 * by an identifier char, so a keyword message like `at:key` is excluded). Like a
 * temp declaration, this is a binding site, not a use, so it's skipped.
 */
const INLINE_BLOCKARG_RE = /(?<![A-Za-z0-9_]):[A-Za-z_][A-Za-z0-9_]*/g;
/** Gap (in columns) between the widest annotated line and the values column. */
const INLINE_VALUE_GAP = 3;
/** Separator between two values that share one line. */
const INLINE_VALUE_SEP = '   •   ';
/** Don't push the values column past this column even if an annotated line is wider. */
const INLINE_VALUE_MAX_COL = 48;

/**
 * Collapse a printString to a single short line for the inline overlay: newlines
 * and tabs become spaces, runs of whitespace collapse, and anything past
 * `maxLen` is elided with `…`. The full value is always kept for the hover. The
 * cap is generous (not pixel-perfect — VS Code gives an extension no editor-width
 * API, so we can't truly clip to the right boundary) but keeps a giant collection
 * from running the line off-screen.
 */
export function shortenInlineValue(value: string, maxLen = 40): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine;
}

/**
 * Blank out Smalltalk comments (`"…"`) and string literals (`'…'`) — replacing
 * their characters (delimiters included) with spaces while preserving newlines
 * and every character position — so the overlay never matches an identifier that
 * only appears inside a comment or string. Comments span multiple lines, so this
 * scans the whole source, not line by line. Doubled quotes (`""` / `''`) are the
 * in-literal escapes; a `$"`/`$'` character literal is NOT a delimiter.
 */
export function maskCommentsAndStrings(text: string): string {
  const out = text.split('');
  let i = 0;
  while (i < text.length) {
    const span = skipLiteral(text, i);
    if (!span) {
      i++;
      continue;
    }
    // A character literal is code, not quoted text, so `$'` and `$"` stay
    // standing; only a string or comment is blanked, delimiters and all.
    if (span.kind !== 'character') {
      for (let k = i; k < span.end; k++) {
        // Newlines survive, so masking never changes line numbering.
        if (text[k] !== '\n') out[k] = ' ';
      }
    }
    i = span.end;
  }
  return out.join('');
}

/** Char ranges on `line` that are binding sites (temp decls + block args). */
function declarationSpans(line: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const d of line.matchAll(INLINE_TEMPDECL_RE))
    spans.push([d.index ?? 0, (d.index ?? 0) + d[0].length]);
  for (const b of line.matchAll(INLINE_BLOCKARG_RE))
    spans.push([b.index ?? 0, (b.index ?? 0) + b[0].length]);
  return spans;
}

/**
 * Compute the inline-value overlay for a method's source (#5). By default each
 * in-scope variable is shown ONCE, on the first line that USES it — declarations
 * (the `| … |` temps line, block args `:x`, and the method signature) are skipped
 * so a value lands where it's first assigned/read, and a tight loop like
 * `total := total + each` doesn't repeat the same value on every line. With
 * `opts.perLine`, every referencing line is annotated instead. Variables never
 * referenced in the visible source are omitted. Annotations align in one
 * right-hand column a fixed gap past the widest ANNOTATED line (capped) — aligning
 * to annotated lines, not the widest line overall, keeps one long line (e.g. a
 * wide temps declaration) from shoving the whole column off-screen.
 *
 * Pure + exported for unit testing; the panel turns the result into decorations.
 * `vars` is the in-scope set (later entries win on a name clash, so a shadowing
 * arg/temp overrides an instVar of the same name — the caller pushes receiver →
 * instVars → args/temps in that order).
 */
export function computeInlineValueLines(
  srcLines: string[],
  vars: InlineVar[],
  opts: InlineValueOpts = {},
): InlineValueLine[] {
  const byName = new Map<string, InlineVar>();
  for (const v of vars) byName.set(v.name, v);

  // Match against a copy with comments + string literals blanked out (spaces, so
  // positions/lengths are unchanged) — an identifier that only appears in a
  // comment or a string is not a variable reference. (Multi-line comments are why
  // this masks the whole source, not each line.)
  const lines = maskCommentsAndStrings(srcLines.join('\n')).split('\n');

  // Pass 1: which variables to show on which lines (applying decl-skip + mode).
  const shown = new Set<string>(); // first-use dedup (ignored when perLine)
  const hits: Array<{ line: number; vars: InlineVar[] }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (opts.signatureLine && i === 0) continue; // signature declares args only
    const spans = declarationSpans(lines[i]);
    const inDecl = (at: number): boolean => spans.some(([s, e]) => at >= s && at < e);

    const lineVars: InlineVar[] = [];
    const seenOnLine = new Set<string>();
    for (const m of lines[i].matchAll(INLINE_IDENTIFIER_RE)) {
      const name = m[0];
      if (seenOnLine.has(name) || (!opts.perLine && shown.has(name))) continue;
      // Skip a declaration occurrence WITHOUT marking it shown, so the variable
      // still gets annotated at its first real use further down.
      if (inDecl(m.index ?? 0)) continue;
      const v = byName.get(name);
      if (!v) continue;
      seenOnLine.add(name);
      if (!opts.perLine) shown.add(name);
      lineVars.push(v);
    }
    if (lineVars.length > 0) hits.push({ line: i, vars: lineVars });
  }

  // The column sits a fixed gap past the widest ANNOTATED line (capped).
  const widestAnnotated = hits.reduce((m, h) => Math.max(m, lines[h.line].length), 0);
  const targetCol = Math.min(widestAnnotated, INLINE_VALUE_MAX_COL) + INLINE_VALUE_GAP;

  // Pass 2: render label + alignment padding.
  return hits.map((h) => ({
    line: h.line,
    vars: h.vars,
    label: h.vars.map((v) => `${v.name} = ${v.value}`).join(INLINE_VALUE_SEP),
    padCh: Math.max(INLINE_VALUE_GAP, targetCol - lines[h.line].length),
  }));
}

/**
 * The hover markdown for one inline-overlay line: a `**name** = value` part per
 * variable, joined one-per-line. Each *editable* var (#5 Phase 2) gets a `$(edit)`
 * pencil command-link beside its name that opens the same set-value prompt as the
 * Variables pane — `self` and the synthetic stack temps carry no `edit`, so they
 * get no pencil and stay read-only. The link encodes `[uri, serverLevel, kind,
 * index, name]`; the caller marks the `MarkdownString` trusted for the single
 * `gemstone.editInlineValue` command (and enables codicons).
 */
export function inlineHoverMarkdown(vars: InlineVar[]): string {
  // Escape markdown-significant chars in the (server-supplied) printString so it
  // renders verbatim rather than as accidental markup.
  const safe = (s: string): string => s.replace(/[\\[\]`*_<>]/g, '\\$&');
  const body = vars.map((v) => `**${v.name}** = ${safe(v.full)}`).join('  \n');
  // Editing in the source is by double-clicking the variable's name (command-links
  // in hovers don't fire in all hosts, so the hover only hints — it isn't the
  // trigger). The hint shows only when something on this line is editable.
  return vars.some((v) => v.edit)
    ? `${body}\n\n_Double-click the variable name to set its value._`
    : body;
}

/** Minimal HTML-escape for interpolating session text into the page. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A single stack frame summary sent to the webview. */
interface FrameSummary {
  /** 1-based DISPLAY number (1 = top), after filtering; shown to the user. */
  level: number;
  label: string;
  /** Pre-formatted `@<stepPoint> line <line>` annotation; '' when unavailable. */
  position: string;
  /** True when the running method was inherited → offer "Implement in <receiverClass>". */
  overridable?: boolean;
  /** Receiver's class name, for the override menu item's label. */
  receiverClass?: string;
  /**
   * True when this frame resolved to a home method we can set a step-point break
   * in (editable method → by class>>selector; doit / non-symbol-list → by method
   * OOP). Drives whether "Run to Cursor" (#2) is enabled; false only for an
   * unresolvable `<frame N>`.
   */
  breakable?: boolean;
  /**
   * True when this frame runs a real `Class>>#selector` method we can open in a
   * System Browser — drives the right-click "Browse" item. False for an
   * Executed-Code (doit) frame or an unresolvable `<frame N>` (no class/selector).
   */
  browsable?: boolean;
}

/**
 * Host-side cached frame: a `FrameSummary` plus the real GsProcess frame level.
 * Display levels are renumbered 1..N after filtering, but server queries
 * (`revealFrameSource`, etc.) must use the original level — so we keep both.
 */
interface DisplayFrame extends FrameSummary {
  serverLevel: number;
  /** True for a doit / "Executed Code" frame (no class → can't be restarted/re-entered). */
  isExecutedCode: boolean;
  /**
   * Display level of this (block) frame's HOME method frame, when it's a block
   * whose home method is also on the visible stack — drives the "Go to home
   * method" menu item. Undefined for non-block frames and blocks whose home
   * isn't shown (already returned, or filtered out).
   */
  homeDisplayLevel?: number;
}

/**
 * Render a single frame for the clipboard — `<label>  <position>` (no leading
 * frame number, since a lone frame has no stack context). Pure/exported for
 * unit-testing; used by the right-click "Copy Frame" action.
 */
export function formatFrameForClipboard(frame: FrameSummary): string {
  return frame.position ? `${frame.label}  ${frame.position}` : frame.label;
}

/** A frame plus its variable groups, for the detailed stack dump (#10/#11). */
export interface DetailedStackFrame extends FrameSummary {
  groups: VarGroup[];
}

const DETAIL_SEP = '---------------------------------';

/** `[n] <label>  <position>` — the short-stack line shared by the summary + detail. */
function detailFrameHeading(f: FrameSummary): string {
  return `[${f.level}] ${formatFrameForClipboard(f)}`;
}

/**
 * Render the GBS-style detailed stack dump (Stage 5 #10): the short numbered
 * stack on top, then one detail block per frame — the frame heading followed by
 * its variable groups (Receiver / Instance variables / Arguments & Temps / stack
 * temps), each row as `<name> = <printString>   {<oop>}`. Pure and exported so
 * the format is unit-testable; the same text feeds both Copy Stack (clipboard)
 * and Dump Stack (file, #11).
 */
export function formatDetailedStack(
  errorMessage: string,
  frames: DetailedStackFrame[],
  header?: string,
): string {
  const lines: string[] = [];
  if (header) lines.push(header, '');
  if (errorMessage) lines.push(`GemStone error: ${errorMessage}`, '');

  // Short stack first, so a reader sees the shape before the (long) detail.
  for (const f of frames) lines.push(detailFrameHeading(f));

  // Then a detail block per frame.
  for (const f of frames) {
    lines.push('', DETAIL_SEP, detailFrameHeading(f));
    for (const g of f.groups) {
      lines.push(`${g.title}:`);
      if (g.vars.length === 0) {
        lines.push('    (none)');
        continue;
      }
      for (const v of g.vars) lines.push(`    ${v.name} = ${v.value}   {${v.oop}}`);
    }
  }
  return lines.join('\n');
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : `${n}`);

/**
 * `YYYYMMDD_HHMMSS` in local time — stable for a given Date. Leads the dump file
 * name so the stacks folder sorts chronologically.
 */
export function stackDumpTimestamp(d: Date): string {
  return (
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  );
}

/**
 * A safe, sortable file name for a dumped stack (#11): the timestamp FIRST (so
 * the folder lists newest-alongside-oldest in order), then the top frame as a
 * filename-safe token (block prefix dropped, non-alphanumerics collapsed to
 * `-`), e.g. `[] in JasperFoo>>#bar` → `2026-06-25_153012_JasperFoo-bar.txt`.
 */
export function stackDumpFileName(topLabel: string, d: Date): string {
  const token =
    (topLabel || '')
      .replace(/\[\] in /g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'stack';
  return `${stackDumpTimestamp(d)}_${token}.txt`;
}

/**
 * The debugger's accent, and the strength of the wash made from it.
 *
 * Both halves of the debugger's column carry this wash — the panel as a CSS
 * background, the companion source editor as a whole-line decoration — and they
 * have to come out the SAME colour, so both are built from these two values
 * rather than each picking their own. A literal purple, not the theme's
 * `charts.purple`: the decoration can't read a theme variable, so using one in
 * the panel would mean the two halves quietly diverge on any theme that defines
 * a different purple. The border and title still use the theme colour, where
 * being a shade off costs nothing.
 */
const ACCENT_RGB = DEBUGGER_ACCENT_RGB;
const WASH_STRENGTH = DEBUGGER_WASH_STRENGTH;
const RESUME = `Resume (${SYMBOLS.resumeButton.glyph})`;

/** Virtual-document scheme for read-only frame source (doits + non-symbol-list methods). */
const READONLY_SOURCE_SCHEME = 'gemstone-debug';

/**
 * How long the empty-group sweep waits on the debugger's tab closes before
 * retiring whatever is already empty. Not a guess at when the closes land (it
 * waits on them; see closeEmptyGroups) — a ceiling on how long ONE tab's modal
 * save prompt can hold the rest of the teardown, since an unanswered dialog
 * never resolves.
 */
const EMPTY_GROUP_SWEEP_DEADLINE_MS = 2000;

/** The webview type of a debugger panel. Shared by the panel it opens and the
 *  serializer that declines to restore one (see declineRestoredPanels). */
const DEBUGGER_VIEW_TYPE = 'gemstoneEnhancedDebugger';

/** What a window leaves behind for the next one when it closes with a debugger open:
 *  the companion source tabs to reap, and the editor columns to retire. */
interface PersistedOrphans {
  uris: string[];
  columns: number[];
}

/**
 * A fully-resolved stack frame, before display filtering and renumbering.
 * Carries the classification bits the stack filter needs (which `FrameSummary`,
 * the wire/display shape, deliberately omits).
 */
export interface RawFrame {
  /** Real GsProcess frame level (1 = top); preserved for server queries. */
  serverLevel: number;
  methodOop: bigint;
  /** Home (enclosing) method — equal to methodOop for non-block frames. */
  homeMethodOop: bigint;
  isBlock: boolean;
  /** Defining class name WITHOUT any " class" suffix (for machinery matching). */
  definingClassName: string;
  selector: string;
  /** True for doit / "Executed Code" frames (no resolvable home class). */
  isExecutedCode: boolean;
  /** Receiver's actual class name (non-block frames only); drives override detection. */
  receiverClassName?: string;
  /**
   * True when the running method was INHERITED — the receiver's class differs
   * from the method's defining class (a real, non-doit method frame). This is
   * exactly when "Implement <selector> in <ReceiverClass>" is offered (override).
   * The home-dictionary check (is the receiver class editable?) is deferred to
   * click time, to keep buildFrame off the extra per-frame server round-trip.
   */
  overridable?: boolean;
  /**
   * True when a home method was resolved (homeMethodOop ≠ 0) — a step-point break
   * can be set in it (editable → by class>>selector; doit / non-symbol-list → by
   * method OOP). Drives "Run to Cursor" (#2); false only for an unresolvable frame.
   */
  breakable: boolean;
  label: string;
  line?: number;
  stepPoint?: number;
}

// Exception/halt machinery, trimmed from the TOP of the stack so the debugger
// opens on the user's frame (e.g. `[] in Foo>>bar`) instead of `signal`/`halt`.
// `AbstractException` covers signal/_signal/_signalToDebugger/_executeHandler:
// (instance and class side); the selectors cover Object>>halt and friends.
// `defaultAction`/`_defaultAction` are the unhandled-error path a `doesNotUnderstand:`
// parks in under GCI debug (MessageNotUnderstood>>defaultAction → _defaultAction →
// _signal → signal → doesNotUnderstand: → _doesNotUnderstand:…); trimming them opens
// the debugger on the user's frame (e.g. Executed Code) rather than this machinery.
// `subclassResponsibility`/`subclassResponsibility:` are the abstract-method markers
// (`subclassResponsibility` → `self error:`; the `:` form signals Error 2008 directly).
// Trimming them opens the debugger on the abstract method itself (the frame just below,
// e.g. `LargeNegativeInteger(Integer)>>foo`) — the method T4 offers to implement.
const MACHINERY_SELECTORS = new Set([
  'halt',
  'halt:',
  'pause',
  'error:',
  'signal',
  'signal:',
  'defaultAction',
  '_defaultAction',
  'subclassResponsibility',
  'subclassResponsibility:',
]);
// Kernel block-invocation selectors that appear as transcript-capture-wrapper
// glue at the BOTTOM (the doit evaluates its blocks via these).
const BLOCK_EVAL_SELECTORS = new Set([
  'value',
  'value:',
  'value:value:',
  'value:value:value:',
  'ensure:',
  'ifCurtailed:',
  'on:do:',
]);

// GemStone rtErrUncontinuable (ErrorSymbols #rtErrUncontinuable → 6011): raised
// when execution is asked to continue past an uncontinuable point — e.g. trying
// to single-step *over* an unhandled `halt`/error. The step drives the signal to
// `_uncontinuableError` rather than returning, so the user must Resume or
// Terminate instead. ("Not trappable with Exceptions" per the kernel.)
const GS_ERR_UNCONTINUABLE = 6011;

/** What an ordinary step answers with ("Single-step breakpoint encountered"): not an error. */
const GS_ERR_SINGLE_STEP = 6002;

/** True when a frame is exception-signalling / halt machinery. */
export function isExceptionMachinery(f: RawFrame): boolean {
  return (
    f.definingClassName === 'AbstractException' ||
    f.selector.startsWith('doesNotUnderstand') ||
    f.selector.startsWith('_doesNotUnderstand') ||
    f.selector.startsWith('_signal') ||
    MACHINERY_SELECTORS.has(f.selector)
  );
}

/**
 * Filter a raw stack down to what's worth showing: trim exception/halt
 * machinery from the top, and collapse the whole transcript-capture wrapper at
 * the bottom to the single "Executed Code" doit frame. Mid-stack frames are
 * never removed. Always keeps ≥1 frame.
 *
 * The bottom collapse is *anchored on the deepest `Executed Code` frame* (the
 * doit) rather than on the literal last frame — because GemStone leaves a
 * `<Reenter marker>` (and sometimes other cruft) *below* the doit. We keep that
 * one doit frame, drop everything beneath it, and drop the contiguous glue
 * above it (the doit's own block frames, which also read as "Executed Code",
 * plus block-eval kernel frames like `ensure:`/`value`) up to the first real
 * user frame.
 *
 * Heuristic, and deliberately conservative — it only trims at the two ends, so
 * an unrecognised stack degrades to "shows a couple extra frames", never to
 * dropping real user frames.
 */
export function filterStack(raws: RawFrame[]): RawFrame[] {
  if (raws.length <= 1) return raws;

  // Top: drop a contiguous run of machinery frames (never the whole stack).
  let top = 0;
  while (top < raws.length - 1 && isExceptionMachinery(raws[top])) top++;
  const kept = raws.slice(top);

  // Bottom: find the deepest doit (Executed Code) frame, if any.
  let doitIdx = -1;
  for (let i = kept.length - 1; i >= 0; i--) {
    if (kept[i].isExecutedCode) {
      doitIdx = i;
      break;
    }
  }
  if (doitIdx === -1) return kept; // no wrapper (e.g. a breakpoint in a method)

  // Walk up over the contiguous wrapper glue (doit's block frames + block-eval
  // kernel frames) to the first real user frame; keep [user…] + the one doit.
  let u = doitIdx - 1;
  while (u >= 0 && (kept[u].isExecutedCode || BLOCK_EVAL_SELECTORS.has(kept[u].selector))) u--;
  return [...kept.slice(0, u + 1), kept[doitIdx]];
}

export class DebuggerPanel {
  private static panels = new Map<number, Set<DebuggerPanel>>();
  /** sessionId → processes of closed Debuggers whose clear has not finished. */
  private static processesBeingCleared = new Map<number, Set<bigint>>();
  /**
   * Highlight for the selected frame's current step point in the companion
   * source editor — the standard debugger "focused stack frame" colour, boxed
   * and on the overview ruler. It marks just the step-point token (NOT the whole
   * line), so a line with several sends shows exactly where execution paused.
   * One type shared by all panels (a decoration type is a style, not per-editor).
   *
   * Dark themes use the standard `editor.focusedStackFrameHighlightBackground`
   * theme colour. In LIGHT themes that colour is a very faint translucent yellow
   * — and since we mark only the step-point token (not the whole line) it nearly
   * vanishes — so the `light` override gives a stronger, more opaque fill plus a
   * solid dark-goldenrod border to clearly box the paused token.
   */
  /**
   * The purple wash the panel carries, extended to the companion source editor —
   * the two halves of the column are one thing, and the source is as much a live
   * artifact of the halt as the stack is.
   *
   * A decoration is the only per-editor surface an extension has: VS Code offers
   * no scoped background colour (`workbench.colorCustomizations` would repaint
   * EVERY editor). So this is a whole-line wash over the document's lines, which
   * means the empty space below the last line stays plain — a limit of the
   * mechanism, not a choice. Deliberately weak, and a flat translucent purple
   * rather than a theme colour so it composites the same way over any theme: it
   * has to sit under the step-point highlight and the inline-value overlay
   * without muddying either.
   */
  private static readonly sourceTintDecoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: `rgba(${ACCENT_RGB}, ${WASH_STRENGTH})`,
  });

  private static readonly stepPointDecoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('editor.focusedStackFrameHighlightBackground'),
    border: '1px solid',
    borderColor: new vscode.ThemeColor('editor.focusedStackFrameHighlightBackground'),
    borderRadius: '2px',
    overviewRulerColor: new vscode.ThemeColor('editor.focusedStackFrameHighlightBackground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
    light: {
      backgroundColor: 'rgba(255, 197, 0, 0.45)',
      borderColor: '#b8860b',
      overviewRulerColor: '#b8860b',
    },
  });

  /**
   * Inline-value overlay (#5): a dim, inlay-hint-styled annotation appended at
   * end-of-line showing each referenced variable's value. Styling lives on the
   * type; the per-line text (`after.contentText`) and hover are supplied per
   * decoration. `textDecoration` is the standard CSS-injection escape hatch to
   * shrink the font and give the chip a little padding (there's no first-class
   * font-size field on a decoration attachment). Off unless the user toggles it.
   */
  private static readonly inlineValueDecoration = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor('editorInlayHint.foreground'),
      backgroundColor: new vscode.ThemeColor('editorInlayHint.background'),
      fontStyle: 'normal',
      textDecoration: 'none; font-size: 0.85em; padding: 0 4px; border-radius: 4px;',
    },
  });

  // ── Read-only source for frames with no gemstone:// editor ──────────
  // "Executed Code" doits (no class at all) and methods whose class isn't in the
  // session's symbol list (so no dictName → no gemstone:// URI) are served
  // read-only through a content provider (never dirty, no "Untitled-N" pileup)
  // keyed by a per-session+method virtual URI.
  private static readOnlySources = new Map<string, string>();
  private static providerRegistered = false;

  /**
   * The Call-Stack-vs-Variables split, as a CSS width for the stack pane
   * (`--stack-basis`). Remembered across panels for the lifetime of this VS Code
   * window so a resize sticks from one debugger to the next; the webview also
   * persists it via getState/setState so it survives a webview reload. (Full
   * cross-restart persistence would need globalState — deferred.) Default 60%.
   */
  private static savedStackBasis = '60%';

  /**
   * Whether the inline-value overlay (#5) is on. Off by default — it can clutter
   * a large method — and toggled per source pane via the editor-title button.
   * Remembered window-wide (like `savedStackBasis`) so the choice carries from
   * one debugger to the next.
   */
  private static savedInlineValuesEnabled = false;
  /** Window-remembered inline-value mode (see `inlineValuesPerLine`). */
  private static savedInlineValuesPerLine = false;

  /**
   * Whether the evaluate pane's tab is unselected (the pane put away). Remembered across panels for
   * this window (and webview-side via getState/setState) like the stack/variables split.
   *
   * Starts SELECTED: the pane is one row — expression, buttons, answer — so putting it away buys
   * back a line rather than the block it used to be, and there is no reason to make you pick the tab
   * before you can type.
   */
  private static savedEvalCollapsed = false;

  /**
   * The companion source group's fraction of its column, remembered across
   * debugger opens for this window so the user's drag of the panel↔source
   * divider sticks. Unlike the two webview splitters (which we own and can read
   * on drag-end), this is an editor-group split VS Code owns: there's no resize
   * event, so we sample it with `vscode.getEditorLayout` on a low-frequency timer
   * while the panel is open, and feed it to `carveDebuggerColumn` on the next
   * open. Undefined until first sampled → planDebuggerGrid's ~1/3 default.
   */
  private static savedSourceRatio: number | undefined;

  /**
   * Workspace-state key + handle for reaping orphaned companion source tabs.
   *
   * The companion source editor is a real text-editor tab (a `gemstone://`
   * method or our `gemstone-debug:` doc), which VS Code persists and restores
   * across a window close. So if the window is closed while a debugger is
   * open, `dispose()` → `closeSourceEditors()` can't win the shutdown race (the
   * async tab close isn't persisted), and the source tab comes back next launch
   * orphaned — and broken, since there's no live session to resolve `gemstone://`.
   *
   * The panel itself is handled separately, by a serializer that closes whatever
   * VS Code restores (see declineRestoredPanels) — that is what retires the empty
   * group the panel came back into. This reap is only about the source tabs.
   *
   * Fix: keep the set of currently-open debugger source URIs in `workspaceState`
   * (rewritten as the union of all live panels whenever it changes; emptied on
   * clean dispose). On the next activation `initSourceTabCleanup` closes whatever
   * is left over — exactly the tabs a window-close-with-debugger-open orphaned —
   * then re-arms a fresh set. Tracking only our own URIs means a System Browser
   * tab the user opened independently is never touched.
   */
  private static orphanState: vscode.Memento | undefined;
  private static readonly ORPHAN_SOURCE_KEY = 'jasper.debugger.orphanSourceUris';

  /**
   * The extension's install directory, for the panel's tab icon. Set once at
   * activation (`initSourceTabCleanup`); undefined in tests, where the panel
   * simply opens without an icon.
   */
  private static extensionPath: string | undefined;

  /**
   * The tab icon: the gem with a pause bar, in VS Code's debugging orange. A
   * webview tab otherwise looks exactly like a source-editor tab, which is the
   * confusion this removes — the panel and its companion source sit in the same
   * column, one above the other, and their tabs are a glance apart.
   */
  private static tabIcon(): vscode.Uri | undefined {
    const root = DebuggerPanel.extensionPath;
    if (!root) return undefined;
    return vscode.Uri.file(path.join(root, 'resources', 'gemstone-debugger.svg'));
  }

  /**
   * Arm orphan-source-tab cleanup for this window: close any source tab a prior
   * session left open at window close, then re-arm a fresh (empty) set. Call once
   * from `activate()` with `context.workspaceState`.
   */
  static initSourceTabCleanup(state: vscode.Memento, extensionPath?: string): void {
    DebuggerPanel.orphanState = state;
    DebuggerPanel.extensionPath = extensionPath;
    DebuggerPanel.declineRestoredPanels();
    const stored = state.get<PersistedOrphans | string[] | undefined>(
      DebuggerPanel.ORPHAN_SOURCE_KEY,
      undefined,
    );
    // A bare array is what an earlier version wrote (URIs only, before the columns were
    // recorded), so a window upgraded across that change still gets its tabs reaped.
    const orphans: PersistedOrphans = Array.isArray(stored)
      ? { uris: stored, columns: [] }
      : (stored ?? { uris: [], columns: [] });
    // Re-arm immediately; live panels re-populate as they open source editors.
    void state.update(DebuggerPanel.ORPHAN_SOURCE_KEY, undefined);
    DebuggerPanel.orphanColumns = orphans.columns;
    // The layout these numbers were read against. Captured HERE, once, and carried
    // down every path below rather than read again when each retire finally runs:
    // the work below is fire-and-forget, so a slow tab close can land it long after
    // this window's layout stopped being the one the numbers describe.
    const generation = DebuggerPanel.columnLayoutGeneration;
    // The columns are retired even with nothing to reap: a debugger that never showed a
    // source still carved a group, and that group is exactly the one with no tab in it.
    if (orphans.uris.length === 0) {
      void DebuggerPanel.retireOrphanColumns(generation);
      return;
    }
    const wanted = new Set(orphans.uris);
    const closing: Thenable<unknown>[] = [];
    // The columns these tabs are vacating. A reaped source tab leaves the companion
    // source group empty, and that group is no more self-retiring than the panel's —
    // both were emptied during a restore rather than by an ordinary close.
    const vacated = new Set<vscode.ViewColumn>();
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (tab.input instanceof vscode.TabInputText && wanted.has(tab.input.uri.toString())) {
          vacated.add(group.viewColumn);
          closing.push(vscode.window.tabGroups.close(tab));
        }
      }
    }
    void Promise.all(closing)
      .catch(() => {})
      .then(async () => {
        for (const column of vacated) {
          await DebuggerPanel.retireEmptyGroup(column, generation);
        }
        await DebuggerPanel.retireOrphanColumns(generation);
      });
  }

  /**
   * The columns a debugger held when the window last closed, read back at activation.
   * Kept until they are retired rather than consumed on the spot, because the panel's
   * own tab is closed by the serializer — which VS Code calls AFTER activate() — so a
   * sweep that ran only at activation would find the panel's group still occupied.
   */
  private static orphanColumns: number[] = [];

  /**
   * Bumped each time a debugger carves a fresh column pair. Both empty-group sweeps
   * capture it and abandon their remaining passes if it moves, because everything
   * they hold is a column NUMBER and a carve invalidates those two ways over: VS Code
   * renumbers columns positionally as groups open and close, so the number no longer
   * denotes the group it was captured for — and the pair's companion source group is
   * carved EMPTY, which is exactly the shape a sweep closes. Without the check, a
   * retire left over from activation (it polls for up to ~1.7s) could take away the
   * source pane of a debugger opened while it was still waiting.
   */
  private static columnLayoutGeneration = 0;

  /**
   * Retire whichever of the last window's debugger columns came back empty. Safe to
   * call more than once: retireEmptyGroup only closes a group with nothing in it.
   *
   * `generation` is the layout the columns were read against, passed in rather than
   * read here. Reading it here would re-authorize a call that has slipped: this runs
   * from fire-and-forget chains, so it can start after a debugger has recarved the
   * grid — and then every number it holds names a group it was not recorded for.
   */
  private static async retireOrphanColumns(generation: number): Promise<void> {
    for (const column of DebuggerPanel.orphanColumns) {
      await DebuggerPanel.retireEmptyGroup(column, generation);
    }
  }

  /**
   * Close the group in `column` once it is empty, and only while it is.
   *
   * VS Code retires a group of its own accord when the group's last editor closes —
   * during ordinary use. A group emptied while the window is still coming up does not
   * get that treatment, and neither does one that was never occupied (which is why
   * closeEmptyGroups exists for the carve). Both are how a debugger's column outlived
   * the debugger.
   *
   * Retried on a short back-off because the tab close it follows is asynchronous: the
   * group can still report the tab for a tick or two after dispose() returns. Gives up
   * quietly, and never closes a group that has an editor in it — if the user has put
   * something there in the meantime, or VS Code has already retired it, there is
   * nothing to do and nothing of theirs is at risk. It also abandons the rest of its
   * back-off if a debugger carves a pair while it waits, since the column number it
   * holds no longer means what it meant (see columnLayoutGeneration).
   *
   * Why this POLLS while closeEmptyGroups waits: the difference is what each one has
   * to go on, not two guesses at the same duration. closeEmptyGroups runs on the
   * dispose path, where WE issued the tab closes and hold the promise for them, so it
   * awaits that promise and sweeps the moment it settles; its deadline is not a guess
   * at when the closes land but a ceiling on how long one DIRTY tab's modal save
   * prompt may hold up the rest of the teardown, after which it sweeps what is already
   * empty and sweeps again when the prompt is finally answered. This one runs on the
   * restore path, where the closes are VS Code's own — the serializer's dispose and
   * whatever the window restore is still doing — and there is no promise to await, so
   * a back-off is the only signal available. Collapsing them would mean either polling
   * a close we could have awaited, or awaiting a promise that does not exist.
   */
  private static async retireEmptyGroup(
    column: vscode.ViewColumn | undefined,
    generation: number,
  ): Promise<void> {
    // A debugger that carved a pair since `column` was read off the layout renumbered the
    // columns, and one of the groups it now names is that debugger's empty source pane: give up
    // rather than close somebody else's group.
    await closeEmptyPane(column, () => DebuggerPanel.columnLayoutGeneration === generation);
  }

  /**
   * Close any debugger panel VS Code restores, so the column it occupied goes with
   * it instead of coming back as a blank pane.
   *
   * A debugger carves its own column out of the editor grid (carveDebuggerColumn):
   * the panel group on top, the companion source group below. Closing the panel
   * normally retires both — dispose closes the source tabs and then sweeps its own
   * groups once empty. Closing the WINDOW with a debugger open is the one path where
   * none of that runs: dispose cannot win the shutdown race, which is why the
   * source tab is reaped on the next launch instead (see ORPHAN_SOURCE_KEY).
   *
   * The group was the half that reap never covered. VS Code persists the editor
   * LAYOUT regardless of what was in it, so the panel's group came back — empty,
   * because a webview is dropped unless a serializer claims it. And VS Code only
   * retires a group when its last *editor closes*; a group restored empty never had
   * one close, so nothing took it away. It then survived every later F5, and shifted
   * the ViewColumn numbers along for the next debugger that tried to carve a column.
   *
   * Registering a serializer that immediately disposes what it restores puts that
   * case back on the ordinary path: the tab is restored, closed, and its group is
   * retired by VS Code itself — one mechanism instead of a second cleanup that has
   * to guess at column numbers after the fact.
   *
   * It declines rather than revives because there is nothing to revive TO. The panel
   * showed a process suspended at a halt; that process died with the session when
   * the window closed, so a restored panel could only be a picture of a stack that
   * no longer exists, with every button on it broken. Note this disposes the raw
   * WebviewPanel and never builds a DebuggerPanel around it — the normal dispose
   * path would try to clear a stack on a session that was never opened.
   */
  private static declineRestoredPanels(): void {
    if (DebuggerPanel.restoreDeclinerRegistered) return;
    DebuggerPanel.restoreDeclinerRegistered = true;
    vscode.window.registerWebviewPanelSerializer(DEBUGGER_VIEW_TYPE, {
      deserializeWebviewPanel(panel: vscode.WebviewPanel): Thenable<void> {
        // Read the column BEFORE disposing: a disposed WebviewPanel throws rather than
        // answering. Closing the tab is not enough on its own — VS Code retires a group
        // when its last editor closes during ordinary use, but a group emptied while the
        // window is still restoring keeps its place, which is the blank pane this is all
        // about. So the group is retired here as well.
        const column = panel.viewColumn;
        // The layout both retires below are entitled to act on — read before the
        // dispose that starts them, and not again afterwards (see retireOrphanColumns).
        const generation = DebuggerPanel.columnLayoutGeneration;
        panel.dispose();
        // Its own column when VS Code reports one — during deserialization it may not
        // yet — and then the columns recorded before the window closed, which is what
        // covers the companion source group as well. This runs after activate(), so it
        // is also the pass at which the panel's own group is finally empty.
        return DebuggerPanel.retireEmptyGroup(column, generation).then(() =>
          DebuggerPanel.retireOrphanColumns(generation),
        );
      },
    });
  }
  /** Guards against a second registration, which VS Code rejects for one view type. */
  private static restoreDeclinerRegistered = false;

  /**
   * Rewrite the persisted orphan set as the union of every live panel's open
   * source URIs. Called after any panel opens/closes a source tab so the set
   * always reflects what's currently open — if the window dies abruptly, the
   * leftover set is exactly what needs reaping next launch. No-op until armed.
   */
  private static persistLiveSourceUris(): void {
    const state = DebuggerPanel.orphanState;
    if (!state) return;
    const uris = new Set<string>();
    // The carved columns go with them. A window close cannot be raced — dispose loses
    // it, which is why this set is rewritten continuously rather than at shutdown — so
    // anything the next launch needs has to already be on disk when the window dies.
    // The columns are that: the panel's group and the companion source group, which are
    // what the next launch has to retire. Without them the source group is unreachable,
    // because the carve creates it EMPTY: a debugger closed with no source ever shown
    // leaves a group with no tab to reap and no record of where it was.
    const columns = new Set<number>();
    for (const set of DebuggerPanel.panels.values()) {
      for (const dbg of set) {
        for (const u of dbg.shownSourceUris) uris.add(u);
        for (const u of dbg.dnuMethodUris) uris.add(u);
        for (const c of [dbg.panelGroupColumn, dbg.sourceGroupColumn]) {
          if (c !== undefined) columns.add(c);
        }
      }
    }
    const orphans: PersistedOrphans | undefined =
      uris.size || columns.size
        ? { uris: Array.from(uris), columns: Array.from(columns) }
        : undefined;
    void state.update(DebuggerPanel.ORPHAN_SOURCE_KEY, orphans);
  }

  private static ensureReadOnlySourceProvider(): void {
    if (DebuggerPanel.providerRegistered) return;
    DebuggerPanel.providerRegistered = true;
    vscode.workspace.registerTextDocumentContentProvider(READONLY_SOURCE_SCHEME, {
      provideTextDocumentContent: (uri: vscode.Uri) =>
        DebuggerPanel.readOnlySources.get(uri.toString()) ?? '',
    });
  }

  /** Stash a frame's read-only source and return its virtual URI; `title` is the tab label. */
  private static stashReadOnlySource(
    sessionId: number,
    methodOop: bigint,
    title: string,
    source: string,
  ): vscode.Uri {
    DebuggerPanel.ensureReadOnlySourceProvider();
    // Path titles the tab; query keeps each method distinct.
    const uri = vscode.Uri.from({
      scheme: READONLY_SOURCE_SCHEME,
      path: title,
      query: `session=${sessionId}&method=${methodOop}`,
    });
    DebuggerPanel.readOnlySources.set(uri.toString(), source);
    return uri;
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly sessionId: number;
  private disposables: vscode.Disposable[] = [];
  /** Last fetched (filtered) stack, cached so copy/select need not re-query. */
  private frames: DisplayFrame[] = [];
  /**
   * The UN-filtered raw stack from the same fetch. `filterStack` collapses a
   * doit's wrapper/block frames into a single "Executed Code" frame, discarding
   * the frame execution actually stopped in — so the highlight path consults
   * these to find the true stop frame (see `stopFrameLevel`).
   */
  private rawFrames: RawFrame[] = [];
  private static stops = 0;
  private static activations = 0;
  /** Names this stop, so marks meant for it never land on another (see frameMarks.ts). */
  private stopId = String(++DebuggerPanel.stops);
  private marks: FrameMarks | undefined;
  /** Orders the open Debuggers by when the user was last in each. */
  private lastActive = ++DebuggerPanel.activations;
  /**
   * Last known column of the companion source group — a fallback only. VS Code
   * RENUMBERS ViewColumns positionally whenever groups come and go (an emptied
   * group collapsing is enough), so a number captured at open time goes stale
   * silently and then points at somebody else's group. Everything that needs a
   * column asks `panelGroupColumn` / `sourceGroupColumn` for a live one instead.
   */
  private sourceColumn: vscode.ViewColumn | undefined;

  /**
   * The panel's column as last reported while it was alive.
   *
   * A disposed WebviewPanel doesn't answer questions about itself — VS Code's
   * `viewColumn` getter throws `Webview is disposed` from the moment dispose()
   * sets its flag, which is BEFORE onDidDispose fires. So anything running
   * during or after teardown (dispose itself, and the next debugger reading this
   * panel out of the registry) has to work from a remembered value.
   */
  private cachedPanelColumn: vscode.ViewColumn | undefined;

  /**
   * Where the debugger's two halves are RIGHT NOW.
   *
   * The panel knows its own column and keeps knowing it across renumbering, so
   * it's the anchor — until it's disposed, after which the last value it gave us
   * is all there is. The source group is the pair's second leaf, which is always
   * the column straight after the panel's; a live source editor confirms it when
   * there is one.
   */
  private get panelGroupColumn(): vscode.ViewColumn | undefined {
    if (!this.disposed) {
      const live = this.panel.viewColumn;
      if (live !== undefined) this.cachedPanelColumn = live;
    }
    return this.cachedPanelColumn;
  }
  private get sourceGroupColumn(): vscode.ViewColumn | undefined {
    const live = this.sourceEditor?.viewColumn;
    if (live !== undefined) return live;
    // Through the getter, never `this.panel` directly: this is read during
    // teardown, when the panel throws rather than answering.
    const panel = this.panelGroupColumn;
    // The pair's second leaf is the column after the panel's. Where the carve
    // declined there is no such group yet, so `showTextDocument` has VS Code
    // create it on demand and the source arrives in a column of its own beside
    // the debugger rather than below it. That costs a column, but both halves
    // stay on screen — which the panel's OWN column cannot do: a group shows one
    // tab at a time, so the source would cover the debugger and leave frames to
    // be clicked in a panel that is no longer visible.
    if (panel !== undefined) return panel + 1;
    return this.sourceColumn;
  }
  /**
   * Resolves once the carve has settled — with the panel/source column pair in
   * the editor grid, or with the decline that leaves VS Code to create the
   * source group on demand (see `sourceGroupColumn`). Every source open awaits
   * it, so the source editor opens into a group that is already there at the
   * right size wherever it can, instead of splitting one on the fly and landing
   * wherever the split happened to go.
   */
  private gridReady: Promise<void> = Promise.resolve();
  /**
   * True until the panel's first self-measurement has been acted on. The source
   * pane is pushed down to fit the panel exactly once, as the debugger opens;
   * every later render reports its size too, and is ignored (see fitPanelToContent).
   */
  private fitPending = true;
  /**
   * The most recent companion source editor. Its live `.viewColumn` is the
   * authoritative current column of the source group at dispose time — VS Code
   * renumbers ViewColumns positionally as groups are added/removed (e.g. when a
   * enhanced inspector opens Beside), so the captured `sourceColumn` number can go
   * stale. We read this editor's column when closing so the right group matches.
   */
  private sourceEditor: vscode.TextEditor | undefined;
  /** Low-frequency sampler of the source-group ratio (see savedSourceRatio); cleared on dispose. */
  private layoutSampler: ReturnType<typeof setInterval> | undefined;
  /**
   * Inspectors opened from this debugger's Variables pane — whichever kind the
   * session routes to. They're artifacts of this debugger, so they're closed
   * when it closes (see dispose).
   */
  private openedInspectors = new Set<InspectorHandle>();
  /** The editor currently carrying the step-point highlight, if any. */
  private decoratedEditor: vscode.TextEditor | undefined;
  /**
   * Every editor carrying the accent wash; all of them are cleared when the
   * panel closes. A Set, not a single reference: the companion source editor and
   * a new-method template editor are different editors, both washed, and either
   * can outlive the panel — one of them would keep a debugger's colouring with
   * no debugger behind it.
   */
  private tintedEditors = new Set<vscode.TextEditor>();
  /** Whether this panel's inline-value overlay (#5) is currently shown. */
  private inlineValuesEnabled = DebuggerPanel.savedInlineValuesEnabled;
  /** Inline-value mode: false = once at first use (default), true = every reference. */
  private inlineValuesPerLine = DebuggerPanel.savedInlineValuesPerLine;
  /** The editor currently carrying the inline-value overlay, if any. */
  private inlineDecoratedEditor: vscode.TextEditor | undefined;
  /**
   * The current overlay's per-line variables and frame, so the inline-value
   * HoverProvider (#5 Phase 2) can serve the value+edit-pencil hover on demand.
   * A registered HoverProvider is used rather than the decoration's `hoverMessage`
   * because command-links only fire from provider hovers, not decoration hovers.
   */
  private inlineHoverByLine = new Map<number, InlineVar[]>();
  private inlineHoverLevel: number | undefined;
  /**
   * Editable in-scope variables for the shown frame, keyed by source name → write
   * target. Drives click-to-edit: while the overlay is on, a mouse click on one of
   * these names in the source opens its set-value prompt. Built in
   * `updateInlineValues`; empty when the overlay is off (so clicks behave normally).
   */
  private inlineEditableByName = new Map<string, { kind: 'instvar' | 'temp'; index: number }>();
  /**
   * The selected frame's variable groups, cached so toggling the inline overlay
   * (or its mode) re-renders from memory instead of re-running N blocking
   * getObjectPrintString round-trips per click. Keyed by server level; dropped
   * when the stack moves (refresh) or a value is edited (set/revert).
   */
  private varGroupsCache: { level: number; groups: VarGroup[] } | undefined;
  /**
   * True when the source pane currently shows a method (its line 0 is a selector
   * signature) rather than executed code — so the overlay skips the signature's
   * keyword-arg declarations. Set by revealFrameSource.
   */
  private shownFrameIsMethod = false;
  /** Virtual read-only source URIs this panel stashed (pruned on dispose). */
  private stashedSourceKeys = new Set<string>();
  /** Every source URI shown in the companion editor (closed on dispose). */
  private shownSourceUris = new Set<string>();
  /** Server level of the currently-selected frame (drives edit-and-continue). */
  private selectedServerLevel: number | undefined;
  /**
   * The `gemstone://` URI of the selected frame's source IFF it is an editable
   * method — set by revealFrameSource, cleared for read-only (doit) frames.
   * Saving this exact document triggers edit-and-continue for the selected frame.
   */
  private editableSourceUri: string | undefined;
  /**
   * The URI the companion editor currently shows for the selected frame — the
   * editable `gemstone://` method OR the read-only `gemstone-debug:` doit source.
   * Set by revealFrameSource for BOTH. "Run to Cursor" uses it to confirm the
   * cursor refers to the selected frame's source before mapping it.
   */
  private shownFrameSourceUri: string | undefined;
  /**
   * When the suspended process is parked on a `doesNotUnderstand:`, the info
   * needed to offer "Create #<selector> in <Class>" — re-detected whenever the
   * stack is (re)fetched, undefined otherwise. Drives the webview's Create button.
   */
  private dnuInfo: debug.DnuInfo | undefined;
  /**
   * While a create-method-from-DNU template is being edited, the `gemstone://`
   * new-method URI of that template, and the server level of the frame that made
   * the failed send. Saving the template (a clean compile) restarts that sender
   * frame so the send re-dispatches into the freshly-created method.
   */
  private pendingDnuMethodUri: string | undefined;
  private pendingDnuSelector: string | undefined;
  /**
   * While an "Implement in <class>" template is being edited: the `gemstone://`
   * URI being edited (a new-method template, or the real method when editing an
   * existing one), the selector, and the target class (for the save message).
   * Saving (a clean compile) just refreshes + explains — option B, no auto-trim;
   * the new method is used on the NEXT send of the selector.
   */
  private pendingOverrideUri: string | undefined;
  private pendingOverrideSelector: string | undefined;
  /** The class the pending override is being implemented in (for the save message). */
  private pendingOverrideTargetClass: string | undefined;
  /** Set when the chosen target is shadowed by a more-specific subclass impl;
   *  surfaced after save so the user understands why a new send still won't reach
   *  the method they just implemented higher up the chain. */
  private pendingOverrideShadowedBy: string | undefined;
  /**
   * Set for a T4 (subclassResponsibility) implement: the server level of the
   * frame that SENT the abstract method (the caller). Unlike a plain override
   * (option B), an abstract method that's on the stack won't dispatch into the
   * new method on a bare Resume — its activation already returned to the abstract
   * stub — so on a clean save we re-enter this sender (when re-enterable) so the
   * send re-dispatches into the concrete method. Undefined for a normal override.
   */
  private pendingOverrideReEnterSenderLevel: number | undefined;
  /**
   * When the suspended process is parked on a `subclassResponsibility` (an abstract
   * method that should have been overridden in a concrete subclass), the info
   * needed to offer "Implement #<selector>" (T4). Re-detected whenever the stack is
   * (re)fetched, undefined otherwise. Drives the webview's Implement button.
   */
  private subclassRespInfo: SubclassRespInfo | undefined;
  /**
   * Suppresses the "Implement #sel" button once a T4 implement is underway/resolved
   * for the SAME parked subclassResponsibility (mirrors `dnuSuppressed`). Reset when
   * a trim rebuilds the stack (a genuinely new abstract-method stop may then appear).
   */
  private srSuppressed = false;
  /**
   * Suppresses the "Create #sel" button once a create is underway or resolved, so
   * it never reappears for the SAME parked doesNotUnderstand: (the method now
   * exists, but the suspended process still has the DNU frame on its stack). Reset
   * when a successful trim rebuilds the stack (a genuinely new DNU may then appear).
   */
  private dnuSuppressed = false;
  /**
   * gemstone:// URIs of DNU method templates this panel opened AND the methods
   * they compile to — closed on dispose regardless of column (we created them, so
   * unlike a shared method open in the System Browser they're safe to close).
   */
  private dnuMethodUris = new Set<string>();
  /**
   * True once the TOP frame's method has been recompiled in place but could not
   * be re-entered (GemStone has no primitive to reset the top-of-stack IP — see
   * editAndContinue). The suspended top activation is then stale: continuing or
   * stepping it via GciTsContinueWith / gciStep… does NOT return (it hangs the
   * gem, freezing the whole extension host — confirmed 2026-06-22). So while this
   * is set, Resume/Step are refused with guidance; it clears the moment a trim
   * (Restart a deeper frame / deep edit-and-continue) rebuilds the stack.
   */
  private staleTopActivation = false;
  /**
   * True once the process has hit an uncontinuable state (GemStone error 6011 —
   * e.g. a step drove an unhandled `halt`/error to `_uncontinuableError`). The
   * process is then dead-ended: neither Resume nor Step can recover it (each
   * retry just re-signals 6011 and GemStone grows the exception-chain message),
   * so while set we refuse both with a Terminate-only banner and make NO further
   * GCI call. Cleared by a trim (Restart a deeper frame / deep edit-and-continue),
   * which rebuilds the stack from a fresh activation.
   */
  private uncontinuable = false;
  /** The GemStone error the process is stopped at, '' after a step or restart that hit none.
   *  `errorMessage` is the banner, which also carries the Debugger's own notices. */
  private stopError: string;
  /** Reads under way for the Assistant. Each holds the session, so a frame picked meanwhile
   *  cannot be shown until it ends. */
  private assistantReads = 0;
  private pickedDuringRead = false;
  /**
   * True while a non-blocking GCI operation (step / trim) is in flight. Only one
   * GciTsNb… call may be outstanding per session, and overlapping a blocking
   * Resume on top of one is illegal — so step/resume/restart are ignored while
   * set. Cleared when the operation settles (resolve / reject / cancel).
   */
  private nbBusy = false;
  /**
   * Cancel handle for the in-flight non-blocking op. Set from the nb runner's
   * `onStart` while a cancellable op runs; calling it stops the op, soft break
   * first, and the runner stops waiting if the op is still going. Drives the in-panel Cancel button
   * (which the webview shows only while the busy spinner is up). Undefined when
   * nothing cancellable is running.
   */
  private activeNbCancel: (() => void) | undefined;
  /** Cancel was clicked for the current op; later clicks do nothing. */
  private cancelRequested = false;
  private closeRequested = false;
  /** Fired by close(): an op still waiting for the session is then never started. */
  private readonly closing = new AbortController();
  /** Fired by dispose(): ends a wait to close. */
  private readonly gone = new AbortController();
  /** A close is waiting for a stopped run to let go of the session. */
  private waitingToClose = false;
  /**
   * A stopped Resume has yet to report how it ended. It reports a turn after letting go of the
   * session, and closing in between would leave Run to Cursor's breakpoint set.
   */
  private resumeEndToCome = false;
  /** Set when `create` fails part-way: its caller releases the process, so dispose leaves it. */
  private processReleasedByCaller = false;
  /** Set in dispose() so an in-flight Nb op's continuation skips touching a dead panel. */
  private disposed = false;
  /** Closes this debugger's hold on auto-commit (issue #254): see `open`. */
  private releaseAutoCommit: (finished: boolean) => boolean = () => false;

  /**
   * Variable-revert (single-level undo) state, scoped to the current halt.
   * `undoOriginals` maps a slot key (`level:kind:index`) → the OOP the slot held
   * before its FIRST edit this halt; `undoDirty` is the subset whose value still
   * differs from that original (drives the ↺ revert icon). `undoPinned` is the
   * non-immediate originals pinned against GC through `exportSetPins.ts` —
   * released together (never per-slot, since the export set itself isn't
   * ref-counted) by clearUndoState() on any stack-mutating op and on dispose.
   * The pin registry counts claims, so releasing here cannot unpin an object
   * another holder on this same session still claims: another debugger panel's
   * revert, or an Inspector open on it.
   * See setVariable / revertVariable.
   */
  private undoOriginals = new Map<string, bigint>();
  private undoDirty = new Set<string>();
  private undoPinned: bigint[] = [];

  /**
   * @param onComplete called with the process's result oop when execution
   *   completes via Resume or step-to-completion (e.g. so a halted Display It
   *   can render its result back in the workspace). Omitted when there's no
   *   result to surface (Execute It, or a halt not originating from a doit).
   *   Answering `false` says the result is an error, so the run is not auto-committed.
   * @param onCleared called once the panel has closed and the process it owned
   *   has been cleared, whether or not a result went to `onComplete`.
   * @throws when the panel can't be set up; the caller still owns `gsProcess` then.
   */
  static create(
    session: ActiveSession,
    gsProcess: bigint,
    errorMessage: string,
    onComplete?: (resultOop: bigint) => boolean | void,
    onCleared?: () => void,
  ): DebuggerPanel {
    // Placement is decided here, once, rather than assembled from focus-dependent
    // steps: open into a brand-new group at the END of the grid (an explicit
    // column number — never ViewColumn.Beside, whose direction is the user's
    // `workbench.editor.openSideBySideDirection` setting and which reuses an
    // adjacent group), then reshape that group into the panel/source pair. A
    // second halt joins the column the first one carved instead of growing the
    // grid by an error.
    const shared = DebuggerPanel.liveDebuggerColumns(session.id);
    // A new pair renumbers the grid and adds an empty source group; a second halt
    // joining the column the first carved does neither. See columnLayoutGeneration.
    if (!shared) DebuggerPanel.columnLayoutGeneration++;
    const panelColumn = shared?.panelColumn ?? vscode.window.tabGroups.all.length + 1;
    const panel = vscode.window.createWebviewPanel(
      DEBUGGER_VIEW_TYPE,
      'GemStone Debugger',
      { viewColumn: panelColumn, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    const icon = DebuggerPanel.tabIcon();
    if (icon) panel.iconPath = icon;
    const debugger_ = new DebuggerPanel(
      panel,
      session,
      gsProcess,
      errorMessage,
      onComplete,
      onCleared,
    );
    try {
      // Seed the remembered column from the one we asked for, so teardown has an
      // answer even for a panel that closed before anything read it off the panel.
      debugger_.cachedPanelColumn = panelColumn;
      debugger_.open();
      debugger_.sourceColumn = shared?.sourceColumn ?? panelColumn + 1;
      // The source group must exist (and be sized) before anything opens into it;
      // the webview's `ready` arrives asynchronously, so every source open awaits
      // this rather than racing it. A second halt joins the column the first one
      // carved, so it neither carves nor re-fits.
      debugger_.gridReady = shared ? shared.gridReady : debugger_.carveDebuggerColumn();
      if (shared) debugger_.fitPending = false;
      if (!DebuggerPanel.panels.has(session.id)) {
        DebuggerPanel.panels.set(session.id, new Set());
      }
      DebuggerPanel.panels.get(session.id)!.add(debugger_);
      // Record the columns now, not when a source tab first opens. A debugger closed with
      // the window before it ever showed a source still carved a group, and that group —
      // carved empty, so with no tab to reap — is only reachable next launch if its column
      // was written down while this window was alive.
      DebuggerPanel.persistLiveSourceUris();
      // Single-stepping needs no session-wide setup here: the debugged process
      // started interpreted (GCI_PERFORM_FLAG_INTERPRETED at execution start —
      // GemStone can't step native code, error 6014) and every step/continue
      // perform carries the same flag (STEP_FLAGS in debugQueries).
    } catch (e: unknown) {
      debugger_.processReleasedByCaller = true;
      panel.dispose();
      throw e;
    }
    return debugger_;
  }

  /**
   * Close the panel, terminating the process it owns. An op still running owns
   * the session, so it is cancelled first and the panel closes once it ends.
   */
  close(): void {
    this.closeRequested = true;
    this.closing.abort();
    if (this.nbBusy) this.cancelActiveOp();
    this.closeIfRequested();
  }

  private closeIfRequested(): void {
    if (!this.closeRequested || this.disposed || this.nbBusy) return;
    if (stoppedRunHolds(this.session)) {
      this.closeOnceStoppedRunLetsGo();
      return;
    }
    if (this.resumeEndToCome) return;
    this.panel.dispose();
  }

  /**
   * Not the runner's onAbandonedCollected: that never comes once it stops polling, or gives
   * up, and a notebook cell's Stop calls close() only once. No time limit: closing while the
   * stopped code runs would leave its process behind, since GemStone refuses the clear.
   */
  private closeOnceStoppedRunLetsGo(): void {
    if (this.waitingToClose) return;
    this.waitingToClose = true;
    this.panel.webview.postMessage({
      command: 'banner',
      text:
        'Closing once the code you stopped ends. It is still running on the server: ' +
        'use Force Stop in the notice to end it now.',
    });
    sayStillRunningUnlessItEnds(this.session);
    void whenNoStoppedRunHolds(this.session, this.gone.signal).then(() => {
      this.waitingToClose = false;
      this.closeIfRequested();
    });
  }

  /** The nb options' `onStart`: wire the in-panel Cancel, and honour a close already asked for. */
  private armCancel(cancel: () => void): void {
    this.activeNbCancel = cancel;
    this.setCancellable(true);
    if (this.closeRequested) this.cancelActiveOp();
  }

  /**
   * Whether a Debugger on the session owns `gsProcess`: one open, or one closed whose clear
   * of it has not finished (the clear waits out a run, and would end a new Debugger's process).
   */
  static owns(sessionId: number, gsProcess: bigint): boolean {
    if (DebuggerPanel.processesBeingCleared.get(sessionId)?.has(gsProcess)) return true;
    for (const dbg of DebuggerPanel.panels.get(sessionId) ?? []) {
      if (dbg.gsProcess === gsProcess) return true;
    }
    return false;
  }

  static disposeForSession(sessionId: number): void {
    const set = DebuggerPanel.panels.get(sessionId);
    if (set) {
      for (const dbg of set) dbg.panel.dispose();
      DebuggerPanel.panels.delete(sessionId);
    }
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly session: ActiveSession,
    private readonly gsProcess: bigint,
    // Mutable: resume-into-another-error updates it; step/restart clear it.
    private errorMessage: string,
    private readonly onComplete?: (resultOop: bigint) => boolean | void,
    private readonly onCleared?: () => void,
  ) {
    this.panel = panel;
    this.sessionId = session.id;
    this.stopError = errorMessage;
  }

  /**
   * Everything that can fail while opening. It runs inside `create`'s `try`, and its first step
   * routes the panel's disposal to `dispose`, so a throw anywhere after it releases the
   * auto-commit hold and the listeners taken so far.
   */
  private open(): void {
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    // While the run is halted its half-done work is in the transaction, so nothing may commit
    // it: an evaluate here, a save elsewhere, all wait for the run to finish, and a Terminate
    // commits none of it.
    this.releaseAutoCommit = holdAutoCommit(this.session, 'run finished in the Debugger');
    // The run's work so far never passed through a write hook, so it is owed from the start.
    autoCommitAfterWrite(this.session, 'halted run');
    this.disposables.push(
      new SessionPanelTitle(this.panel, this.sessionId, 'GemStone Debugger'),
      onDidChangeSessionMode(
        () =>
          void this.panel.webview.postMessage({
            command: 'subtitle',
            text: this.sessionSubtitle(),
          }),
      ),
    );
    this.panel.webview.html = this.getHtml();
    // A panel that moves column updates the remembered value while it still can
    // answer, so teardown never has to ask a disposed panel where it was. This
    // covers a PURE renumber (a group closing elsewhere shifting the numbers
    // along), not just a focus change: VS Code recomputes every webview's view
    // state on onDidAddGroup / onDidRemoveGroup / onDidMoveGroup, and the panel
    // fires this event whenever the position it computes differs — which for a
    // renumber is exactly what changed.
    this.panel.onDidChangeViewState(
      () => {
        if (this.disposed) return;
        this.cachedPanelColumn = this.panel.viewColumn ?? this.cachedPanelColumn;
        if (this.panel.active) this.lastActive = ++DebuggerPanel.activations;
      },
      null,
      this.disposables,
    );
    this.panel.webview.onDidReceiveMessage(
      (msg: DebuggerInbound) => this.handleMessage(msg),
      null,
      this.disposables,
    );
    // Edit-and-continue: saving the selected frame's source recompiles it (the
    // gemstone:// FS provider) and then re-enters the recompiled method.
    vscode.workspace.onDidSaveTextDocument(
      (doc) => this.onSourceSaved(doc),
      null,
      this.disposables,
    );
    // Double-click-to-edit (#5 Phase 2): double-clicking an editable variable's
    // name in the companion source (while the inline overlay is on) opens its
    // set-value prompt — a direct selection handler, since hover command-links
    // don't fire here. A single click is left alone (cursor / Run to Cursor).
    vscode.window.onDidChangeTextEditorSelection(
      (e) => this.onSourceSelectionChanged(e),
      null,
      this.disposables,
    );
  }

  /**
   * Double-click-to-edit handler: a double-click selects the whole word, so when
   * the mouse selects an editable in-scope variable's name in this panel's source
   * pane (overlay on), open that variable's set-value prompt. A single click
   * leaves an EMPTY selection and is ignored — the cursor stays put for normal
   * navigation and Run to Cursor (#2).
   */
  private onSourceSelectionChanged(e: vscode.TextEditorSelectionChangeEvent): void {
    if (e.kind !== vscode.TextEditorSelectionChangeKind.Mouse) return; // mouse, not keyboard
    if (!this.inlineValuesEnabled || this.inlineHoverLevel === undefined) return;
    // Compare by document URI, not editor identity — VS Code can hand back a
    // different TextEditor instance for the same view, which a `!==` would miss.
    const uri = this.sourceEditor?.document.uri.toString();
    if (uri === undefined || e.textEditor.document.uri.toString() !== uri) return;
    const sel = e.selections[0];
    if (!sel || sel.isEmpty) return; // single click → leave the cursor
    const word = e.textEditor.document.getText(sel); // the double-clicked word
    const edit = this.inlineEditableByName.get(word);
    if (!edit) return; // not an editable variable
    void this.editInlineValue(this.inlineHoverLevel, edit.kind, edit.index, word);
  }

  private handleMessage(msg: DebuggerInbound): void {
    switch (msg.command) {
      case 'ready': {
        // The page loads again when the panel moves to another window or group: the same stop.
        this.frames = this.fetchStack({ sameStop: true });
        this.dnuInfo = this.detectDnu();
        this.subclassRespInfo = this.detectSubclassResp();
        this.postInit();
        return;
      }
      case 'clearMarks': {
        this.setMarks(undefined);
        return;
      }
      case 'dismissMark': {
        const left = this.marks?.marks.filter((m) => m.frame !== msg.level) ?? [];
        this.setMarks(this.marks && left.length > 0 ? { ...this.marks, marks: left } : undefined);
        return;
      }
      case 'copyStack': {
        // Copy Stack copies the FULL (detailed) stack — short stack on top, then
        // each frame's variable values — the same text Dump Stack writes to file.
        void vscode.env.clipboard.writeText(this.buildDetailedStackText(new Date()));
        return;
      }
      case 'dumpStackToFile': {
        void this.dumpStackToFile();
        return;
      }
      case 'openDumpFile': {
        void this.openDumpFile(msg.path);
        return;
      }
      case 'copyText': {
        void vscode.env.clipboard.writeText(msg.text);
        return;
      }
      case 'copyFrame': {
        const frame = this.frames.find((f) => f.level === msg.level);
        if (frame) void vscode.env.clipboard.writeText(formatFrameForClipboard(frame));
        return;
      }
      case 'selectFrame': {
        // Map the display level the webview reported back to the server level,
        // then drive the source pane AND the variables pane for that frame.
        const frame = this.frames.find((f) => f.level === msg.level);
        if (frame) {
          this.selectedServerLevel = frame.serverLevel;
          if (this.assistantReads > 0) this.pickedDuringRead = true;
          else this.showFrame(frame.serverLevel);
        }
        return;
      }
      case 'evalInFrame': {
        const frame = this.frames.find((f) => f.level === msg.level);
        void this.evalInFrame(frame?.serverLevel, msg.expr, msg.mode ?? 'display');
        return;
      }
      case 'cancelOp': {
        this.cancelActiveOp();
        return;
      }
      case 'resume': {
        this.resume();
        return;
      }
      case 'runToCursor': {
        this.runToCursor(msg.level);
        return;
      }
      case 'terminate': {
        this.panel.dispose();
        return;
      } // dispose → clearStack
      case 'stepOver':
      case 'stepInto':
      case 'stepThrough': {
        void this.step(msg.command, msg.level);
        return;
      }
      case 'restartFrame': {
        const frame = this.frames.find((f) => f.level === msg.level);
        if (frame) void this.restartFrame(frame.serverLevel);
        return;
      }
      case 'createDnuMethod': {
        void this.createDnuMethod();
        return;
      }
      case 'implementInReceiver': {
        void this.implementInReceiver(msg.level);
        return;
      }
      case 'browseFrame': {
        void this.browseFrame(msg.level);
        return;
      }
      case 'implementSubclassResponsibility': {
        void this.implementSubclassResponsibility();
        return;
      }
      case 'setVariable': {
        const frame = this.frames.find((f) => f.level === msg.level);
        this.setVariable(frame?.serverLevel, msg.kind, msg.index, msg.expr);
        return;
      }
      case 'revertVariable': {
        const frame = this.frames.find((f) => f.level === msg.level);
        this.revertVariable(frame?.serverLevel, msg.kind, msg.index);
        return;
      }
      case 'inspectVariable': {
        // Inspect the clicked variable through the shared router — the Enhanced
        // Inspector where the session has it, the basic tabbed one otherwise.
        // Either way it opens beside the debugger and is tracked here so it
        // closes with the debugger, being an artifact of it.
        try {
          const inspector = routeInspect(this.session, BigInt(msg.oop), msg.name);
          this.openedInspectors.add(inspector);
        } catch (e: unknown) {
          logError(this.sessionId, e instanceof Error ? e.message : String(e));
        }
        return;
      }
      case 'maximizePanel': {
        // VS Code has no adaptive sizing for editor groups — it enforces a
        // minimum and clips the rest — so when the column really is too small,
        // the way out is to take the whole editor area for a moment. Toggling
        // it back restores the previous grid, so this costs the user nothing.
        // The click focused this webview's group, which is the one the command
        // acts on, so there's no focus change to wait for here.
        void vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
        return;
      }
      case 'fit': {
        void this.fitPanelToContent(msg.needed, msg.viewport);
        return;
      }
      case 'saveLayout': {
        // Remember the splits (stack-vs-variables width, eval-bar height) so the
        // next panel opens the same way. Each is sent only when it changed.
        if (msg.stackBasis != null) DebuggerPanel.savedStackBasis = msg.stackBasis;
        if (msg.evalCollapsed != null) DebuggerPanel.savedEvalCollapsed = msg.evalCollapsed;
        return;
      }
    }
  }

  /** Post the current (filtered) stack to the webview; it re-renders + re-selects top. */
  private postInit(): void {
    this.panel.webview.postMessage({
      command: 'init',
      errorMessage: this.errorMessage,
      // Send only the display shape; serverLevel stays host-side.
      stack: this.frames.map((f) => ({
        level: f.level,
        label: f.label,
        position: f.position,
        overridable: f.overridable,
        receiverClass: f.receiverClass,
        breakable: f.breakable,
        browsable: f.browsable,
        homeDisplayLevel: f.homeDisplayLevel,
      })),
      // When parked on a doesNotUnderstand:, drive the "Create #sel in Class" button.
      dnu: this.dnuInfo
        ? {
            selector: this.dnuInfo.selector,
            className: this.dnuInfo.className,
            isMeta: this.dnuInfo.isMeta,
          }
        : undefined,
      // When parked on a subclassResponsibility, drive the "Implement #sel" button (T4).
      // The target class is chosen via picker, so only the selector is sent.
      subclassResp: this.subclassRespInfo
        ? { selector: this.subclassRespInfo.selector }
        : undefined,
      marks: this.marks,
    });
  }

  private setMarks(marks: FrameMarks | undefined, reveal = false): void {
    this.marks = marks;
    this.panel.webview.postMessage({ command: 'marks', marks, reveal });
  }

  /** The Debugger stopped at `stopId`, or, with none given, the one the user was last in. */
  private static stoppedAt(sessionId: number, stopId?: string): DebuggerPanel {
    const open = [...(DebuggerPanel.panels.get(sessionId) ?? [])];
    if (open.length === 0) {
      throw new Error('No Debugger is open on this session, so there is no stopped stack.');
    }
    const panel = stopId
      ? open.find((p) => p.stopId === stopId)
      : open.reduce((a, b) => (b.lastActive > a.lastActive ? b : a));
    if (!panel) {
      throw new Error(
        'The Debugger has moved on, or closed, since the Jasper Assistant read that stack. ' +
          'Read the stack again.',
      );
    }
    if (panel.nbBusy) throw new Error('The debugged code is running, so it has no stopped stack.');
    return panel;
  }

  /** The stopped stack for the Jasper Assistant to read, or with `frame` that one frame, read
   *  with `execute` so a slow printString does not freeze VS Code. */
  static async readForAssistant(
    sessionId: number,
    execute: NbQueryExecutor,
    { stopId, frame }: { stopId?: string; frame?: number } = {},
  ): Promise<string> {
    const panel = DebuggerPanel.stoppedAt(sessionId, stopId);
    const readAt = panel.stopId;
    panel.assistantReads++;
    let read: string;
    try {
      read =
        frame === undefined
          ? await panel.listStack(execute)
          : await panel.describeFrame(execute, frame);
    } finally {
      panel.assistantReads--;
      panel.showFramePickedDuringRead();
    }
    if (panel.disposed || panel.nbBusy || panel.stopId !== readAt) {
      throw new Error('The Debugger moved on while its stack was being read. Read it again.');
    }
    return read;
  }

  private showFramePickedDuringRead(): void {
    if (!this.pickedDuringRead || this.assistantReads > 0) return;
    this.pickedDuringRead = false;
    // A step or resume under way selects a frame of its own when it ends.
    if (this.disposed || this.nbBusy || this.selectedServerLevel === undefined) return;
    this.showFrame(this.selectedServerLevel);
  }

  private showFrame(serverLevel: number): void {
    void this.revealFrameSource(serverLevel);
    this.postVariables(serverLevel);
  }

  /** The server levels `frame` stands for, the one it stopped in first: its own, and for "Executed
   *  Code" those of the blocks folded into it, each block once however deep it recursed. */
  private levelsWithin(frame: DisplayFrame): number[] {
    const own = this.rawFrames.find((r) => r.serverLevel === frame.serverLevel);
    if (!frame.isExecutedCode || !own || own.homeMethodOop === 0n) return [frame.serverLevel];
    const topmost = new Map<bigint, number>();
    for (const r of this.rawFrames) {
      if (r.homeMethodOop !== own.homeMethodOop || topmost.has(r.methodOop)) continue;
      topmost.set(r.methodOop, r.serverLevel);
    }
    return [...topmost.values()];
  }

  private async listStack(execute: NbQueryExecutor): Promise<string> {
    const last = this.frames[Math.min(this.frames.length, FRAMES_WITH_VARIABLES) - 1];
    const others = [...(DebuggerPanel.panels.get(this.sessionId) ?? [])]
      .filter((p) => p !== this)
      .map((p) => `stack: ${p.stopId}, stopped with: ${p.stopError}`);
    const { stopId, stopError } = this;
    const frames = this.frames.map((f) => ({ ...f, serverLevels: this.levelsWithin(f) }));
    const dump = last
      ? await execute(
          debug.stackDumpCode(this.gsProcess, {
            throughLevel: last.serverLevel,
            maxFieldChars: LISTED_VALUE_CHARS,
          }),
        )
      : '';
    return stackListing({ stopId, stopError, frames, others }, debug.parseStackDump(dump));
  }

  private async describeFrame(execute: NbQueryExecutor, level: number): Promise<string> {
    const frame = this.frames.find((f) => f.level === level);
    if (!frame) throw new Error(`The stack has no frame ${level}.`);
    const { stopId } = this;
    const raw = this.rawFrames.find((f) => f.serverLevel === frame.serverLevel);
    const homeMethodOop = raw?.homeMethodOop ?? 0n;
    // As revealFrameSource does: "Executed Code" stands for the blocks folded into it, and one of
    // those is where it stopped.
    const stoppedAt = frame.isExecutedCode
      ? this.stopFrameLevel(homeMethodOop, frame.serverLevel)
      : frame.serverLevel;
    const stepPoint = this.rawFrames.find((f) => f.serverLevel === stoppedAt)?.stepPoint;
    const variables: debug.FrameVarRow[] = [];
    for (const level of this.levelsWithin(frame)) {
      const rows = debug.parseFrameVars(
        await execute(debug.frameVariablesCode(this.gsProcess, level)),
      );
      variables.push(...innermost(rows, variables));
    }
    const source =
      homeMethodOop === 0n
        ? { source: '(not available)' }
        : parseStoppedSource(await execute(stoppedSourceCode(homeMethodOop, stepPoint)));
    return frameDetail(stopId, frame, variables, source);
  }

  /** Which of `marks` name a frame of the stack stopped at `stopId`. */
  static resolveMarks(
    sessionId: number,
    stopId: string,
    marks: readonly FrameMark[],
  ): { found: MarkedFrame[]; missing: number[] } {
    return resolveMarks(DebuggerPanel.stoppedAt(sessionId, stopId).frames, marks);
  }

  /** Mark frames of the stack stopped at `stopId`, in place of any marked before, and bring its
   *  Debugger into view without taking the keyboard. */
  static showMarks(sessionId: number, stopId: string, marks: FrameMarks): void {
    const panel = DebuggerPanel.stoppedAt(sessionId, stopId);
    panel.panel.reveal(undefined, true);
    panel.setMarks(marks, true);
  }

  /** Re-walk the (advanced) stack and re-render — used after a step / restart / resume-with-error. */
  private refresh(): void {
    this.invalidateVariablesCache(); // the stack moved — cached values are stale
    this.frames = this.fetchStack();
    this.dnuInfo = this.detectDnu();
    this.subclassRespInfo = this.detectSubclassResp();
    this.postInit();
  }

  /**
   * Detect whether the process is parked on a `doesNotUnderstand:` and, if so,
   * what method the user could create. Best-effort: any failure → undefined (the
   * Create button just doesn't appear).
   */
  private detectDnu(): debug.DnuInfo | undefined {
    // Suppress the Create button while a create is being edited (pendingDnuMethodUri)
    // or after one is resolved for this parked DNU (dnuSuppressed) — the method now
    // exists, but the suspended process still has the doesNotUnderstand: frame, so
    // re-detecting it would wrongly re-offer "Create".
    if (this.pendingDnuMethodUri !== undefined || this.dnuSuppressed) return undefined;
    try {
      return debug.getDoesNotUnderstandInfo(this.session, this.gsProcess);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }

  /**
   * Detect whether the process is parked on a `subclassResponsibility` (T4): scan
   * the RAW stack (pre-trim) for the `subclassResponsibility[:]` marker frame — the
   * frame just below it is the abstract method whose selector should be implemented
   * concretely. Client-side only (no GCI round-trip): the marker, the abstract
   * method's selector + defining class, and the caller's level all come from frames
   * the panel already built. Suppressed while a DNU is offered (DNU takes
   * precedence), while a T4 template is being edited, or once resolved (srSuppressed).
   */
  private detectSubclassResp(): SubclassRespInfo | undefined {
    if (this.dnuInfo || this.srSuppressed || this.pendingOverrideUri !== undefined)
      return undefined;
    const raws = this.rawFrames;
    const srIdx = raws.findIndex(
      (r) => r.selector === 'subclassResponsibility' || r.selector === 'subclassResponsibility:',
    );
    // Need the abstract method frame just below the marker. (srIdx+1 must exist.)
    if (srIdx === -1 || srIdx + 1 >= raws.length) return undefined;
    const abstractFrame = raws[srIdx + 1];
    // Only a real method can be implemented/overridden — never a block or doit.
    if (!abstractFrame.selector || abstractFrame.isBlock || abstractFrame.isExecutedCode)
      return undefined;
    if (!abstractFrame.definingClassName) return undefined;
    const sender = raws[srIdx + 2];
    return {
      selector: abstractFrame.selector,
      abstractServerLevel: abstractFrame.serverLevel,
      senderServerLevel: sender ? sender.serverLevel : -1,
      definingClassName: abstractFrame.definingClassName,
    };
  }

  /**
   * Create-method-from-DNU. Open a `gemstone://` new-method template pre-filled
   * with the unknown selector's signature in the receiver's class, then remember
   * it so the next save (a clean compile) restarts the frame that made the failed
   * send — re-dispatching it into the new method. The user fills in the body.
   */
  /**
   * Build a `gemstone://` method URI with the FS provider's own `buildMethodUri` —
   * the builder it uses for the tab it swaps in after a save — so the strings match
   * and we can recognise (and close) that tab, even for a selector containing '/'.
   * `selector` may be `new-method` for the template URI. Env 0 (no query).
   *
   * Answers undefined when the dictionary name holds a '/' — GemStone accepts
   * `App/Core` as a dictionary name, and a URI path can't carry it. Callers show
   * the banner instead; throwing from here reached a `void`-invoked handler, so
   * the command died with nothing on screen.
   */
  private gemstoneMethodUri(
    dictName: string,
    className: string,
    isMeta: boolean,
    selector: string,
  ): vscode.Uri | undefined {
    try {
      return buildMethodUri({
        kind: 'method',
        sessionId: this.session.id,
        dictName,
        className,
        isMeta,
        category: DNU_METHOD_CATEGORY,
        selector,
        environmentId: 0,
      });
    } catch (e: unknown) {
      logWarning(
        `[GemStone Debugger] no method URI for ${className}>>#${selector} in ${dictName}: ` +
          `${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
  }

  /** The banner for a dictionary whose name a URI path can't carry; `verb` is the
   *  command the user pressed ("create", "implement"). */
  private slashedDictionaryMessage(verb: string, selector: string, dictName: string): string {
    return (
      `Can't ${verb} #${selector}: the dictionary ${dictName} has a '/' in its name, ` +
      "which a method's source URI can't carry. Rename the dictionary to edit its methods here."
    );
  }

  private async createDnuMethod(): Promise<void> {
    const dnu = this.dnuInfo;
    if (!dnu) return;
    if (!dnu.dictName) {
      // No home dictionary → we can't build an editable gemstone:// URI for it.
      this.errorMessage =
        `Can't create #${dnu.selector}: ${dnu.className} isn't in your symbol ` +
        'list, so its source has no home dictionary. Add the class to a dictionary first.';
      this.postInit();
      return;
    }
    // selector 'new-method' makes this the FS provider's new-method template URI.
    const uri = this.gemstoneMethodUri(dnu.dictName, dnu.className, dnu.isMeta, 'new-method');
    // On a clean save the FS provider swaps the template tab to this real method
    // URI — built in the provider's own form, so the strings match and
    // closeSourceEditors actually closes it (else it lingered).
    const compiledUri = this.gemstoneMethodUri(
      dnu.dictName,
      dnu.className,
      dnu.isMeta,
      dnu.selector,
    );
    if (!uri || !compiledUri) {
      this.errorMessage = this.slashedDictionaryMessage('create', dnu.selector, dnu.dictName);
      this.postInit();
      return;
    }
    try {
      await this.openTemplateEditor(uri, buildMethodStub(dnu.selector, dnu.argCount));
      this.pendingDnuMethodUri = uri.toString();
      this.dnuMethodUris.add(uri.toString());
      this.dnuMethodUris.add(compiledUri.toString());
      DebuggerPanel.persistLiveSourceUris();
      this.pendingDnuSelector = dnu.selector;
      // Replace the DNU error with what-to-do guidance — the most visible spot, and
      // the next step is the user's (the original complaint was that nothing said to
      // fill in + save). Use a lightweight banner update (NOT postInit): postInit
      // re-renders the stack and re-selects the top frame, which reopens the frame
      // source in the source column and steals focus from the new-method editor we
      // just opened. The banner update clears the Create button and keeps focus on
      // the new-method tab so the user can type immediately.
      //
      // A banner does NOT end the webview's busy span (the Cancel path posts one
      // mid-op), which is why `createDnuMethod` is not in its SERVER_BOUND set:
      // otherwise this reply strands a spinner until the user saves.
      this.errorMessage =
        `Editing new method #${dnu.selector} below — fill in the body, then save it ` +
        `(Ctrl+S / Cmd+S) to create the method. Then press ${RESUME} to run it.`;
      this.panel.webview.postMessage({ command: 'banner', text: this.errorMessage });
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.errorMessage = `Could not open a method template: ${e instanceof Error ? e.message : String(e)}`;
      this.postInit();
    }
  }

  /**
   * "Implement <selector> in <ReceiverClass>" (T2/T3 override): the selected
   * frame is running a method the receiver INHERITED; open an editor to implement
   * that selector somewhere along the receiver's inheritance chain. The candidate
   * classes (getReceiverClassChain — the receiver's class and every superclass
   * along the lookup chain) and the selector/arg-count come from the frame. For a
   * CLASS receiver that chain is the metaclass one, which runs up through
   * `Object class` and then crosses into `Class`, `ClassDescription`, `Behavior`
   * and `Object` — instance-side entries, and real (if heavy) places to
   * implement, so they are offered rather than withheld. With more than one
   * candidate, a QuickPick lets the user choose where in the hierarchy to
   * implement (the receiver's class is pre-selected); each entry names its side,
   * its home dictionary, whether that dictionary makes it a GemStone base class,
   * and whether it ALREADY implements the selector (see implementTargetRow).
   *
   * For a class that does NOT yet implement it → a pre-filled stub (reuses the
   * create-method-from-DNU template machinery). For one that ALREADY does → its
   * EXISTING source opens (never clobbered with a stub). Either way, on a clean
   * save `finishOverrideMethod` re-enters the SENDER so a Resume re-dispatches the
   * send into the new code (the frame is "reset to that method").
   *
   * SHADOWING: if a SUBCLASS between the receiver and the chosen target already
   * implements the selector, method lookup for this receiver still finds that
   * subclass method, so the re-entered frame shows the subclass — not the new
   * one. We detect that and tell the user why. Degrades with the same in-band
   * error help as the DNU path.
   */
  private async implementInReceiver(displayLevel: number): Promise<void> {
    const frame = this.frames.find((f) => f.level === displayLevel);
    if (!frame || !frame.overridable) return;
    const raw = this.rawFrames.find((r) => r.serverLevel === frame.serverLevel);
    const selector = raw?.selector;
    if (!selector) return;

    let selfOop: bigint;
    try {
      selfOop = debug.getFrameInfo(this.session, this.gsProcess, frame.serverLevel).selfOop;
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.errorMessage = `Could not resolve the receiver of ${frame.label}.`;
      this.postInit();
      return;
    }
    // The class of the frame's `self` — the HOME receiver in a block frame, so a
    // block frame resolves the same chain its method frame would — and every
    // superclass along the lookup chain (the metaclass chain for a class
    // receiver, which crosses into instance-side `Class` and above): each a place
    // the selector could be implemented, flagged with whether it already is.
    const chain = debug.getReceiverClassChain(this.session, selfOop, selector);
    if (chain.length === 0) {
      this.errorMessage = `Could not resolve the receiver's class to implement #${selector}.`;
      this.postInit();
      return;
    }
    await this.pickAndOpenImplementTemplate({
      selector,
      chain,
      contextLabel: `${frame.label}@sv${frame.serverLevel}`,
    });
  }

  /**
   * "Browse" a stack frame (right-click menu): cascade the GemStone Explorer's
   * panes to the class+method actually running in this frame, and open that
   * method's source. Class browsing lives in the Explorer, so this goes through
   * its own `findClass` command rather than opening a System Browser.
   *
   * The target is resolved by method lookup on the receiver (`getBrowseTarget`),
   * so an inherited method opens on its DEFINING class — the source that's really
   * executing — rather than the receiver's concrete class. Degrades through
   * `browseDeclined` — a panel banner AND a toast — for a receiver we can't
   * resolve, a selector not found in the chain, a class outside the user's
   * symbol list, or a cascade the Explorer rejects.
   *
   * A doit frame normally never gets here at all: it carries `browsable: false`,
   * and the webview hides the Browse item for such a frame (see buildFrame and
   * debuggerView's context-menu handler) — there is no class>>selector to land
   * on, so withholding the action beats offering one that only apologises. The
   * check below is the backstop for the two ever disagreeing.
   */
  private async browseFrame(displayLevel: number): Promise<void> {
    const frame = this.frames.find((f) => f.level === displayLevel);
    if (!frame) return;
    const raw = this.rawFrames.find((r) => r.serverLevel === frame.serverLevel);
    if (!raw || raw.isExecutedCode || !raw.selector) {
      this.browseDeclined('Cannot browse this frame — it has no class or method.');
      return;
    }

    let selfOop: bigint;
    try {
      selfOop = debug.getFrameInfo(this.session, this.gsProcess, frame.serverLevel).selfOop;
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.browseDeclined(`Could not resolve the receiver of ${frame.label}.`);
      return;
    }

    const target = debug.getBrowseTarget(this.session, selfOop, raw.selector);
    if (!target) {
      this.browseDeclined(`Could not locate #${raw.selector} to browse it.`);
      return;
    }
    if (!target.dictName) {
      this.browseDeclined(
        `Can't browse #${raw.selector}: ${target.className} isn't in your symbol list.`,
      );
      return;
    }

    // The dictionary goes along with the class name: a name shadowed across two
    // dictionaries would otherwise resolve to whichever entry comes first, which
    // can be a different class of the same name. The session id pins the reveal
    // to the stone this halt is on rather than whichever session is selected now.
    // Promise.resolve, not `.catch` straight off the call: `executeCommand`
    // answers a `Thenable`, which is not promised to be a real Promise.
    void Promise.resolve(
      vscode.commands.executeCommand(
        'gemstone.explorer.findClass',
        target.className,
        this.sessionId,
        target.dictName,
        { selector: raw.selector, isMeta: target.isMeta },
      ),
    ).catch((e: unknown) => {
      // Every other way this method can fail says so in the panel. A rejected
      // command must not be the one exception that reports nothing to the user
      // and surfaces only as an unhandled rejection in the extension host — the
      // Explorer's cascade can reject (it opens documents and resolves a
      // session), and this call is fire-and-forget.
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      if (this.disposed) return;
      this.browseDeclined(`Could not browse ${target.className} >> #${raw.selector}.`);
    });
  }

  /**
   * Report a Browse that could not go anywhere, in BOTH places: the panel's
   * banner, and a toast.
   *
   * The banner alone was missed — Browse moves attention to the Explorer, so a
   * line changing in the pane just looked away from reads as nothing happening.
   * The Inspector's Browse Class already warns with a toast for the same refusal.
   */
  private browseDeclined(message: string): void {
    this.errorMessage = message;
    this.postInit();
    void vscode.window.showWarningMessage(message);
  }

  /**
   * "Implement #<selector>" for a `subclassResponsibility` stop (T4): the process
   * is parked because an abstract method (a `^self subclassResponsibility` stub)
   * was invoked on a concrete subclass that didn't override it. Offer to implement
   * that selector concretely. Reuses the override harness (chain QuickPick + stub),
   * with two differences from T3:
   *  - the candidate chain is BOUNDED at the abstract method's defining class
   *    (you implement at-or-below the abstract class, never above it — a concrete
   *    Object/Number method would defeat the abstract contract for OTHER subclasses);
   *  - on a clean save we re-enter the CALLER (the sender of the abstract method),
   *    because the abstract activation already returned its stub — a bare Resume
   *    wouldn't dispatch into the new method (see finishOverrideMethod / DNU).
   */
  private async implementSubclassResponsibility(): Promise<void> {
    const info = this.subclassRespInfo;
    if (!info) return;
    let selfOop: bigint;
    try {
      selfOop = debug.getFrameInfo(this.session, this.gsProcess, info.abstractServerLevel).selfOop;
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.errorMessage = `Could not resolve the receiver of #${info.selector}.`;
      this.postInit();
      return;
    }
    let chain = debug.getReceiverClassChain(this.session, selfOop, info.selector);
    // Bound the chain at the abstract method's defining class (inclusive).
    const boundIdx = chain.findIndex((c) => c.className === info.definingClassName);
    if (boundIdx >= 0) chain = chain.slice(0, boundIdx + 1);
    if (chain.length === 0) {
      this.errorMessage = `Could not resolve the receiver's class to implement #${info.selector}.`;
      this.postInit();
      return;
    }
    await this.pickAndOpenImplementTemplate({
      selector: info.selector,
      chain,
      contextLabel: `subclassResponsibility #${info.selector}`,
      reEnterSenderLevel: info.senderServerLevel,
    });
  }

  /**
   * Shared tail for T3 (implementInReceiver) and T4 (implementSubclassResponsibility):
   * pick a target class from `chain` (QuickPick when >1; receiver's class
   * pre-selected), then open an editor — a pre-filled stub for a class that doesn't
   * implement the selector, or the EXISTING source for one that does (never
   * clobbered). Records the pending-override state so the next clean save runs
   * `finishOverrideMethod`. `reEnterSenderLevel` (T4 only) makes that save re-enter
   * the caller so the send re-dispatches into the new method.
   */
  private async pickAndOpenImplementTemplate(opts: {
    selector: string;
    chain: debug.ClassHomeInfo[];
    contextLabel: string;
    reEnterSenderLevel?: number;
  }): Promise<void> {
    const { selector, chain, reEnterSenderLevel } = opts;
    // One candidate → go straight in. Several → let the user pick where in the
    // chain to implement (receiver's class first; each marked override vs edit).
    logInfo(
      `[GemStone Debugger] implement #${selector}: chain = ` +
        chain
          .map(
            (c) =>
              `${implementTargetRow(c, selector).label}${c.implementsSelector ? '(impl)' : ''}`,
          )
          .join(' → '),
    );
    let targetIndex = 0;
    if (chain.length > 1) {
      const pick = await vscode.window.showQuickPick(
        chain.map((c, i) => ({ ...implementTargetRow(c, selector), index: i })),
        {
          placeHolder:
            `Implement #${selector} in which class? ` +
            `(receiver is ${implementTargetRow(chain[0], selector).label})`,
          // The pick is triggered from the webview, which keeps/regains focus —
          // without this the QuickPick loses focus and auto-dismisses before the
          // user can see it (it just flashes). Keep it open until an explicit pick.
          ignoreFocusOut: true,
        },
      );
      if (this.disposed) return; // panel closed while the pick was open
      if (!pick) return; // user cancelled — open nothing
      targetIndex = pick.index;
    }
    const target = chain[targetIndex];
    if (!target.dictName) {
      // No home dictionary → no editable gemstone:// URI (same guard as the DNU path).
      this.errorMessage =
        `Can't implement #${selector}: ${target.className} isn't in your symbol ` +
        'list, so its source has no home dictionary. Add the class to a dictionary first.';
      this.postInit();
      return;
    }

    // Shadowing: the method actually used by this receiver is the FIRST class in
    // the chain (most specific) that implements the selector. If that class is
    // strictly below the chosen target, the new/edited target method is shadowed.
    const activeIndex = chain.findIndex((c) => c.implementsSelector);
    const shadowedBy =
      activeIndex >= 0 && activeIndex < targetIndex ? chain[activeIndex].className : undefined;

    // For a class that already implements the selector, open its EXISTING source
    // (no stub → never clobber a real method). Otherwise open a pre-filled stub.
    const editingExisting = target.implementsSelector === true;
    const compiledUri = this.gemstoneMethodUri(
      target.dictName,
      target.className,
      target.isMeta,
      selector,
    );
    // selector 'new-method' is the FS provider's template URI; for an edit we open
    // the real method URI directly. Built EXACTLY as the provider builds it (see
    // createDnuMethod) so the close-on-dispose match works.
    const openUri = editingExisting
      ? compiledUri
      : this.gemstoneMethodUri(target.dictName, target.className, target.isMeta, 'new-method');
    if (!compiledUri || !openUri) {
      this.errorMessage = this.slashedDictionaryMessage('implement', selector, target.dictName);
      this.postInit();
      return;
    }
    logInfo(
      `[GemStone Debugger] implement #${selector} in ${target.className} ` +
        `(${editingExisting ? 'edit existing' : 'new method'}); from ` +
        `${opts.contextLabel}${shadowedBy ? `; shadowed by ${shadowedBy}` : ''}` +
        `${reEnterSenderLevel !== undefined ? `; re-enter sender sv${reEnterSenderLevel}` : ''}`,
    );
    try {
      await this.openTemplateEditor(
        openUri,
        editingExisting ? undefined : buildMethodStub(selector, selectorArgCount(selector)),
      );
      this.pendingOverrideUri = openUri.toString();
      this.pendingOverrideSelector = selector;
      this.pendingOverrideShadowedBy = shadowedBy;
      this.pendingOverrideTargetClass = target.className;
      this.pendingOverrideReEnterSenderLevel = reEnterSenderLevel;
      this.dnuMethodUris.add(openUri.toString()); // closed with the panel
      this.dnuMethodUris.add(compiledUri.toString());
      DebuggerPanel.persistLiveSourceUris();
      // Banner-only guidance (NOT postInit — that re-selects the top frame and
      // steals focus from the editor we just opened; see createDnuMethod).
      const verb = editingExisting
        ? `Editing existing #${selector} in`
        : `Editing new method #${selector} in`;
      // T4 (re-enter sender): the abstract method is on the stack, so the new method
      // is reached by re-dispatching the send — not "the next send" (T3 / option B).
      const usage =
        reEnterSenderLevel !== undefined
          ? `On a clean save the call to #${selector} is re-dispatched into it (or re-run the expression).`
          : `It's then used on the next #${selector} send.`;
      let text = `${verb} ${target.className} below — edit the body, then save it (Ctrl+S / Cmd+S). ${usage}`;
      if (shadowedBy) {
        text +=
          ` NOTE: ${shadowedBy} already implements #${selector}, so a ${chain[0].className} still ` +
          `uses ${shadowedBy}>>#${selector}, not ${target.className}'s.`;
      }
      this.errorMessage = text;
      this.panel.webview.postMessage({ command: 'banner', text });
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.errorMessage = `Could not open a method template: ${e instanceof Error ? e.message : String(e)}`;
      this.postInit();
    }
  }

  /**
   * After an implement/override method is saved (clean compile).
   *
   * For a plain T3 override (`reEnterSenderLevel` undefined) DON'T auto-restart
   * anything (option B — predictable, no surprising stack jumps): the method now
   * exists and is used on the NEXT send of the selector. The call already on the
   * stack keeps running the method it dispatched to; the user Resumes (later sends
   * use the new one) or re-runs. (An override's send already succeeded into the
   * inherited method, so the current activation is legitimate.)
   *
   * For a T4 subclassResponsibility implement (`reEnterSenderLevel` set) the abstract
   * activation already returned its stub, so a bare Resume would NOT dispatch into
   * the new method — re-enter the CALLER (when it's a re-enterable method frame, like
   * the DNU path) so a Resume re-sends the selector and finds the concrete method;
   * for a workspace/"Executed Code" caller, tell the user to re-run the expression.
   */
  private async finishOverrideMethod(
    selector: string,
    shadowedBy: string | undefined,
    targetClass: string,
    reEnterSenderLevel?: number,
  ): Promise<void> {
    const sel = selector ? `#${selector}` : 'the method';
    const inTarget = targetClass ? ` in ${targetClass}` : '';
    // When a more-specific subclass already implements the selector, the receiver
    // keeps using THAT method — explain why a new send still won't reach this one.
    const shadowNote = shadowedBy
      ? ` NOTE: ${shadowedBy} already implements ${sel}, so ${shadowedBy}>>${sel} still wins for this receiver.`
      : '';

    // T4: re-dispatch from the caller of the abstract method.
    if (reEnterSenderLevel !== undefined) {
      const senderRaw =
        reEnterSenderLevel >= 0
          ? this.rawFrames.find((r) => r.serverLevel === reEnterSenderLevel)
          : undefined;
      if (!senderRaw || senderRaw.isExecutedCode || reEnterSenderLevel <= 1) {
        // Workspace/"Executed Code" (or top) caller — can't be re-entered in place
        // (the kernel trim sends compiledMethodAt: to its nil class), so don't trim.
        this.srSuppressed = true; // the method exists now; don't re-offer Implement
        this.frames = this.fetchStack();
        this.dnuInfo = this.detectDnu();
        this.subclassRespInfo = this.detectSubclassResp();
        this.errorMessage =
          `Saved ${sel}${inTarget} — re-run the expression to dispatch into the new ` +
          `method. (Resume just finishes the abstract stub, which returns the receiver.)${shadowNote}`;
        this.postInit();
        return;
      }
      // A real method caller — re-enter it (non-blocking trim) so the user's Resume
      // re-sends the selector from a clean frame, dispatching into the new method.
      await this.runNb('Implement method', async () => {
        await debug.trimStackToLevelNb(this.session, this.gsProcess, reEnterSenderLevel);
        if (this.disposed) return;
        this.staleTopActivation = false; // the trim rebuilt the stack from a fresh activation
        this.uncontinuable = false;
        this.stopError = '';
        this.srSuppressed = false; // fresh stack — a new abstract stop may legitimately appear
        this.frames = this.fetchStack();
        this.dnuInfo = this.detectDnu();
        this.subclassRespInfo = this.detectSubclassResp();
        this.errorMessage =
          `Saved ${sel}${inTarget} — re-entered the caller. Press ${RESUME} to ` +
          `re-send ${sel} into the new method, or step into it.${shadowNote}`;
        this.postInit();
      });
      return;
    }

    this.dnuSuppressed = false;
    this.frames = this.fetchStack(); // labels/source may have shifted; no trim
    this.dnuInfo = this.detectDnu();
    this.subclassRespInfo = this.detectSubclassResp();
    this.errorMessage =
      `Saved ${sel}${inTarget} — used on the next ${sel} send. ${RESUME} to continue ` +
      '(the call now on the stack finishes with the previously-found version), or re-run the ' +
      `expression.${shadowNote}`;
    this.postInit();
  }

  /**
   * Open a new-method template editor in the companion source group below the
   * panel (the same group frame source opens in), focused so they can type, and
   * replace the FS provider's generic template with `stub` (the real selector
   * signature + a placeholder body). Shares showSourceEditor's column.
   */
  private async openTemplateEditor(uri: vscode.Uri, stub?: string): Promise<vscode.TextEditor> {
    await this.gridReady;
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: this.sourceGroupColumn ?? vscode.ViewColumn.Active,
      preview: false, // a real tab the user edits, not a throwaway preview
      preserveFocus: false, // focus the editor so the user can fill in the body
    });
    this.sourceColumn = editor.viewColumn ?? this.sourceColumn;
    this.sourceEditor = editor;
    // Replace the whole document with the pre-filled stub — but ONLY for a fresh
    // template. When `stub` is omitted (implementing in a class that ALREADY has
    // the selector), leave the FS provider's existing source so we never clobber
    // a real method with a placeholder body.
    if (stub !== undefined) {
      const lastLine = Math.max(0, editor.document.lineCount - 1);
      const end = editor.document.lineAt(lastLine).range.end;
      await editor.edit((b) => b.replace(new vscode.Range(new vscode.Position(0, 0), end), stub));
    }
    this.tintSourceEditor(editor);
    this.shownSourceUris.add(uri.toString()); // closed with the panel
    DebuggerPanel.persistLiveSourceUris();
    return editor;
  }

  /**
   * True if the last compile of `uri` failed — the FS provider left an
   * Error-severity diagnostic (and did NOT rethrow, so the save still fired).
   */
  private recompileFailed(uri: vscode.Uri): boolean {
    return vscode.languages
      .getDiagnostics(uri)
      .some((d) => d.severity === vscode.DiagnosticSeverity.Error);
  }

  /**
   * After a DNU method is created (clean compile), re-enter the frame that made
   * the send so a (user-initiated) Resume re-dispatches into the new method —
   * then leave the process suspended for the user to press Resume. We do NOT
   * auto-resume: resuming the parked doesNotUnderstand: machinery directly
   * (continueExecution / forcing a value) hung the gem and crashed the host.
   *
   * `this.frames[0]` is the topmost user frame (the DNU machinery is trimmed from
   * the display), i.e. the sender. Trimming to it (`trimStackToLevel:`,
   * non-blocking) resets it to its method's first instruction, so the user's next
   * Resume is an ordinary resume of a clean frame — which re-runs the send.
   *
   * A workspace/"Executed Code" sender has no class, so GemStone can't re-enter it
   * (the kernel trim does `oldHome inClass compiledMethodAt:…`, which is sent to
   * nil). The method still exists — tell the user to re-run their expression.
   */
  private async finishDnuMethod(selector: string): Promise<void> {
    const sel = selector ? `#${selector}` : 'the method';
    this.dnuSuppressed = true; // method exists now; never re-offer Create for this DNU
    const sender = this.frames[0];
    // Either way, the user finishes with Resume (▶): GemStone's
    // MessageNotUnderstood>>defaultAction re-performs the now-understood send on
    // resume, so the original expression evaluates to the new method's result.
    // (We never auto-resume — resuming the parked DNU machinery from the save
    // handler hung the gem and crashed the host. Manual Resume is safe.)
    if (!sender || sender.isExecutedCode || sender.serverLevel <= 1) {
      // Workspace/"Executed Code" (or top) sender — can't be re-entered in place
      // (the kernel trim sends compiledMethodAt: to its nil class), so don't trim.
      this.errorMessage = `Created ${sel} — press ${RESUME} to re-run the send into the new method.`;
      this.postInit();
      return;
    }
    // A real method sender — re-enter it (non-blocking trim) so the user's Resume
    // re-runs the send from a clean frame, and they can also step into the method.
    await this.runNb('Create method', async () => {
      await debug.trimStackToLevelNb(this.session, this.gsProcess, sender.serverLevel);
      if (this.disposed) return;
      this.staleTopActivation = false; // the trim rebuilt the stack from a fresh activation
      this.uncontinuable = false;
      this.stopError = '';
      this.dnuSuppressed = false; // fresh stack — a new DNU may legitimately appear
      this.frames = this.fetchStack();
      this.dnuInfo = this.detectDnu();
      this.errorMessage =
        `Created ${sel} — re-entered the frame where it was sent. ` +
        `Press ${RESUME} to run the new method, or step into it.`;
      this.postInit(); // re-selects the re-entered sender frame + shows the banner
    });
  }

  /** Fetch the selected frame's grouped variables and post them. */
  private postVariables(serverLevel: number): void {
    let groups: VarGroup[] = [];
    try {
      groups = this.variablesForFrame(serverLevel);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
    this.panel.webview.postMessage({ command: 'variables', groups });
  }

  /**
   * The selected frame's variable groups, fetched once per (frame, value-state)
   * and cached — the Variables pane AND the inline overlay (#5) share this, so a
   * frame select costs one fetch and toggling the overlay costs none. The cache
   * is invalidated by `invalidateVariablesCache()` when the stack moves or a value
   * is edited.
   */
  private variablesForFrame(serverLevel: number): VarGroup[] {
    if (this.varGroupsCache?.level === serverLevel) return this.varGroupsCache.groups;
    const groups = this.fetchVariables(serverLevel);
    this.varGroupsCache = { level: serverLevel, groups };
    return groups;
  }

  /** Drop the cached variable groups (stack moved, or a value was edited). */
  private invalidateVariablesCache(): void {
    this.varGroupsCache = undefined;
  }

  /**
   * The selected frame's variables, split into Receiver (`self`), Instance
   * variables (the receiver's named instVars), Arguments & Temps (the frame's
   * *named* args/temps), and a collapsed `(stack temps)` group for the synthetic
   * `.tN` eval-stack temporaries (which have no source name). Each row carries its
   * OOP for the dim column + click-to-inspect.
   *
   * One server round trip via `fetchFrameVariables` (the doit gathers every
   * receiver/instVar/arg/temp + printString + oop + write index at once) instead
   * of the old 3 + N blocking calls — so a frame select, and especially toggling
   * the inline overlay, no longer stalls. The server already filters `__vsc` glue
   * and classifies `.tN` stack temps; the edit-index + grouping rules below match
   * the previous per-call build exactly.
   */
  private fetchVariables(serverLevel: number): VarGroup[] {
    const rows = debug.fetchFrameVariables(this.session, this.gsProcess, serverLevel);

    const toRow = (r: debug.FrameVarRow, edit?: VarRow['edit']): VarRow => {
      // Stamp `revertible` only when this slot has been edited away from its
      // original this halt (the webview then shows the ↺ icon).
      const revertible =
        edit && this.undoDirty.has(this.undoKey(serverLevel, edit.kind, edit.index))
          ? true
          : undefined;
      return { name: r.name, value: r.value, oop: r.oop, edit, revertible };
    };
    const byName = (a: VarRow, b: VarRow): number =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

    // `self` (read-only), instVars (editable via `instVarAt:put:`), named
    // args/temps (editable via `_frameAt:tempAt:put:`), and read-only `.tN` stack
    // temps. The server emits the 1-based write index per editable slot; instVars
    // and named temps are alphabetized for findability (each row keeps its own
    // index, so sorting the display never disturbs the write path).
    const receiver = rows.filter((r) => r.group === 'receiver').map((r) => toRow(r));
    const instVars = rows
      .filter((r) => r.group === 'instvars')
      .map((r) => toRow(r, { kind: 'instvar', index: r.index }))
      .sort(byName);
    const argTemps = rows
      .filter((r) => r.group === 'argtemps')
      .map((r) => toRow(r, { kind: 'temp', index: r.index }))
      .sort(byName);
    // The enclosing method's names on a block frame — read-only here, because
    // their write index belongs to the home frame, not this one. Edit them from
    // the home activation's own row in the stack.
    const homeArgTemps = rows
      .filter((r) => r.group === 'homeargtemps')
      .map((r) => toRow(r))
      .sort(byName);
    // Stack temps keep natural order (sorting `.t1/.t10/.t2` would look wrong).
    const stackTemps = rows.filter((r) => r.group === 'stacktemps').map((r) => toRow(r));

    const groups: VarGroup[] = [];
    if (receiver.length > 0) groups.push({ title: 'Receiver', kind: 'receiver', vars: receiver });
    if (instVars.length > 0)
      groups.push({ title: 'Instance variables', kind: 'instvars', vars: instVars });
    if (homeArgTemps.length > 0)
      groups.push({
        title: 'Enclosing method’s Arguments & Temps',
        kind: 'homeargtemps',
        vars: homeArgTemps,
      });
    if (argTemps.length > 0)
      groups.push({ title: 'Arguments & Temps', kind: 'argtemps', vars: argTemps });
    if (stackTemps.length > 0) {
      groups.push({
        title: '(stack temps)',
        kind: 'stacktemps',
        collapsed: true,
        vars: stackTemps,
      });
    }
    return groups;
  }

  /** Variables-pane group titles, keyed by the dump row's group kind. */
  private static readonly DUMP_GROUP_TITLES: Record<debug.StackDumpRow['group'], string> = {
    receiver: 'Receiver',
    instvars: 'Instance variables',
    argtemps: 'Arguments & Temps',
    stacktemps: '(stack temps)',
  };

  /**
   * Gather every displayed frame's variable groups for the detailed stack dump
   * (#10/#11) in ONE server round trip (`fetchStackDump`), then bucket the flat
   * rows back into per-frame, per-group structure. Only run on the explicit Copy
   * Stack / Dump Stack actions, never on the hot path. The doit emits a frame's
   * rows contiguously in group order, so a row simply extends the current group
   * or starts a new one.
   */
  private collectStackDetail(): DetailedStackFrame[] {
    let rows: debug.StackDumpRow[] = [];
    try {
      rows = debug.fetchStackDump(this.session, this.gsProcess);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
    const byLevel = new Map<number, VarGroup[]>();
    for (const r of rows) {
      let groups = byLevel.get(r.serverLevel);
      if (!groups) {
        groups = [];
        byLevel.set(r.serverLevel, groups);
      }
      let group = groups[groups.length - 1];
      if (!group || group.kind !== r.group) {
        group = {
          title: DebuggerPanel.DUMP_GROUP_TITLES[r.group],
          kind: r.group,
          vars: [],
          collapsed: r.group === 'stacktemps' || undefined,
        };
        groups.push(group);
      }
      group.vars.push({ name: r.name, value: r.value, oop: r.oop });
    }
    return this.frames.map((f) => ({ ...f, groups: byLevel.get(f.serverLevel) ?? [] }));
  }

  /** The full detailed-stack text (header + short stack + per-frame variables). */
  private buildDetailedStackText(now: Date): string {
    const subtitle = this.sessionSubtitle();
    const when =
      `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ` +
      `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    const header = ['GemStone Debugger stack dump', subtitle, when].filter(Boolean).join(' — ');
    return formatDetailedStack(this.errorMessage, this.collectStackDetail(), header);
  }

  /**
   * Save the detailed stack (#11) to `~/.jasper/stacks/<timestamp>_<frame>.txt`
   * (the cross-platform extension folder). It deliberately does NOT open the file
   * — repeated dumps would pile up editor tabs — the inline path notice (with its
   * Copy-path button) is the pointer instead. Best-effort: any failure surfaces as
   * an error toast rather than tearing down the panel.
   */
  private async dumpStackToFile(): Promise<void> {
    try {
      const now = new Date();
      const text = this.buildDetailedStackText(now);
      const fileName = stackDumpFileName(this.frames[0]?.label ?? 'stack', now);
      const dir = extensionPathFrom('stacks');
      const filePath = path.join(dir, fileName);
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(filePath, text, 'utf-8');
      if (this.disposed) return;
      // Show the saved path inline in the panel with its own Copy-path button (a
      // full path is too long for the button itself, and selecting it by hand
      // before it cleared was fiddly). It auto-hides after 5s.
      this.panel.webview.postMessage({ command: 'savedNotice', path: filePath });
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      void vscode.window.showErrorMessage(
        `Could not save the stack: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Open a previously-dumped stack file in an editor — invoked when the user
   * clicks the inline path (an explicit, on-demand action, so unlike the dump
   * itself this DOES open a tab). Repeated clicks on the same path reuse the one
   * editor rather than piling up.
   */
  private async openDumpFile(filePath: string): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      if (this.disposed) return;
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      void vscode.window.showErrorMessage(
        `Could not open ${filePath}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Evaluate an expression in the selected frame, in the mode the pane asked for — the same three
   * the Inspector's evaluate tab offers, so the buttons and the Ctrl+K chord mean the same thing in
   * both panels:
   *
   *   display  show the printString in the result row (what bare Enter has always done);
   *   execute  run it for its effect and say so, without printing the answer;
   *   inspect  open the answer in an Inspector, beside the debugger and tracked with it.
   *
   * Inspect takes a different route from the other two: it needs the answer's OOP rather than its
   * printString, so it goes through the blocking `evaluateInFrameToOop` the variable evaluator
   * already uses. That loses the cancel affordance, which is the trade for getting a live object —
   * an expression worth inspecting is one whose value you want, not one you expect to run away.
   */
  private async evalInFrame(
    serverLevel: number | undefined,
    expr: string,
    mode: EvalMode = 'display',
  ): Promise<void> {
    if (serverLevel == null) return;
    if (mode === 'inspect') {
      this.inspectInFrame(serverLevel, expr);
      return;
    }
    if (this.nbBusy) {
      this.notifyBusy('Evaluate');
      return;
    }
    this.nbBusy = true;
    // Reset here, not only in onStart: the blocking frame-setup inside
    // evaluateInFrameNb can fail BEFORE polling starts (so onStart never fires), and
    // a stale flag from a prior cancelled op would mislabel that error as cancelled.
    this.cancelRequested = false;
    // The eval runs non-blocking so a runaway expression doesn't freeze the panel
    // and CAN be cancelled. The in-panel overlay owns cancel (suppressNotification),
    // and onStart marks it cancellable + captures the handle the Cancel button hits.
    let value: string;
    let isError = false;
    try {
      value = await debug.evaluateInFrameNb(this.session, this.gsProcess, expr, serverLevel, {
        suppressNotification: true,
        onStart: (cancel) => this.armCancel(cancel),
        stopWhileWaitingForSession: this.closing.signal,
      });
    } catch (e: unknown) {
      const raw = e instanceof Error ? e.message : String(e);
      if (this.cancelRequested) {
        // The user interrupted this eval. Show a clean header plus the gem's own
        // answer for context, in the eval-result area below the bar (no top-banner
        // error). NbCancelledError means the runner stopped waiting, so the gem
        // gave no answer yet.
        const detail = e instanceof NbCancelledError ? 'the gem is still finishing it' : raw;
        value = `Evaluation Cancelled${detail ? ` — ${detail}` : ''}`;
      } else {
        value = `Error: ${raw}`;
      }
      isError = true;
    } finally {
      this.activeNbCancel = undefined;
      this.nbBusy = false;
      this.setCancellable(false);
      this.closeIfRequested();
    }
    // One that raised commits nothing, but may have written before it did.
    if (isError) announceWriteLanded(this.session);
    else autoCommitAfterWrite(this.session, 'Debugger evaluate');
    if (this.disposed) return;
    // Execute It is run-for-effect: printing the answer is exactly what it is asking not to do, but
    // silence would read as "nothing happened", so it acknowledges instead. An ERROR is still shown
    // in full — that is not the answer, it is the reason there wasn't one.
    const shown = mode === 'execute' && !isError ? 'Executed.' : value;
    this.panel.webview.postMessage({ command: 'evalResult', expr, value: shown, isError });
  }

  /** Inspect It: evaluate in the frame for the answer's OOP and open it through the shared router
   *  (the Enhanced Inspector where the session has it, the basic one otherwise), exactly as the
   *  variables pane's own Inspect does — so it opens beside the debugger and closes with it. */
  private inspectInFrame(serverLevel: number, expr: string): void {
    if (this.nbBusy) {
      this.notifyBusy('Inspect It');
      return;
    }
    try {
      const oop = debug.evaluateInFrameToOop(this.session, this.gsProcess, expr, serverLevel);
      autoCommitAfterWrite(this.session, 'Debugger evaluate');
      const inspector = routeInspect(this.session, BigInt(oop), expr);
      this.openedInspectors.add(inspector);
      if (!this.disposed) {
        this.panel.webview.postMessage({ command: 'evalResult', expr, value: '', isError: false });
      }
    } catch (e: unknown) {
      const raw = e instanceof Error ? e.message : String(e);
      if (this.disposed) return;
      this.panel.webview.postMessage({
        command: 'evalResult',
        expr,
        value: `Error: ${raw}`,
        isError: true,
      });
    }
  }

  /** Tell the webview whether the in-flight busy op can be cancelled (#9). */
  private setCancellable(on: boolean): void {
    if (this.disposed) return;
    this.panel.webview.postMessage({ command: 'cancellable', on });
  }

  /** Webview Cancel button → stop the active nb op (see activeNbCancel). */
  private cancelActiveOp(): void {
    if (!this.activeNbCancel || this.cancelRequested) return;
    this.cancelRequested = true;
    // Acknowledged, since the gem answers the break asynchronously.
    this.flash('Break sent — waiting for the gem to stop…');
    this.activeNbCancel();
  }

  /**
   * Assign a variable from the variable evaluator (T1): evaluate `expr` in the
   * frame, then write the resulting object into the receiver's instVar or the
   * frame's temp. On success, re-fetch ALL variables so every row's printString,
   * OOP (dim column) and GT-Inspect target reflect the new object — the old OOP
   * is stale once the slot points at a different object. On a compile/runtime
   * error nothing is written and the error is sent back so the webview keeps the
   * editor open.
   */
  private setVariable(
    serverLevel: number | undefined,
    kind: 'instvar' | 'temp',
    index: number,
    expr: string,
  ): void {
    if (serverLevel == null) return;
    // Writing is a blocking GCI perform; refuse while a non-blocking step/trim
    // owns the session's single in-flight call.
    if (this.nbBusy) {
      this.notifyBusy('Set variable');
      this.panel.webview.postMessage({
        command: 'setVariableResult',
        ok: false,
        error: 'Busy — try again',
      });
      return;
    }
    const result = this.writeVariableInFrame(serverLevel, kind, index, expr);
    // Success → the host's `postVariables` (inside the write) already re-rendered
    // the pane, which removes the open editor; this ok just confirms it. Failure →
    // keep the editor open and flag the error on it so the expression can be fixed.
    this.panel.webview.postMessage(
      result.ok
        ? { command: 'setVariableResult', ok: true }
        : { command: 'setVariableResult', ok: false, error: result.error },
    );
  }

  /**
   * The shared variable write: evaluate `expr` in the frame, capture+pin the
   * slot's original (for revert), write the new OOP into the instVar / temp, then
   * refresh the Variables pane and inline overlay. Returns `{ ok }` so each caller
   * surfaces failures its own way — the webview pane flags the inline editor
   * (`setVariableResult`), the source-pane inline edit shows an error toast (it has
   * no webview). On failure nothing is written and the pane is NOT re-rendered (so
   * the pane's editor stays open). Callers must guard `nbBusy` first.
   */
  private writeVariableInFrame(
    serverLevel: number,
    kind: 'instvar' | 'temp',
    index: number,
    expr: string,
  ): { ok: boolean; error?: string } {
    try {
      const valueOop = debug.evaluateInFrameToOop(this.session, this.gsProcess, expr, serverLevel);
      const info = debug.getFrameInfo(this.session, this.gsProcess, serverLevel);
      // Capture + pin the slot's pre-edit value BEFORE overwriting it (first edit
      // only), so revert can restore the exact original object.
      this.captureUndoOriginal(serverLevel, kind, index, info);
      if (kind === 'instvar') {
        debug.setInstVar(this.session, info.selfOop, index, valueOop);
      } else {
        debug.setFrameTemp(this.session, this.gsProcess, serverLevel, index, valueOop);
      }
      this.undoDirty.add(this.undoKey(serverLevel, kind, index));
      autoCommitAfterWrite(this.session, 'Debugger variable edit');
      this.invalidateVariablesCache(); // the slot points at a new object — re-fetch
      this.postVariables(serverLevel);
      // The slot now points at a new object — refresh the inline overlay so its
      // value (and hover) track, just like the Variables pane.
      if (this.sourceEditor) this.updateInlineValues(this.sourceEditor, serverLevel);
      return { ok: true };
    } catch (e: unknown) {
      const error = e instanceof Error ? e.message : String(e);
      logError(this.sessionId, error);
      return { ok: false, error };
    }
  }

  /**
   * Edit an inline-overlay variable from its hover `$(edit)` pencil (#5 Phase 2):
   * prompt for a new value (prefilled with the current printString, like the
   * Variables pane's inline editor), then route through the shared
   * `writeVariableInFrame` — so the pane, the inline overlay, undo/revert and the
   * GC-pin all update exactly as a pane edit does. The source pane has no webview,
   * so a rejected expression surfaces as an error toast. Resolved from the hover
   * command args by `editInlineValueForUri`.
   */
  private async editInlineValue(
    serverLevel: number,
    kind: 'instvar' | 'temp',
    index: number,
    name: string,
  ): Promise<void> {
    try {
      if (this.nbBusy) {
        this.notifyBusy('Set variable');
        return;
      }
      // Prefill with the current printString (like the pane), but never let a
      // failed prefetch abort the edit — fall back to an empty box.
      let prefill = '';
      try {
        prefill =
          this.inlineVarsForFrame(serverLevel).find(
            (v) => v.name === name && v.edit?.kind === kind && v.edit?.index === index,
          )?.full ?? '';
      } catch (e: unknown) {
        logError(this.sessionId, e instanceof Error ? e.message : String(e));
      }
      const expr = await vscode.window.showInputBox({
        title: `Set ${name}`,
        prompt: `New value for ${name} — evaluated in the selected frame`,
        value: prefill,
        ignoreFocusOut: true,
      });
      if (expr === undefined) return; // cancelled (Esc / focus-out off)
      const trimmed = expr.trim();
      if (trimmed === '') return; // empty → no-op, matching the pane's editor
      // The prompt is modeless; re-check before the blocking write in case a
      // step/trim claimed the session while it was open.
      if (this.nbBusy) {
        this.notifyBusy('Set variable');
        return;
      }
      const result = this.writeVariableInFrame(serverLevel, kind, index, trimmed);
      if (!result.ok) {
        void vscode.window.showErrorMessage(`Could not set ${name}: ${result.error}`);
      }
    } catch (e: unknown) {
      // A throw here would otherwise be a silent unhandled rejection (the command
      // is invoked via `void`), which reads as "the pencil does nothing".
      const msg = e instanceof Error ? e.message : String(e);
      logError(this.sessionId, msg);
      void vscode.window.showErrorMessage(`Jasper: inline edit of ${name} failed: ${msg}`);
    }
  }

  private undoKey(level: number, kind: 'instvar' | 'temp', index: number): string {
    return `${level}:${kind}:${index}`;
  }

  /**
   * Record (once per slot, this halt) the value a slot holds before its first
   * edit, and pin it against GC so revert can write the exact original object
   * back. Immediates aren't pinned (they can't be collected). `info` is the
   * already-fetched frame contents for `level`.
   */
  private captureUndoOriginal(
    level: number,
    kind: 'instvar' | 'temp',
    index: number,
    info: debug.FrameInfo,
  ): void {
    const key = this.undoKey(level, kind, index);
    if (this.undoOriginals.has(key)) return; // keep the FIRST original
    const originalOop =
      kind === 'instvar'
        ? debug.getInstVarOop(this.session, info.selfOop, index)
        : info.argAndTempOops[index - 1];
    if (originalOop === undefined) return; // defensive: nothing to remember
    this.undoOriginals.set(key, originalOop);
    if (!debug.isSpecialOop(this.session, originalOop)) {
      pins.pinObject(this.session, originalOop);
      this.undoPinned.push(originalOop);
    }
  }

  /**
   * Revert a slot to the value it held before its first edit this halt (the ↺
   * icon). Writes the stored original OOP straight back (no re-evaluation), then
   * refreshes — the row is no longer dirty, so the icon disappears. The pin is
   * NOT released here (the slot re-references the object anyway); pins are freed
   * en masse by clearUndoState(). No-op if the slot has no stored original.
   */
  private revertVariable(
    serverLevel: number | undefined,
    kind: 'instvar' | 'temp',
    index: number,
  ): void {
    if (serverLevel == null) return;
    const key = this.undoKey(serverLevel, kind, index);
    const originalOop = this.undoOriginals.get(key);
    if (originalOop === undefined) return; // nothing recorded for this slot
    // A blocking write can't share the session with an in-flight non-blocking op.
    if (this.nbBusy) {
      this.notifyBusy('Revert variable');
      return;
    }
    try {
      if (kind === 'instvar') {
        const selfOop = debug.getFrameInfo(this.session, this.gsProcess, serverLevel).selfOop;
        debug.setInstVar(this.session, selfOop, index, originalOop);
      } else {
        debug.setFrameTemp(this.session, this.gsProcess, serverLevel, index, originalOop);
      }
      this.undoDirty.delete(key);
      autoCommitAfterWrite(this.session, 'Debugger variable revert');
      this.invalidateVariablesCache(); // slot restored to its original object
      this.postVariables(serverLevel);
      // Keep the inline overlay in step with the reverted value.
      if (this.sourceEditor) this.updateInlineValues(this.sourceEditor, serverLevel);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Drop all variable-revert state and let go of every pinned original — which
   * releases it from the export set only if no other panel on this session is
   * still holding it (see `exportSetPins.ts`). Called on any stack-mutating op
   * (step / resume / restart) and on dispose — once the stack moves, the stored
   * `{level,index}` slots are no longer valid, and we must not leak the
   * session's export set. Best-effort release (a failure here must not break
   * dispose).
   */
  private clearUndoState(): void {
    if (this.undoPinned.length > 0) {
      try {
        pins.unpinObjects(this.session, this.undoPinned);
      } catch (e: unknown) {
        logError(this.sessionId, e instanceof Error ? e.message : String(e));
      }
    }
    this.undoPinned = [];
    this.undoOriginals.clear();
    this.undoDirty.clear();
  }

  /** Resume execution: closes the panel if the process completes, else refreshes on the new error. */
  private resume(): void {
    if (this.guardStaleTopActivation('Resume')) return;
    if (this.guardUncontinuable()) return;
    if (this.nbBusy) {
      this.notifyBusy('Resume');
      return;
    }
    // Leaving this halt: drop revert state + release pinned originals.
    this.clearUndoState();
    void this.resumeUnderOverlay('Resume');
  }

  /**
   * Resume on a worker thread under the busy overlay, past the stops the
   * breakpoint rules decline: VS Code stays responsive however long the run
   * goes, and the overlay's Cancel stops it as anywhere else. `after` runs once
   * the run has ended, whatever the outcome; Run to Cursor clears its temporary
   * breakpoint there.
   */
  private async resumeUnderOverlay(action: string, after?: () => void): Promise<void> {
    // A run still going after Cancel holds the session, which would refuse `after`.
    let afterWhenRunEnds = false;
    await this.runNb(action, async (opts) => {
      try {
        const result = await resumeOnWorker(this.session, this.gsProcess, {
          suppressNotification: true,
          onStart: opts.onStart,
          onTranscript: (text) => appendTranscriptOutput(text),
          onGivenUpSettled: (ended) => {
            this.resumeEndToCome = false;
            if (afterWhenRunEnds) after?.();
            this.afterStoppedRunEnded(ended);
          },
        });
        if (this.disposed) return;
        this.handleContinueResult(result);
      } catch (e: unknown) {
        // Only the banner: the stack would be refused by the busy session, and a
        // full init re-selects the top frame, which calls GemStone for its
        // variables. Both are reloaded once the run ends.
        if (!(e instanceof NbCancelledError && stoppedRunHolds(this.session))) throw e;
        afterWhenRunEnds = true;
        this.resumeEndToCome = true;
        if (this.disposed) return;
        this.errorMessage =
          `${action} cancelled, but the run is still going. ` +
          'Use Force Stop in the notice to end it.';
        this.panel.webview.postMessage({ command: 'banner', text: this.errorMessage });
      } finally {
        if (!afterWhenRunEnds) after?.();
      }
    });
  }

  /** A Resume the user cancelled has ended after all: show where it stopped, or close. */
  private afterStoppedRunEnded(ended: debug.StepResult): void {
    if (this.disposed) return;
    this.handleContinueResult(
      ended.errorNumber === SESSION_SIGNAL_ERROR
        ? { ...ended, errorMessage: 'Stopped by Force Stop.' }
        : ended,
    );
    this.closeIfRequested();
  }

  /**
   * Dispatch the outcome of a Resume or Run to Cursor:
   * close on completion, show the fixed Terminate-only banner if the process is
   * now uncontinuable (6011), else refresh on the new stop. Shared so Run to Cursor
   * lands a hit exactly like a Resume that re-halted.
   */
  private handleContinueResult(result: debug.StepResult): void {
    // Transcript writes buffered during the resumed run are shown now (the
    // completion path drains in onCompleted).
    if (!result.completed) appendTranscriptOutput(drainTranscript(this.session));
    if (result.completed) {
      this.onCompleted(result);
    } else if (result.errorNumber === GS_ERR_UNCONTINUABLE) {
      // The process is dead-ended; don't refresh (that would surface the
      // uncontinuable machinery wall) — show the fixed Terminate-only banner.
      this.markUncontinuable();
    } else {
      this.errorMessage = result.errorMessage || 'GemStone error';
      this.stopError = this.errorMessage;
      this.refresh();
    }
  }

  /**
   * "Run to Cursor" (#2): run until execution reaches the step point nearest the
   * cursor in the companion source pane, then stop there exactly as a halt would —
   * variables, stack and step-point highlight all refresh.
   *
   * Under the cover it's a Resume bracketed by a TEMPORARY step-point breakpoint:
   * we map the cursor to a step point in the selected frame's (editable) home
   * method, `setBreakAtStepPoint:`, continue, then clear that break in a `finally`
   * so it never lingers — whether the run hit it, ran to completion, or stopped
   * elsewhere. The break is cleared ONLY when we own it; if the user already has a
   * persistent breakpoint at that step point we leave it (Run to Cursor must not
   * silently delete the user's break).
   *
   * Two break paths: an editable (`gemstone://`) method → by class>>selector, with
   * a guard so we don't delete the user's own breakpoint; a doit / "Executed Code"
   * (or non-symbol-list) frame → by the home method's OOP (no class>>selector). The
   * home method's `_sourceOffsets` is method-wide (spans nested blocks), so a doit
   * cursor maps to a real step point too. Falls back to a plain Resume (with a
   * brief flash) when there's no usable target.
   */
  private runToCursor(displayLevel: number): void {
    if (this.guardStaleTopActivation('Run to Cursor')) return;
    if (this.guardUncontinuable()) return;
    if (this.nbBusy) {
      this.notifyBusy('Run to Cursor');
      return;
    }

    const target = this.resolveRunToTarget(displayLevel);
    if (!target) {
      this.flash(
        'Run to Cursor: place the cursor on a code line in the source pane — resuming instead.',
      );
      this.resume();
      return;
    }

    // Don't clear a break the USER already set at this step point (editable
    // frames only; a read-only doit can't carry a user line breakpoint).
    const userOwns = target.byName
      ? this.userBreakAt(target.byName.uri, target.byName.actualLine)
      : false;
    const setBreak = (): void => {
      if (target.byName) {
        queries.setBreakAtStepPoint(
          this.session,
          target.byName.className,
          target.byName.isMeta,
          target.byName.selector,
          target.stepPoint,
        );
      } else {
        debug.setBreakAtStepPointByOop(this.session, target.homeMethodOop, target.stepPoint);
      }
    };
    const clearBreak = (): void => {
      if (target.byName) {
        queries.clearBreakAtStepPoint(
          this.session,
          target.byName.className,
          target.byName.isMeta,
          target.byName.selector,
          target.stepPoint,
        );
      } else {
        debug.clearBreakAtStepPointByOop(this.session, target.homeMethodOop, target.stepPoint);
      }
    };

    try {
      setBreak();
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.flash('Run to Cursor: could not set a temporary breakpoint — resuming instead.');
      this.resume();
      return;
    }

    // Leaving this halt: drop revert state + release pinned originals (as Resume).
    this.clearUndoState();
    const releaseBreak = (): void => {
      if (userOwns) return;
      try {
        clearBreak();
      } catch (e: unknown) {
        logError(this.sessionId, e instanceof Error ? e.message : String(e));
      }
    };
    // A stop the rules pass keeps running towards the cursor, so the temporary
    // breakpoint has to outlast that too.
    void this.resumeUnderOverlay('Run to Cursor', releaseBreak);
  }

  /**
   * Resolve the "Run to Cursor" target from the selected frame + the cursor in the
   * companion source editor, or undefined when there's no usable target. Requires
   * the source pane to be showing that frame's source (editable OR read-only doit)
   * so the cursor refers to it. Column-aware via the exact cursor offset.
   *
   * For a read-only doit the displayed source is UNWRAPPED from the transcript-
   * capture glue, so its step-point offsets (stored in WRAPPED coords) are shifted
   * by the stripped prefix — add the shift back to put the cursor in stored coords
   * before mapping. An editable method is shown 1:1 (shift 0). The returned
   * `byName` is present only for an editable method (break by class>>selector with
   * the user-break guard); absent for a doit (break by the home method's OOP).
   */
  private resolveRunToTarget(displayLevel: number):
    | {
        homeMethodOop: bigint;
        stepPoint: number;
        byName?: {
          className: string;
          isMeta: boolean;
          selector: string;
          uri: string;
          actualLine: number;
        };
      }
    | undefined {
    const frame = this.frames.find((f) => f.level === displayLevel);
    if (!frame) return undefined;
    const editor = this.sourceEditor;
    // The cursor only refers to this frame's source when the companion editor is
    // showing it (editable gemstone:// or read-only gemstone-debug:).
    if (
      !editor ||
      this.shownFrameSourceUri === undefined ||
      editor.document.uri.toString() !== this.shownFrameSourceUri
    )
      return undefined;

    const raw = this.rawFrames.find((r) => r.serverLevel === frame.serverLevel);
    if (!raw || raw.homeMethodOop === 0n) return undefined; // an unresolvable <frame N>
    const home = this.resolveHomeMethod(raw.homeMethodOop);

    let rawSource: string;
    let offsets: number[];
    try {
      rawSource = debug.getMethodSource(this.session, raw.homeMethodOop);
      offsets = debug.getSourceOffsetsForMethod(this.session, raw.homeMethodOop);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      return undefined;
    }

    // Source is always shown 1:1 — doits run the user's raw code (no wrapper
    // glue), so displayed and stored coordinates coincide.
    //
    // Resolved through the shared step point resolver, the one home for "which
    // step point is this position", so Run to Cursor here and a breakpoint set
    // in an editor cannot disagree about which token step point 7 is. The
    // stone's offsets are 1-based and everything in that model is 0-based.
    const info: StepPointInfo = {
      source: rawSource,
      offsets: offsets.map((o) => o - 1),
      selectors: [], // only used for underlining, which Run to Cursor never does
      lineStarts: buildLineStarts(rawSource),
    };
    const dispLineOffsets = info.lineStarts;
    const pos = editor.selection.active;
    const dispLineStart = dispLineOffsets[pos.line + 1];
    if (dispLineStart === undefined) return undefined; // cursor past the source (stale editor)
    const cursorOffset = dispLineStart + pos.character;

    const resolved = stepPointAtOffset(info, cursorOffset);
    if (!resolved) return undefined;
    // Back to the stone's 1-based position the rest of this method works in.
    const mapped = { stepPoint: resolved.stepPoint, offset: resolved.offset + 1 };

    if (!home.uriInfo) {
      // Doit / non-symbol-list: break by the method's OOP (no class>>selector).
      return { homeMethodOop: raw.homeMethodOop, stepPoint: mapped.stepPoint };
    }
    // Editable method: break by class>>selector + guard a user line breakpoint.
    // `mapped.offset` is a 1-based stored position == displayed position (shift 0).
    let actualLine = 1;
    for (let l = 1; l < dispLineOffsets.length; l++) {
      if (dispLineOffsets[l] <= mapped.offset - 1) actualLine = l;
      else break;
    }
    return {
      homeMethodOop: raw.homeMethodOop,
      stepPoint: mapped.stepPoint,
      byName: {
        className: home.uriInfo.className,
        isMeta: home.uriInfo.isMeta,
        selector: home.uriInfo.selector,
        uri: this.shownFrameSourceUri,
        actualLine,
      },
    };
  }

  /**
   * True when the user already has an enabled breakpoint on `line` (1-based) of
   * `uri` — so Run to Cursor must NOT clear the step-point break afterward (it's the
   * user's, not our temporary one).
   */
  private userBreakAt(uri: string, line: number): boolean {
    return vscode.debug.breakpoints.some(
      (bp) =>
        bp instanceof vscode.SourceBreakpoint &&
        bp.enabled &&
        bp.location.uri.toString() === uri &&
        bp.location.range.start.line === line - 1,
    );
  }

  /** Post a brief, self-dismissing status flash to the webview (transient; doesn't disturb the error banner). */
  private flash(text: string): void {
    if (this.disposed) return;
    this.panel.webview.postMessage({ command: 'flash', text });
  }

  /**
   * Refuse a Resume/Step when the top activation is stale (its method was
   * recompiled in place and couldn't be re-entered). Continuing/stepping it would
   * hang the gem and freeze the extension host. Returns true if the action was
   * blocked (the caller must bail). The only safe escapes are Restart on a deeper
   * frame (re-enters the recompiled code) or Terminate.
   */
  // Shown whenever the process is uncontinuable (error 6011). Fixed text so
  // retrying Resume/Step never grows GemStone's accumulating exception-chain
  // message — and steers the user to the only thing that works: Terminate.
  private static readonly UNCONTINUABLE_MSG =
    "Execution can't be continued — this stepped into an unhandled halt or error and GemStone " +
    `marked the process uncontinuable (error 6011). Terminate (${SYMBOLS.terminateButton.glyph}) and re-run; Resume and Step ` +
    'cannot recover it. (To pass a halt next time, use Resume instead of Step.)';

  /**
   * Refuse a Resume/Step once the process is uncontinuable (6011). Returns true
   * if the action was blocked (caller must bail). Makes NO GCI call — so a retry
   * can't re-signal 6011 and grow GemStone's exception-chain message. The only
   * escape is Restart a deeper frame (which clears the flag) or Terminate.
   */
  private guardUncontinuable(): boolean {
    if (!this.uncontinuable) return false;
    this.errorMessage = DebuggerPanel.UNCONTINUABLE_MSG;
    this.postInit();
    return true;
  }

  /** Say the process is dead-ended, over the stack it had. */
  private markUncontinuable(): void {
    this.uncontinuable = true;
    this.errorMessage = DebuggerPanel.UNCONTINUABLE_MSG;
    this.renumberUnderAddedFrames();
    this.postInit();
  }

  /**
   * Refusing to continue leaves more of GemStone's own error frames on top of the stack. They are
   * not shown, but every frame below them has a new server level, and one read by its old level
   * answers with another frame's variables.
   */
  private renumberUnderAddedFrames(): void {
    this.invalidateVariablesCache();
    if (this.frames.length === 0) return;
    // Counted from the bottom, and checked on the top frame shown: GemStone's own above it are
    // replaced as well as added to.
    const [topLevel] = this.levelsWithin(this.frames[0]);
    const top = this.rawFrames.find((r) => r.serverLevel === topLevel);
    try {
      const added = debug.getStackDepth(this.session, this.gsProcess) - this.rawFrames.length;
      if (added === 0) return;
      if (this.buildFrame(topLevel + added).methodOop !== top?.methodOop) {
        this.frames = this.fetchStack();
        return;
      }
      const moved = <T extends { serverLevel: number }>(f: T): T => ({
        ...f,
        serverLevel: f.serverLevel + added,
      });
      this.rawFrames = this.rawFrames.map(moved);
      this.frames = this.frames.map(moved);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
  }

  private guardStaleTopActivation(action: string): boolean {
    if (!this.staleTopActivation) return false;
    this.errorMessage =
      `${action} is unavailable: the top frame's method was recompiled, so its ` +
      'suspended activation can no longer be continued (GemStone would hang). Restart a deeper ' +
      'frame to re-enter the recompiled code, or Terminate the process.';
    this.postInit();
    return true;
  }

  /**
   * The process ran to completion (via Resume or step). Hand its result to the
   * onComplete callback (e.g. a halted Display It rendering its value back in
   * the workspace) — BEFORE dispose, while the result oop is still fetchable —
   * then close the panel. A callback that throws (a GCI error printing the
   * result) still lets the commit, the release and the dispose run.
   */
  private onCompleted(result: debug.StepResult): void {
    // Show Transcript output the completing run buffered (harmlessly empty if
    // an onComplete callback drains again).
    appendTranscriptOutput(drainTranscript(this.session));
    let answered: boolean | void = undefined;
    if (result.resultOop != null && this.onComplete) {
      try {
        answered = this.onComplete(result.resultOop);
      } catch (e: unknown) {
        // The run did finish; only showing its result failed.
        const message = e instanceof Error ? e.message : String(e);
        logError(this.sessionId, message);
        void vscode.window.showErrorMessage(
          `Session ${this.sessionId}: the run finished, but its result could not be shown: ${message}`,
        );
      }
    }
    // The run finished, so what it changed is finished work, the same as a Do It that never
    // halted (issue #254): the hold commits it, with whatever was done while it was halted.
    // An answer its caller judges an error is not, as for a cell that never halted.
    const finished = answered !== false;
    if (finished) autoCommitAfterWrite(this.session, 'run finished in the Debugger');
    this.releaseAutoCommit(finished);
    this.panel.dispose();
  }

  /**
   * Step over/into/through, then dispose on completion / else refresh.
   *
   * Steps from the selected (or topmost) USER frame's server level — NOT the
   * process top (level 1). After a `halt`/error the process top is exception/
   * signal machinery (which we filter out of the view); stepping over from a
   * user frame runs that machinery to completion and stops at the next step
   * point in the user code (e.g. the statement after `halt`), which is what the
   * user expects from one Step Over. Stepping from level 1 would instead crawl
   * one step point at a time through the hidden machinery.
   *
   * For a collapsed "Executed Code" doit frame, the displayed level is the
   * DEEPEST doit frame (the doit home), but for wrapped code (Display It /
   * Execute It / Inspect It) the halt is in a nested wrapper block ABOVE it.
   * Stepping from the doit-home level would step OVER the whole user block —
   * running every remaining statement to completion in one Step (the step-at-
   * halt bug: a single Step ran the process to the end). So we step from the
   * TRUE stop frame (the same `stopFrameLevel` the highlight uses) — one Step
   * then advances one user statement, never auto-completing past a halt.
   *
   * Requires native code OFF (codeExecutor toggles it before a debuggable run;
   * the panel holds it off while open) — GemStone can't step native code (error
   * 6014). If a step still hits that, we surface a clear message rather than
   * fail silently. Resume is unaffected.
   */
  private async step(
    command: 'stepOver' | 'stepInto' | 'stepThrough',
    displayLevel?: number,
  ): Promise<void> {
    if (this.guardStaleTopActivation('Step')) return;
    if (this.guardUncontinuable()) return;
    const fn =
      command === 'stepOver'
        ? debug.stepOverNb
        : command === 'stepInto'
          ? debug.stepIntoNb
          : debug.stepThruNb; // "Through" == gciStepThru
    const frame = this.frames.find((f) => f.level === displayLevel) ?? this.frames[0];
    let level = frame?.serverLevel ?? 1;
    // Redirect a step on a collapsed doit frame to its true stop frame (the
    // nested wrapper block where the halt actually is), or one Step at a halt
    // steps over the entire user block to completion. Mirrors revealFrameSource.
    if (frame?.isExecutedCode) {
      const raw = this.rawFrames.find((r) => r.serverLevel === frame.serverLevel);
      if (raw) level = this.stopFrameLevel(raw.homeMethodOop, frame.serverLevel);
    }
    await this.runNb('Step', async (opts) => {
      // Stepping moves the stack → the prior halt's revert slots are now invalid.
      this.clearUndoState();
      // Non-blocking + cancellable: a step that crawls hidden machinery or steps
      // a looping method no longer freezes the extension host (see nbRunner.ts).
      // Forwarding opts wires the in-panel Cancel button for a runaway step.
      const result = await fn(this.session, this.gsProcess, level, opts);
      // The sink buffers Transcript writes while debugging (stepping runs
      // outside clientForwarder mode, whose 2336 would swallow the step) —
      // show whatever this step produced.
      appendTranscriptOutput(drainTranscript(this.session));
      if (this.disposed) return; // panel closed while the step ran
      if (result.completed) {
        this.onCompleted(result);
        return;
      }
      if (result.errorNumber === GS_ERR_UNCONTINUABLE) {
        // Stepping *over* an unhandled halt/error drove its signal to
        // `_uncontinuableError`; the process is now dead-ended. Mark it so
        // Resume/Step are refused (no GCI retry → no growing message), keep the
        // pre-step stack, and steer the user to Terminate.
        this.markUncontinuable();
        return;
      }
      if (result.errorMessage && /native code/i.test(result.errorMessage)) {
        this.errorMessage =
          'Stepping is unavailable while the gem runs native code ' +
          '(GEM_NATIVE_CODE_ENABLED). Use Resume — or run the gem with native code disabled to step.';
        this.postInit(); // show the note; the stack is unchanged
        return;
      }
      this.errorMessage = ''; // stepped to a new point — clear the original halt banner
      this.stopError = result.errorNumber === GS_ERR_SINGLE_STEP ? '' : (result.errorMessage ?? '');
      this.refresh();
    });
  }

  /**
   * Report a failed/cancelled non-blocking op in the panel banner (best-effort —
   * does nothing if the panel was disposed mid-flight). A user cancel (hard
   * break) is surfaced as "<action> cancelled", a session too busy to start it as
   * a passing notice, anything else as a failure.
   */
  private handleNbError(action: string, e: unknown): void {
    if (this.disposed) return;
    if (e instanceof NbSessionBusyError) {
      // Refused before it began, so the stack has not moved, and cannot be read again until the
      // session is free.
      this.flash(`${action} did not start. ${e.message}`);
      this.panel.webview.postMessage({ command: 'busy', on: false });
      return;
    }
    if (e instanceof NbCancelledError) {
      this.errorMessage = `${action} cancelled.`;
      this.stopError = this.errorMessage;
    } else {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.errorMessage = `${action} failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    this.refresh();
  }

  /**
   * Run a non-blocking debugger op (step / trim) under the single-in-flight
   * guard. Owns the `nbBusy` lifecycle in a `finally` so it can NEVER leak — a
   * leaked flag would silently wedge the debugger (every later step/resume/
   * restart becomes a no-op). `op` does the work and its own post-processing; a
   * thrown error (including a user cancel) is surfaced via handleNbError. If an
   * op is already in flight the request is NOT silently dropped — the user is
   * told to retry (otherwise a save-driven edit-and-continue or a click would
   * just vanish).
   */
  private async runNb(action: string, op: (opts: NbRunOptions) => Promise<void>): Promise<void> {
    if (this.nbBusy) {
      this.notifyBusy(action);
      return;
    }
    this.nbBusy = true;
    this.cancelRequested = false; // reset before the op (onStart may not fire if start fails)
    // Hand the op nb options that (a) suppress the 2s toast — the in-panel overlay
    // owns cancel for debugger ops — and (b) wire the in-panel Cancel button: when
    // the op forwards these to its nb call, onStart fires and we mark it cancellable
    // and capture its cancel handle. Ops that don't forward them simply show the
    // spinner with no Cancel button (never a dead button).
    const opts: NbRunOptions = {
      suppressNotification: true,
      onStart: (cancel) => this.armCancel(cancel),
      stopWhileWaitingForSession: this.closing.signal,
    };
    try {
      await op(opts);
    } catch (e: unknown) {
      this.handleNbError(action, e);
    } finally {
      this.activeNbCancel = undefined;
      this.setCancellable(false);
      this.nbBusy = false;
      this.closeIfRequested();
    }
  }

  /** Tell the user another debugger op is still running rather than dropping theirs. */
  private notifyBusy(action: string): void {
    if (this.disposed) return;
    this.errorMessage = `Another debugger operation is still running — wait for it to finish, then retry ${action}.`;
    this.postInit();
  }

  /**
   * Restart the selected frame: re-enter its method from the first statement,
   * keeping the receiver + arguments. GemStone does this via
   * `GsProcess>>trimStackToLevel:` (the same primitive GT's `restartFrameLevel:`
   * uses), which trims the calls made from the frame and resets the new
   * top-of-stack to its method's first instruction.
   *
   * That primitive is a guarded no-op for level 1, and there is no primitive to
   * reset the *top* frame's IP in place — so the absolute top frame can't be
   * restarted. Tell the user instead of silently doing nothing; restart still
   * works on any deeper frame (for a recursive call, restarting the caller frame
   * re-enters the same method one level up).
   */
  private async restartFrame(serverLevel: number): Promise<void> {
    // A block frame can't be restarted on its own — retarget to its home
    // method's activation and re-run the whole home method (GT's behaviour, and
    // the only way to restart a block parked at the very top frame). A non-block
    // frame, or a block whose home has already returned, is left as-is.
    serverLevel = this.homeMethodFrameLevel(serverLevel);
    if (serverLevel <= 1) {
      // Show the notice IN the panel (the banner) — a toast is easy to miss while
      // the webview has focus. It clears on the next step/resume/restart.
      this.errorMessage =
        'Cannot restart the top frame: GemStone can only restart a frame ' +
        'that has called another. Select a deeper frame to restart it.';
      this.postInit();
      return;
    }
    // An Executed Code (doit) frame can't be a restart target: the kernel's
    // trimStackToLevel: does `oldHome inClass compiledMethodAt:…` to reinstall the
    // (possibly recompiled) method, and a doit's home method has a NIL class — so
    // the trim fails with a raw `UndefinedObject doesNotUnderstand`. Guard it with a
    // clear message instead, mirroring the edit-and-continue re-enter guard.
    if (this.rawFrames.find((r) => r.serverLevel === serverLevel)?.isExecutedCode) {
      this.errorMessage =
        'Cannot restart an Executed Code frame — it has no home class for ' +
        'GemStone to reset. Re-run the expression instead.';
      this.postInit();
      return;
    }
    await this.runNb('Restart frame', async (opts) => {
      // The trim rebuilds the stack → revert slots no longer apply.
      this.clearUndoState();
      // Forwarding opts wires the in-panel Cancel button — a trim can run unwind/
      // ensure: blocks (infinite kernel timeout), so a runaway restart is cancellable.
      await debug.trimStackToLevelNb(this.session, this.gsProcess, serverLevel, opts);
      if (this.disposed) return;
      this.staleTopActivation = false; // the trim discarded any stale top activation
      this.uncontinuable = false; // …and a fresh activation is continuable again
      this.stopError = '';
      this.errorMessage = '';
      this.refresh();
    });
  }

  /**
   * Edit-and-continue. The companion source editor IS a real `gemstone://`
   * editor, so saving it already recompiles the method (the FS provider's
   * writeFile). We hook the *post*-save moment: when the saved document is the
   * selected frame's editable source AND the recompile succeeded, re-enter the
   * recompiled method so execution picks up the new code.
   *
   * Only the selected frame's editable source counts — a read-only doit, or a
   * save of some unrelated method, is ignored (`editableSourceUri` gates it).
   *
   * A failed recompile leaves the OLD method installed and an error diagnostic
   * on the URI (the FS provider sets it and does NOT rethrow, so this save still
   * fires) — we detect that and do nothing, so the user just fixes and re-saves.
   */
  private onSourceSaved(doc: vscode.TextDocument): void {
    // Create-method-from-DNU: saving the pre-filled template compiles the new
    // method; on a clean compile, resume so the send re-dispatches into it. A bad
    // compile keeps the pending state so the user can fix the squiggle and re-save.
    if (this.pendingDnuMethodUri !== undefined && doc.uri.toString() === this.pendingDnuMethodUri) {
      if (this.recompileFailed(doc.uri)) return;
      const selector = this.pendingDnuSelector ?? '';
      this.pendingDnuMethodUri = undefined;
      this.pendingDnuSelector = undefined;
      this.dnuInfo = undefined; // the method now exists
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- FIXME: needs investigation before deciding void vs .catch; the sibling override branch below uses void, but confirm finishDnuMethod can't reject outside runNb's internal handling first
      this.finishDnuMethod(selector);
      return;
    }

    // Implement-in-receiver (override): saving the template creates the method in
    // the chosen class; on a clean compile we just refresh + explain (no trim —
    // option B). A bad compile keeps the pending state for a re-save.
    if (this.pendingOverrideUri !== undefined && doc.uri.toString() === this.pendingOverrideUri) {
      if (this.recompileFailed(doc.uri)) return;
      const selector = this.pendingOverrideSelector ?? '';
      const shadowedBy = this.pendingOverrideShadowedBy;
      const targetClass = this.pendingOverrideTargetClass ?? '';
      const reEnterSenderLevel = this.pendingOverrideReEnterSenderLevel;
      this.pendingOverrideUri = undefined;
      this.pendingOverrideSelector = undefined;
      this.pendingOverrideShadowedBy = undefined;
      this.pendingOverrideTargetClass = undefined;
      this.pendingOverrideReEnterSenderLevel = undefined;
      void this.finishOverrideMethod(selector, shadowedBy, targetClass, reEnterSenderLevel);
      return;
    }

    if (this.editableSourceUri === undefined || this.selectedServerLevel === undefined) return;
    if (doc.uri.toString() !== this.editableSourceUri) return;
    // The recompile failed if the FS provider left an error diagnostic on the URI
    // (it sets one and does NOT rethrow, so this save still fires) — then we leave
    // the old method installed and do nothing; the user fixes and re-saves.
    if (this.recompileFailed(doc.uri)) return;
    void this.editAndContinue(this.selectedServerLevel);
  }

  /**
   * Re-enter the (just-recompiled) selected frame's method. Reuses the restart
   * mechanism: `trimStackToLevel:` installs the recompiled home method on the
   * frame and resets it to its method's first instruction (the running activation
   * still held the OLD GsNMethod and could not continue on it). Execution then
   * flows into the new code on the next step/resume.
   *
   * Same GemStone limitation as Restart Frame: the primitive is a guarded no-op
   * for the absolute top frame (level 1), so an edit there can't be re-entered in
   * place — we tell the user instead of silently doing nothing. (After a halt/
   * error the user's frame is normally below the trimmed signal machinery, so its
   * server level is ≥ 2 and edit-and-continue works.)
   */
  private async editAndContinue(serverLevel: number): Promise<void> {
    // A block frame's editable source IS its home method (revealFrameSource
    // points editableSourceUri there), so the save already recompiled the home
    // method — re-enter at the home method's activation, not the block, to pick
    // up the new code. Mirrors restartFrame; a non-block frame is left as-is.
    serverLevel = this.homeMethodFrameLevel(serverLevel);
    if (serverLevel <= 1) {
      // The top method is now recompiled but its activation can't be re-entered;
      // mark it stale so Resume/Step refuse to continue it (would hang the gem).
      this.staleTopActivation = true;
      this.errorMessage =
        'Saved and recompiled — but GemStone cannot re-enter the top frame in ' +
        'place, so its suspended activation can no longer be continued. Restart a deeper frame ' +
        'to re-enter the recompiled code, or Terminate the process. (Resume/Step are disabled.)';
      this.postInit();
      return;
    }
    await this.runNb('Edit-and-continue', async () => {
      await debug.trimStackToLevelNb(this.session, this.gsProcess, serverLevel);
      if (this.disposed) return;
      this.staleTopActivation = false; // the trim rebuilt the stack from a fresh activation
      this.uncontinuable = false; // …which is continuable again
      this.stopError = '';
      this.errorMessage = '';
      this.refresh();
    });
  }

  /**
   * Open the selected frame's source in the companion editor docked *below* the
   * panel, and highlight the step point the IP is on.
   *
   * Two source kinds:
   *  - a class>>selector method → the real `gemstone://` editor (full editing,
   *    senders/implementors, breakpoint gutters);
   *  - an "Executed Code" / doit frame (no home dictionary) → a read-only
   *    virtual editor showing the executed source (so these frames still show
   *    their code rather than opening nothing).
   *
   * Resolution is lazy (only the selected frame, on demand) — the cheap stack
   * listing already happened on `ready`, so the expensive URI/source resolution
   * (review #6) is deferred to here. Everything is best-effort: a failure to
   * open one frame's source must never tear down the debugger.
   */
  private async revealFrameSource(level: number): Promise<void> {
    try {
      const info = debug.getFrameInfo(this.session, this.gsProcess, level);
      // Block frames share their home method's source; resolve from the home
      // method (blocks aren't dictionary entries) but keep the frame's own
      // method+ip for the position (matches buildFrame's naming/position split).
      const { homeMethodOop } = debug.getMethodBlockInfo(this.session, info.methodOop);
      // Same classification as buildFrame's label (C3): a frame the stack list
      // shows as a method must never open as "Executed Code", and vice-versa.
      const home = this.resolveHomeMethod(homeMethodOop);

      let uri: vscode.Uri;
      let methodForOffsets: { className: string; isMeta: boolean; selector: string } | undefined;
      // For a read-only view we still highlight the step point from the frame's
      // method OOP. Doits run the user's raw code, so the displayed source is
      // always the stored source and offsets apply 1:1.
      let readOnlyOffsetMethodOop: bigint | undefined;
      const editableUri = home.uriInfo
        ? buildMethodSourceUri(this.session.id, home.uriInfo)
        : undefined;
      // uriInfo is retested so the compiler knows it isn't undefined below.
      if (home.uriInfo && editableUri) {
        // In the symbol list → the real editable gemstone:// editor.
        uri = editableUri;
        methodForOffsets = {
          className: home.uriInfo.className,
          isMeta: home.uriInfo.isMeta,
          selector: home.uriInfo.selector,
        };
        // Saving this document triggers edit-and-continue for the selected frame.
        this.editableSourceUri = uri.toString();
      } else {
        // A read-only doit / non-symbol-list method can't be edited-and-continued.
        this.editableSourceUri = undefined;
        // No gemstone:// URI: show the source read-only, exactly as stored —
        // doits run the user's raw code, so there is no wrapper glue to strip.
        // Title by the method when we have one, so a non-symbol-list method
        // isn't mislabelled "Executed Code".
        //
        // Source AND offsets come from the HOME method, never the block's own
        // GsNMethod. A block's `_sourceOffsets` covers only its own step points,
        // but `_stepPointAt:` reports the frame's step point in HOME-method
        // numbering — so pairing a home step point with a block's short offsets
        // array overruns it (undefined) and the highlight collapses to the line.
        // The home method's offsets include every block's step points, so they
        // line up. (This mirrors the editable path, which uses home offsets.)
        const source = debug.getMethodSource(this.session, homeMethodOop);
        readOnlyOffsetMethodOop = homeMethodOop;
        const title = home.isExecutedCode
          ? 'Executed Code'
          : `${home.definingClassName}>>#${home.selector}`;
        uri = DebuggerPanel.stashReadOnlySource(this.session.id, homeMethodOop, title, source);
        this.stashedSourceKeys.add(uri.toString());
      }

      // Remember what the source pane is showing for this frame (editable or
      // read-only doit), so "Run to Cursor" can confirm the cursor refers to it.
      this.shownFrameSourceUri = uri.toString();
      // A method's line 0 is its selector signature (skip its arg declarations in
      // the overlay); an executed-code doit's line 0 is real code.
      this.shownFrameIsMethod = !home.isExecutedCode;
      const editor = await this.showSourceEditor(uri);

      // For a collapsed "Executed Code" doit frame, the displayed level is the
      // deepest doit frame, but execution actually stopped in a nested wrapper
      // block above it (Display It / Execute It / Inspect It). Query the step
      // point from the true stop frame so the marker lands on the user's halt
      // rather than the wrapper glue. Other frames show un-collapsed, so they
      // stop where they display (highlightLevel === level).
      const highlightLevel = home.isExecutedCode
        ? this.stopFrameLevel(homeMethodOop, level)
        : level;
      let highlightInfo = info;
      if (highlightLevel !== level) {
        try {
          highlightInfo = debug.getFrameInfo(this.session, this.gsProcess, highlightLevel);
        } catch {
          /* keep the displayed frame's info for the line fallback */
        }
      }

      // Highlight the current step point: from class>>selector offsets for an
      // editable method, or from the method OOP for a read-only doit.
      const range = methodForOffsets
        ? this.stepPointRange(editor.document, highlightInfo, highlightLevel, methodForOffsets)
        : readOnlyOffsetMethodOop !== undefined
          ? this.stepPointRange(
              editor.document,
              highlightInfo,
              highlightLevel,
              undefined,
              readOnlyOffsetMethodOop,
            )
          : undefined;
      // Clear a stale highlight if the source moved to a different editor.
      if (this.decoratedEditor && this.decoratedEditor !== editor) {
        this.decoratedEditor.setDecorations(DebuggerPanel.stepPointDecoration, []);
      }
      if (range) {
        editor.setDecorations(DebuggerPanel.stepPointDecoration, [range]);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      } else {
        editor.setDecorations(DebuggerPanel.stepPointDecoration, []);
      }
      this.decoratedEditor = editor;
      // Refresh the inline-value overlay for the frame now shown (#5). No-op
      // when the user hasn't toggled it on.
      this.updateInlineValues(editor, level);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Render (or clear) the inline-value overlay (#5) on `editor` for the frame at
   * `serverLevel`. Reuses the same `fetchVariables` round trip as the Variables
   * pane, flattens the editable groups (receiver / instVars / args & temps — the
   * synthetic stack temps have no source name, so they're skipped) into the
   * in-scope set, and decorates each source line that references one of them.
   * Off → just clears any existing overlay. Best-effort: a failed fetch leaves
   * the source clean rather than throwing on the hot path.
   */
  private updateInlineValues(editor: vscode.TextEditor, serverLevel: number): void {
    if (this.inlineDecoratedEditor && this.inlineDecoratedEditor !== editor) {
      this.inlineDecoratedEditor.setDecorations(DebuggerPanel.inlineValueDecoration, []);
      this.inlineDecoratedEditor = undefined;
    }
    if (!this.inlineValuesEnabled) {
      editor.setDecorations(DebuggerPanel.inlineValueDecoration, []);
      this.inlineHoverByLine.clear();
      this.inlineEditableByName.clear();
      this.inlineHoverLevel = undefined;
      return;
    }
    try {
      const vars = this.inlineVarsForFrame(serverLevel);
      const lines = editor.document.getText().split('\n');
      const overlay = computeInlineValueLines(lines, vars, {
        perLine: this.inlineValuesPerLine,
        signatureLine: this.shownFrameIsMethod,
      });
      // Record this frame's overlay so the HoverProvider can serve the full-value
      // hover for a hovered line (the decoration carries only the rendered `after`
      // text). Also index the editable variables by name for click-to-edit.
      this.inlineHoverByLine = new Map(overlay.map((o) => [o.line, o.vars]));
      this.inlineEditableByName = new Map(vars.filter((v) => v.edit).map((v) => [v.name, v.edit!]));
      this.inlineHoverLevel = serverLevel;
      const decorations: vscode.DecorationOptions[] = overlay.map((o) => {
        const line = editor.document.lineAt(o.line);
        return {
          range: new vscode.Range(line.range.end, line.range.end),
          // `padCh` left-pads each annotation so they align in one right-hand
          // column, out of the way of the code (see computeInlineValueLines).
          renderOptions: { after: { contentText: o.label, margin: `0 0 0 ${o.padCh}ch` } },
        };
      });
      editor.setDecorations(DebuggerPanel.inlineValueDecoration, decorations);
      this.inlineDecoratedEditor = editor;
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * The inline-value hover for `line` of the source `uriStr`: each variable's full
   * (un-truncated) printString, plus a hint that editable ones can be set by
   * clicking their name. Undefined when the overlay is off, the hovered document
   * isn't this panel's live source, or the line has no annotated variable.
   */
  private inlineHoverForLine(uriStr: string, line: number): vscode.MarkdownString | undefined {
    if (!this.inlineValuesEnabled || this.inlineHoverLevel === undefined) return undefined;
    // Only answer for the source the overlay was computed against, so a stale
    // (other-frame) map can't mislabel a different document.
    if (this.sourceEditor?.document.uri.toString() !== uriStr) return undefined;
    const vars = this.inlineHoverByLine.get(line);
    if (!vars || vars.length === 0) return undefined;
    return new vscode.MarkdownString(inlineHoverMarkdown(vars));
  }

  /**
   * HoverProvider entry point (#5 Phase 2): the inline-value hover for a hovered
   * source line, resolved to the panel showing that source. Returns undefined when
   * no live panel owns the document or it has nothing to show on that line.
   */
  static provideInlineHover(uriStr: string, line: number): vscode.MarkdownString | undefined {
    return DebuggerPanel.panelForSourceUri(uriStr)?.inlineHoverForLine(uriStr, line);
  }

  /**
   * The in-scope, named variables for `serverLevel` as inline-overlay rows, in
   * receiver → instVars → enclosing temps → own args/temps order (so a shadowing
   * temp overrides an instVar of the same name, and a block's own temp overrides
   * an enclosing one; `computeInlineValueLines` lets later entries win). That is
   * the order {@link VarGroup} is built in, so iterating the groups is enough.
   * The collapsed `(stack temps)` group is dropped — those `.tN` temporaries have
   * no source name to match.
   *
   * The enclosing method's names matter here in particular: a block frame's
   * source pane shows the ENCLOSING method's source, so without them the overlay
   * had nothing to say about names plainly visible on those lines.
   */
  private inlineVarsForFrame(serverLevel: number): InlineVar[] {
    const vars: InlineVar[] = [];
    for (const group of this.variablesForFrame(serverLevel)) {
      if (group.kind === 'stacktemps') continue;
      for (const v of group.vars) {
        vars.push({
          name: v.name,
          value: shortenInlineValue(v.value),
          full: v.value,
          edit: v.edit,
        });
      }
    }
    return vars;
  }

  /**
   * Toggle the inline-value overlay (#5) for this panel, remember the choice
   * window-wide, and re-render the current source pane. Driven by the
   * `gemstone.toggleInlineValues` editor-title button.
   */
  toggleInlineValues(): void {
    this.inlineValuesEnabled = !this.inlineValuesEnabled;
    DebuggerPanel.savedInlineValuesEnabled = this.inlineValuesEnabled;
    if (this.sourceEditor && this.selectedServerLevel !== undefined) {
      this.updateInlineValues(this.sourceEditor, this.selectedServerLevel);
    }
    // Flip the source-pane CodeLens label (on/off) to match — and reveal/hide the
    // companion "every line" lens, which only shows while the overlay is on.
    DebuggerPanel.refreshSourceCodeLenses();
  }

  /**
   * Toggle the inline-value MODE (once-at-first-use ↔ every reference) for this
   * panel, remember it window-wide, and re-render. Driven by the second
   * source-pane CodeLens, shown only while the overlay is on.
   */
  toggleInlineValuesPerLine(): void {
    this.inlineValuesPerLine = !this.inlineValuesPerLine;
    DebuggerPanel.savedInlineValuesPerLine = this.inlineValuesPerLine;
    if (this.inlineValuesEnabled && this.sourceEditor && this.selectedServerLevel !== undefined) {
      this.updateInlineValues(this.sourceEditor, this.selectedServerLevel);
    }
    DebuggerPanel.refreshSourceCodeLenses();
  }

  /**
   * Forward the `gemstone.toggleInlineValues` command (fired by the source-pane
   * CodeLens, which passes the document URI) to the owning panel. Falls back to
   * the active editor's URI when called without one.
   */
  static toggleInlineValuesForUri(uriStr?: string): void {
    const uri = uriStr ?? vscode.window.activeTextEditor?.document.uri.toString();
    const dbg = uri ? DebuggerPanel.panelForSourceUri(uri) : undefined;
    if (dbg) dbg.toggleInlineValues();
  }

  /** As `toggleInlineValuesForUri`, but for the every-line MODE (second lens). */
  static toggleInlineValuesPerLineForUri(uriStr?: string): void {
    const uri = uriStr ?? vscode.window.activeTextEditor?.document.uri.toString();
    const dbg = uri ? DebuggerPanel.panelForSourceUri(uri) : undefined;
    if (dbg) dbg.toggleInlineValuesPerLine();
  }

  /** The live panel currently showing `uriStr` in its companion source pane, if any. */
  private static panelForSourceUri(uriStr: string): DebuggerPanel | undefined {
    for (const set of DebuggerPanel.panels.values()) {
      for (const dbg of set) {
        if (dbg.shownSourceUris.has(uriStr)) return dbg;
      }
    }
    return undefined;
  }

  /** True when `uriStr` is a source pane some live debugger is currently showing. */
  static isLiveSourceUri(uriStr: string): boolean {
    return DebuggerPanel.panelForSourceUri(uriStr) !== undefined;
  }

  /** Whether the panel showing `uriStr` has its inline-value overlay on. */
  static isInlineValuesEnabledFor(uriStr: string): boolean {
    return DebuggerPanel.panelForSourceUri(uriStr)?.inlineValuesEnabled ?? false;
  }

  /** Whether the panel showing `uriStr` is in every-line mode (vs first-use). */
  static isInlineValuesPerLineFor(uriStr: string): boolean {
    return DebuggerPanel.panelForSourceUri(uriStr)?.inlineValuesPerLine ?? false;
  }

  /**
   * The source-pane CodeLens provider, registered once in `activate()`. The
   * panel pokes it (via `refreshSourceCodeLenses`) whenever a source pane opens,
   * the shown frame changes, the overlay toggles, or a panel closes — so the
   * "Inline values: on/off" lens appears, flips, and disappears in step.
   */
  private static codeLensProvider: { refresh(): void } | undefined;
  static setSourceCodeLensProvider(p: { refresh(): void }): void {
    DebuggerPanel.codeLensProvider = p;
  }
  private static refreshSourceCodeLenses(): void {
    DebuggerPanel.codeLensProvider?.refresh();
  }

  /**
   * Open `uri` in the companion source editor and return it. The editor lives in
   * the group directly below the panel — carved with the panel's column before
   * either existed (see `carveDebuggerColumn`), so this only has to open into it;
   * where the carve declined there is no such group and VS Code creates one on
   * demand, beside the panel rather than below it (see `sourceGroupColumn`).
   * Focus stays in the panel so clicking
   * through frames stays fluid, and the doc opens as a reused preview tab (no
   * pile-up).
   */
  private async showSourceEditor(uri: vscode.Uri): Promise<vscode.TextEditor> {
    await this.gridReady;
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: this.sourceGroupColumn ?? vscode.ViewColumn.Active,
      preview: true,
      preserveFocus: true,
    });
    this.shownSourceUris.add(uri.toString()); // closed with the panel (see dispose)
    DebuggerPanel.persistLiveSourceUris();
    DebuggerPanel.refreshSourceCodeLenses(); // surface the inline-values lens on this doc
    this.tintSourceEditor(editor);
    this.sourceColumn = editor.viewColumn ?? this.sourceColumn;
    this.sourceEditor = editor; // live .viewColumn used at close time (see field doc)
    // Watch for a drag of the panel↔source divider so the next open reuses it.
    // (No-op once running; the group was already sized when the column was carved.)
    this.startLayoutSampler();
    // Only the read-only executed-code scheme is tagged here, and only so its
    // source is highlighted. A gemstone:// doc already carries the language the
    // rest of the extension gave it (gemstone-method for a compiled method) —
    // and this pane shows one whenever the frame is edit-and-continue-able, so
    // re-tagging everything would put the method editor a developer is most
    // likely to want a breakpoint in back on gemstone-smalltalk, taking away the
    // gutter that `contributes.breakpoints` offers gemstone-method alone.
    if (doc.uri.scheme === READONLY_SOURCE_SCHEME && doc.languageId !== SMALLTALK_LANGUAGE) {
      await vscode.languages.setTextDocumentLanguage(doc, SMALLTALK_LANGUAGE);
    }
    return editor;
  }

  /**
   * Wash the companion source editor in the panel's accent, so the two halves of
   * the debugger's column read as one thing rather than "a debugger, and some
   * editor". Covers the document's lines; see sourceTintDecoration for why the
   * space below the last line can't be reached.
   */
  private tintSourceEditor(editor: vscode.TextEditor): void {
    const lastLine = Math.max(0, editor.document.lineCount - 1);
    editor.setDecorations(DebuggerPanel.sourceTintDecoration, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(lastLine, 0)),
    ]);
    this.tintedEditors.add(editor);
  }

  /**
   * The debugger's two columns — but only while the source really is the leaf
   * immediately after the panel's own.
   *
   * Everything that RESIZES goes through this. The pair is identified by column
   * arithmetic (see locatePair), which is sound as long as the two panes are the
   * ones the carve made adjacent. If the source ended up somewhere else entirely,
   * that arithmetic would name some pre-existing group of the user's as "the
   * panel" and resize it; requiring adjacency to our own column is what makes
   * that impossible. Adjacency is not sufficient, though — a declined carve
   * leaves the source adjacent but SIDE BY SIDE — so `locatePair` also requires
   * the two to stack, and every resize path declines on a grid we didn't carve.
   */
  private get ourPairColumns(): { panelColumn: number; sourceColumn: number } | undefined {
    const panelColumn = this.panelGroupColumn;
    const sourceColumn = this.sourceGroupColumn;
    if (panelColumn === undefined || sourceColumn !== panelColumn + 1) return undefined;
    return { panelColumn, sourceColumn };
  }

  /**
   * Carve the debugger's column out of the current grid: the group the panel was
   * just opened into becomes a pair — panel on top, source below — in ONE
   * `vscode.setEditorLayout` call, sized to the remembered ratio (or the ~1/3
   * default). The target is composed from the grid as it stands, never a
   * wholesale replacement, so whatever else the user has open (a System Browser,
   * an inspector) comes through unchanged.
   *
   * Best-effort: if the grid can't be read, or doesn't have the shape we just
   * made, it's left exactly as it is and the decline is LOGGED — a silent
   * decline is how this went wrong before, since its only visible symptom is a
   * source pane beside the debugger rather than below it. That is where the
   * source lands on a decline (see `sourceGroupColumn`): a column of its own, so
   * a declined carve costs a column, never a half you cannot see.
   *
   * The two declines are logged at different levels. A grid that cannot be read
   * at all is an older VS Code without `vscode.getEditorLayout`: designed for,
   * nothing wrong, and warning about it would put a line in the GCI log on every
   * single halt. The warning is kept for the decline the re-read below exists to
   * prevent — a grid we CAN read that never grew to hold the panel's group.
   *
   * Nothing undoes this on close: the panel and the source tab are the only
   * editors in the pair, so closing them leaves both groups empty and VS Code
   * collapses empty groups, returning the grid to its previous shape. The
   * remaining columns keep their proportions because `planDebuggerGrid` rescales
   * them relative to each other rather than assigning fresh sizes.
   */
  private async carveDebuggerColumn(): Promise<void> {
    try {
      const { layout, unreadable, reason } = await this.layoutContainingPanelGroup();
      // The wait can span the whole back-off, and a panel closed inside it has
      // already run its own empty-group sweep — splitting the column now would
      // reshape whatever moved into it and leave a stray pane behind.
      if (this.disposed) return;
      const panelColumn = this.panelGroupColumn;
      const plan = layout ? planDebuggerGrid(layout, panelColumn) : undefined;
      if (!plan) {
        const decline =
          `Debugger could not carve a source pane below its panel in column ${panelColumn}` +
          `${reason ? ` (${reason})` : ''}; the source will open in a column beside it.`;
        if (unreadable) logInfo(decline);
        else logWarning(decline);
        return;
      }
      await vscode.commands.executeCommand('vscode.setEditorLayout', plan.layout);
      this.sourceColumn = plan.sourceColumn;
    } catch (e: unknown) {
      logWarning(
        `Debugger layout carve failed: ${e instanceof Error ? e.message : String(e)}; ` +
          'the source will open in a column beside the panel.',
      );
    }
  }

  /**
   * The editor grid, read back once the panel's own group is IN it.
   *
   * `createWebviewPanel` returns before VS Code has registered the group it
   * opened into, so the grid read immediately afterwards can still be the one
   * from before the panel existed. `planDebuggerGrid` locates the panel by
   * counting leaves, so against that grid it finds nothing, declines, and the
   * pair is never carved — the whole failure, and it leaves no trace.
   *
   * So: re-read until the grid has at least as many leaves as the panel's column
   * number, backing off a little each time. Only a grid that came back at all is
   * retried; `getEditorLayout` answering nothing — or rejecting, which is how VS
   * Code reports a command it doesn't have — means the command isn't there (an
   * older VS Code), and no amount of waiting changes that.
   *
   * `unreadable` separates that from the anomaly this re-read was written for: a
   * grid that answers, but never grows to hold the panel's group. Both leave
   * `layout` undefined and both decline; only the second is worth a warning.
   *
   * The panel's column is re-read on every pass rather than passed in: until VS
   * Code registers the group, `panelGroupColumn` answers the number we ASKED for
   * (seeded in `create`), and the whole reason to wait is that the panel cannot
   * yet say where it is. A column captured before the loop would also miss any
   * renumbering inside it, and `planDebuggerGrid` would then split a group that
   * isn't ours.
   */
  private async layoutContainingPanelGroup(): Promise<{
    layout?: EditorGroupLayout;
    unreadable: boolean;
    reason?: string;
  }> {
    for (const delayMs of CARVE_RETRY_DELAYS_MS) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const panelColumn = this.panelGroupColumn;
      let layout: EditorGroupLayout | undefined;
      try {
        layout = await vscode.commands.executeCommand<EditorGroupLayout>('vscode.getEditorLayout');
      } catch (e: unknown) {
        // Carry the reason: this is nearly always "command not found" on an
        // older VS Code, and the caller logs it at info — but an internal
        // failure arrives the same way, and dropping its message would leave
        // the one line we log saying nothing about why.
        return { unreadable: true, reason: e instanceof Error ? e.message : String(e) };
      }
      if (!layout?.groups?.length) return { unreadable: true };
      if (panelColumn === undefined) return { layout, unreadable: false };
      if (flattenLayoutLeaves(layout).length >= panelColumn) return { layout, unreadable: false };
    }
    return { unreadable: false };
  }

  /**
   * Size the debugger column's two halves, once, as the debugger opens: the
   * remembered divider position, except where that would leave the panel too
   * short to show what it is rendering — the message saying why execution
   * stopped, the action bar under it, and the top of the Call Stack.
   *
   * The panel reports its own required height (`needed`) and its viewport
   * (`viewport`) after the first render; the difference between the viewport and
   * the group's height is the chrome VS Code puts around a webview (its tab bar),
   * which is why the host can't compute this on its own — nor can it know how
   * many rows the toolbar wrapped to or whether a "Create #selector" bar is up.
   *
   * Runs only while the debugger is opening (`fitPending`): after that the
   * divider is the user's, and a re-render must never yank it back.
   */
  private async fitPanelToContent(needed: number, viewport: number): Promise<void> {
    if (!this.fitPending) return;
    this.fitPending = false;
    try {
      await this.gridReady;
      const layout =
        await vscode.commands.executeCommand<EditorGroupLayout>('vscode.getEditorLayout');
      const pair = this.ourPairColumns;
      if (!pair) return;
      const sizes = columnPaneSizes(layout, pair.sourceColumn);
      if (!sizes) return;
      // Group height minus the webview's viewport = the tab bar and friends.
      const chrome = Math.max(0, sizes.panel - viewport);
      const wanted = needed + chrome;
      // The pair opened evenly split (the carve can't know the column's height
      // until it exists), so this is also where the remembered divider position
      // is applied — in pixels, against a height VS Code has actually measured.
      const asked = DebuggerPanel.savedSourceRatio ?? DEFAULT_SOURCE_RATIO;
      const fitted = fitSourceRatio(sizes.total, asked, wanted);
      if (Math.abs(fitted * sizes.total - sizes.source) < 1) return; // already there
      if (!setSourceRatioInLayout(layout, pair.sourceColumn, fitted)) return;
      await vscode.commands.executeCommand('vscode.setEditorLayout', layout);
    } catch {
      /* best-effort: the panel is still usable, just not resized */
    }
  }

  /**
   * The column pair a debugger already open in this window carved, if any, so a
   * second halt shares it instead of carving another one (`panels` holds every
   * live panel; two halts in one session can be open at once).
   */
  private static liveDebuggerColumns(sessionId: number):
    | {
        panelColumn: vscode.ViewColumn;
        sourceColumn: vscode.ViewColumn;
        gridReady: Promise<void>;
      }
    | undefined {
    // This session's panels only. Two sessions are two stones' worth of work,
    // and sharing a column across them would also let one debugger's teardown
    // close the other's tabs. (Only one session is supported today; this keeps
    // the answer right for when that changes.)
    for (const dbg of DebuggerPanel.panels.get(sessionId) ?? []) {
      if (dbg.disposed) continue; // a panel on its way out has no column to lend
      // Read them off the open panel, never from what it recorded when it
      // opened: columns renumber underneath us, and a stale pair sends the
      // second debugger into the FIRST one's source group — the panel and the
      // source editor stacked in one half of the column.
      const panelColumn = dbg.panelGroupColumn;
      const sourceColumn = dbg.sourceGroupColumn;
      if (panelColumn !== undefined && sourceColumn !== undefined) {
        // Its carve, too: the column pair exists only once that has finished,
        // and a second halt arriving mid-carve must wait for the same thing the
        // first one is waiting for rather than assume the split is already there.
        return {
          panelColumn,
          sourceColumn,
          gridReady: dbg.gridReady,
        };
      }
    }
    return undefined;
  }

  /**
   * Sample the source-group ratio periodically and remember it. VS Code gives no
   * editor-group resize event, so a low-frequency poll is the only way to capture
   * a drag of the panel↔source divider before the panel closes (at which point
   * the group is gone). `unref` so it never keeps the host alive.
   */
  private startLayoutSampler(): void {
    if (this.layoutSampler) return;
    this.layoutSampler = setInterval(() => void this.captureSourceRatio(), 2000);
    this.layoutSampler.unref?.();
  }

  private async captureSourceRatio(): Promise<void> {
    const pair = this.ourPairColumns;
    if (this.disposed || !pair) return;
    try {
      const layout =
        await vscode.commands.executeCommand<EditorGroupLayout>('vscode.getEditorLayout');
      const ratio = sourceRatioFromLayout(layout, pair.sourceColumn);
      if (ratio !== undefined) DebuggerPanel.savedSourceRatio = ratio;
    } catch {
      /* best-effort sampling */
    }
  }

  /**
   * The server level of the frame execution actually stopped in, for a collapsed
   * "Executed Code" doit frame. `filterStack` keeps only the DEEPEST executed-code
   * frame (the doit home), but for wrapped code (Display It / Execute It / Inspect
   * It) the halt is in a nested wrapper block ABOVE it. All of the doit's frames —
   * the wrapper blocks and the doit home — share its `homeMethodOop`, while
   * machinery and unrelated user-method frames do not, so the stop frame is the
   * TOPMOST raw frame (lowest server level) with that home method.
   *
   * Resolves to the doit home itself when nothing nests above it (a raw Debug It,
   * or a doit that just called into a user method), and to `fallbackLevel` if the
   * raws are unavailable — so the caller can use it unconditionally.
   */
  private stopFrameLevel(homeMethodOop: bigint, fallbackLevel: number): number {
    // rawFrames is in server order (top first), so the first match is the topmost.
    for (const r of this.rawFrames) {
      if (r.homeMethodOop === homeMethodOop) return r.serverLevel;
    }
    return fallbackLevel;
  }

  /**
   * Map a block frame's server level to the server level of its HOME method's
   * activation on the stack — the frame Navigate / Restart / edit-and-continue
   * act on. You can't meaningfully restart a block in isolation (its home
   * method's temps/iteration state are mid-flight, and a block at the very top
   * frame can't be reset in place at all); re-running the whole home method from
   * its first statement is the operation that makes sense — this matches GT.
   *
   * A block always runs ABOVE its home method, so the home activation is the
   * nearest frame BELOW the block (deeper — higher server level) whose method IS
   * the home method (non-block, `methodOop === homeMethodOop`). This is the
   * opposite direction from `stopFrameLevel`, which finds the TOPMOST frame
   * sharing a home method (the true stop frame, for stepping/highlighting).
   *
   * Returns the input level unchanged for a non-block frame, or when the home
   * method isn't on the stack (a stored block invoked after its home returned) —
   * the caller then acts on the frame as-is.
   */
  private homeMethodFrameLevel(serverLevel: number): number {
    const raw = this.rawFrames.find((r) => r.serverLevel === serverLevel);
    if (!raw || !raw.isBlock) return serverLevel;
    for (const r of this.rawFrames) {
      if (r.serverLevel > serverLevel && !r.isBlock && r.methodOop === raw.homeMethodOop) {
        return r.serverLevel;
      }
    }
    return serverLevel; // home method not on the stack → act on the block frame itself
  }

  /**
   * The range to highlight for a frame's current step point — just the token at
   * the step point, NOT the whole line. Prefers the exact step-point character
   * offset (`getSourceOffsets`, available for class>>selector methods); falls
   * back to the start of the IP's source line when offsets aren't available
   * (e.g. executed-code frames). Returns undefined when there's nothing to mark.
   */
  private stepPointRange(
    doc: vscode.TextDocument,
    info: debug.FrameInfo,
    level: number,
    method: { className: string; isMeta: boolean; selector: string } | undefined,
    readOnlyMethodOop?: bigint,
  ): vscode.Range | undefined {
    let pos: vscode.Position | undefined;

    // Exact step-point offset → the precise sub-expression start. The offsets
    // come from class>>selector for an editable method, or straight from the
    // method OOP for a read-only doit. The displayed source is always the
    // stored source (doits run the user's raw code), so offsets apply 1:1.
    if (method || readOnlyMethodOop !== undefined) {
      try {
        const stepPoint = debug.getStepPoint(this.session, this.gsProcess, level);
        if (stepPoint) {
          // getSourceOffsets returns GemStone `_sourceOffsets`, which are
          // 1-BASED (see getStepPointSelectorRanges.ts). doc.positionAt is
          // 0-based, so convert — otherwise the highlight sits one char too far.
          const offsets = method
            ? queries.getSourceOffsets(
                this.session,
                method.className,
                method.isMeta,
                method.selector,
              )
            : debug.getSourceOffsetsForMethod(this.session, readOnlyMethodOop!);
          const offset = offsets[stepPoint - 1];
          const displayOffset = offset != null ? offset - 1 : -1;
          if (displayOffset >= 0 && doc.positionAt) pos = doc.positionAt(displayOffset);
        }
      } catch {
        /* best-effort; fall back to the IP line below */
      }
    }

    // Fallback: the first non-whitespace token of the IP's source line.
    if (!pos) {
      let line = 0;
      try {
        line = debug.getLineForIp(this.session, info.methodOop, info.ipOffset);
      } catch {
        /* */
      }
      if (line > 0) {
        const col = doc.lineAt?.(line - 1)?.firstNonWhitespaceCharacterIndex ?? 0;
        pos = new vscode.Position(line - 1, col);
      }
    }
    if (!pos) return undefined;

    // Mark the token at the step point (its beginning), not the whole line.
    return doc.getWordRangeAtPosition?.(pos) ?? new vscode.Range(pos, pos.translate(0, 1));
  }

  /**
   * Walk the suspended process's stack and build a label per frame. The naming
   * logic deliberately mirrors the DAP `stackTraceRequest`
   * (gemstoneDebugSession.ts) so the GemStone Debugger's stack matches the Run
   * and Debug Call Stack frame-for-frame. Proves the `debugQueries` pipe works
   * from this second consumer before Stage 1 builds the real layout on top.
   */
  private fetchStack({ sameStop = false } = {}): DisplayFrame[] {
    if (!sameStop) {
      this.stopId = String(++DebuggerPanel.stops);
      this.marks = undefined;
    }
    const raws: RawFrame[] = [];
    try {
      const depth = debug.getStackDepth(this.session, this.gsProcess);
      for (let level = 1; level <= depth; level++) {
        raws.push(this.buildFrame(level));
      }
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      this.rawFrames = [];
      return [];
    }
    this.rawFrames = raws; // retained for stopFrameLevel (pre-collapse lookup)
    // Trim machinery/wrapper glue, then renumber the survivors 1..N for display
    // while keeping each one's real server level for subsequent queries.
    const kept = filterStack(raws);
    // serverLevel → display level, so a block frame can point at its home frame.
    const displayLevelByServer = new Map<number, number>();
    kept.forEach((r, i) => displayLevelByServer.set(r.serverLevel, i + 1));
    return kept.map((r, i) => {
      // "Go to home method" target: for a block frame, the display level of its
      // home method's activation — but only when that frame is itself visible
      // and isn't this very frame (homeMethodFrameLevel returns the input level
      // when the home method has already returned / was filtered out).
      let homeDisplayLevel: number | undefined;
      if (r.isBlock) {
        const homeServer = this.homeMethodFrameLevel(r.serverLevel);
        if (homeServer !== r.serverLevel) {
          const dl = displayLevelByServer.get(homeServer);
          if (dl !== undefined && dl !== i + 1) homeDisplayLevel = dl;
        }
      }
      return {
        level: i + 1,
        serverLevel: r.serverLevel,
        label: r.label,
        isExecutedCode: r.isExecutedCode,
        overridable: r.overridable,
        receiverClass: r.receiverClassName,
        breakable: r.breakable,
        // Browsable iff the frame runs a real Class>>#selector (not a doit, and the
        // home method resolved to a defining class + selector).
        browsable: !r.isExecutedCode && !!r.definingClassName && !!r.selector,
        homeDisplayLevel,
        // Executed-code frames have no meaningful step point/line once unwrapped (#3).
        position: r.isExecutedCode ? '' : formatFramePosition(r.stepPoint, r.line),
      };
    });
  }

  /**
   * Resolve a single raw frame: a `Class[ class]>>#selector` label plus the
   * classification bits the stack filter needs. The label logic mirrors the DAP
   * path — only frames whose contents can't be fetched are `<frame N>`; a valid
   * frame with no introspectable method (a doit / executed-code or its blocks)
   * is `Executed Code`. Step point / line are best-effort.
   */
  private buildFrame(level: number): RawFrame {
    let info: debug.FrameInfo;
    try {
      info = debug.getFrameInfo(this.session, this.gsProcess, level);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
      return {
        serverLevel: level,
        methodOop: 0n,
        homeMethodOop: 0n,
        isBlock: false,
        definingClassName: '',
        selector: '',
        isExecutedCode: false,
        breakable: false,
        label: `<frame ${level}>`,
      };
    }

    // Block vs home method (homeMethodOop == methodOop for non-blocks).
    let isBlock = false;
    let homeMethodOop = info.methodOop;
    try {
      const blockInfo = debug.getMethodBlockInfo(this.session, info.methodOop);
      isBlock = blockInfo.isBlock;
      homeMethodOop = blockInfo.homeMethodOop;
    } catch {
      /* treat as a non-block frame */
    }

    // Resolve the home method's identity (the single source of truth for
    // "is this executed code?", shared with revealFrameSource — see C3).
    const home = this.resolveHomeMethod(homeMethodOop);

    let label: string;
    let receiverClass: string | undefined;
    if (home.definingClassName) {
      const definingClass = `${home.definingClassName}${home.isMeta ? ' class' : ''}`;
      // Receiver class drives the `Receiver (Defining)` disambiguation for
      // inherited methods (non-block frames only — see formatFrameLabel).
      if (!isBlock) {
        try {
          receiverClass = debug.getObjectClassName(this.session, info.selfOop);
        } catch {
          /* best-effort; fall back to defining class only */
        }
      }
      label = formatFrameLabel({ isBlock, definingClass, selector: home.selector, receiverClass });
    } else {
      label = 'Executed Code';
    }
    const isExecutedCode = home.isExecutedCode;
    // The running method was inherited iff the receiver's class differs from the
    // method's defining class — the precise condition for offering "Implement in
    // <ReceiverClass>" (override). (getObjectClassName returns "Foo class" for a
    // class receiver, so a class-side inherited method qualifies too.)
    const overridable =
      !isBlock &&
      !isExecutedCode &&
      !!receiverClass &&
      receiverClass !== home.definingClassName &&
      receiverClass !== `${home.definingClassName} class`;

    let line: number | undefined;
    try {
      line = debug.getLineForIp(this.session, info.methodOop, info.ipOffset);
    } catch {
      /* best-effort */
    }

    let stepPoint: number | undefined;
    try {
      stepPoint = debug.getStepPoint(this.session, this.gsProcess, level);
    } catch {
      /* best-effort */
    }

    // Breakable iff we resolved a home method to set a step-point break in —
    // drives "Run to Cursor" (#2). The home method's `_sourceOffsets` is method-
    // wide (it spans every nested block — verified on the stone), so a cursor in a
    // doit's user code maps to a real step point too. An editable method breaks by
    // class>>selector; a doit / non-symbol-list method breaks by its method OOP.
    // Only an unresolvable `<frame N>` (homeMethodOop 0) can't be broken.
    const breakable = homeMethodOop !== 0n;

    return {
      serverLevel: level,
      methodOop: info.methodOop,
      homeMethodOop,
      isBlock,
      definingClassName: home.definingClassName,
      selector: home.selector,
      isExecutedCode,
      receiverClassName: receiverClass,
      overridable,
      breakable,
      label,
      line,
      stepPoint,
    };
  }

  /**
   * Resolve a (home) method's display identity — the SINGLE source of truth for
   * "is this executed code?", shared by buildFrame (labelling/classification)
   * and revealFrameSource (source-pane routing) so the two can never disagree.
   *
   *  - bound under its own name in the session's symbol list → `uriInfo` set
   *    (editable via gemstone://), on the dictionary holding THAT class;
   *  - resolvable class that no symbol-list slot binds under its own name →
   *    `uriInfo` undefined, but definingClassName/selector are still set — a
   *    real method, NOT executed code;
   *  - no resolvable class at all (a doit) → isExecutedCode true.
   */
  private resolveHomeMethod(homeMethodOop: bigint): {
    uriInfo: debug.MethodUriInfo | undefined;
    definingClassName: string;
    selector: string;
    isMeta: boolean;
  } & { isExecutedCode: boolean } {
    let uriInfo: debug.MethodUriInfo | undefined;
    let definingClassName = '';
    let selector = '';
    let isMeta = false;
    try {
      uriInfo = debug.getMethodUriInfo(this.session, homeMethodOop);
      if (uriInfo && uriInfo.dictName) {
        definingClassName = uriInfo.className;
        selector = uriInfo.selector;
        isMeta = uriInfo.isMeta;
      } else {
        uriInfo = undefined; // no dictName → not usable to build a gemstone:// URI
        const methodInfo = debug.getMethodInfo(this.session, homeMethodOop);
        definingClassName = methodInfo.className;
        selector = methodInfo.selector;
      }
    } catch {
      /* doit / executed code: no resolvable home class */
    }
    return {
      uriInfo,
      definingClassName,
      selector,
      isMeta,
      isExecutedCode: definingClassName === '',
    };
  }

  /** Dimmed "For <user> on <stone> @ <host>" subtitle from the login, led by the
   *  session number in multiple-session mode. */
  private sessionSubtitle(): string {
    const { gs_user, stone, gem_host } = this.session.login;
    const parts: string[] = [];
    if (multipleSessionMode()) parts.push(`${sessionTag(this.session.id)} ·`);
    if (gs_user) parts.push(`For ${gs_user}`);
    if (stone) parts.push(`on ${stone}`);
    if (gem_host) parts.push(`@ ${gem_host}`);
    return parts.join(' ');
  }

  private getHtml(): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const subtitle = escapeHtml(this.sessionSubtitle());
    const stackBasis = DebuggerPanel.savedStackBasis;
    const evalCollapsed = DebuggerPanel.savedEvalCollapsed;
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    /* Fill the webview column as a flex column so the panes take all available
       height (more stack frames visible) and the evaluate pane stays pinned at the
       bottom — it can never overlap the companion source editor group below. */
    html, body { height: 100%; }
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      padding: 0.7rem 0.9rem;
      box-sizing: border-box;
      height: 100vh;
      margin: 0;
      display: flex;
      flex-direction: column;
      /* This panel is a live, suspended process, not a document — and a webview
         is otherwise indistinguishable from the source editor it sits above.
         A border around the whole surface plus a wash of the accent colour says
         so at any size, and unlike a header treatment it survives the column
         being squeezed (a header is the first thing to scroll away). The wash is
         mixed INTO the editor's own background, so it sits right in any theme;
         the plain background below it is the fallback where color-mix isn't
         available. The companion source editor is washed to exactly the same
         colour — see ACCENT_RGB / WASH_STRENGTH, which both halves are built
         from. */
      border: 2px solid var(--vscode-charts-purple, #a371f7);
      background: var(--vscode-editor-background);
      background: color-mix(in srgb, rgb(${ACCENT_RGB}) ${WASH_STRENGTH * 100}%,
                            var(--vscode-editor-background));
      /* Scroll, never clip. VS Code enforces a minimum editor-group size and then
         simply cuts off whatever a webview can't fit — so on a genuinely tiny
         column (a tall bottom panel, a wide secondary side bar) content silently
         disappears off the bottom. Everything below degrades gracefully first
         (see the compact rules further down); this is the backstop that keeps
         what's left reachable instead of gone. */
      overflow: auto;
    }
    /* Suppress text selection / the default Cut-Copy-Paste affordances; the
       Copy button is the supported way to copy the stack. */
    body { user-select: none; -webkit-user-select: none; }
    /* Progress / busy indicator (#9). The host posts {command:'busy', on} around
       blocking server round-trips (class-chain resolve, save→fetchStack, etc.);
       the webview reveals this only if the op outlives BUSY_DELAY_MS (~500ms), so
       fast calls never flash. The webview is a SEPARATE process from the frozen
       extension host, so this keeps animating while the host is blocked. */
    body.busy { cursor: progress; }
    .busy-overlay {
      position: fixed; inset: 0; z-index: 50;
      display: flex; align-items: center; justify-content: center;
      background: transparent; pointer-events: none; /* don't trap clicks */
    }
    .busy-box { display: flex; flex-direction: column; align-items: center; gap: 0.6rem; }
    .busy-overlay .busy-spinner {
      width: 30px; height: 30px; border-radius: 50%;
      border: 3px solid var(--vscode-foreground);
      border-top-color: transparent;
      opacity: 0.45;
      animation: jasper-busy-spin 0.8s linear infinite;
    }
    @keyframes jasper-busy-spin { to { transform: rotate(360deg); } }
    /* The Cancel button is the one part of the overlay that takes clicks — it
       appears only for cancellable (non-blocking) ops, so it's never a dead link. */
    .busy-cancel {
      pointer-events: auto;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      border: none; padding: 0.25rem 0.9rem; border-radius: 2px; cursor: pointer;
      font-size: 0.85rem;
    }
    .busy-cancel:hover { background: var(--vscode-button-hoverBackground, var(--vscode-button-background)); }
    .titlebar { display: flex; align-items: baseline; gap: 0.5rem; margin: 0 0 0.2rem; flex-wrap: wrap; }
    /* Compact on purpose: every row the header gives back is a stack frame the
       Call Stack can show when the column is short. Coloured to match the border
       and the tab icon, so the three read as one treatment. */
    h1 {
      font-size: 1rem; margin: 0; font-weight: 600; letter-spacing: 0.01em;
      color: var(--vscode-charts-purple, #a371f7);
    }
    .subtitle { color: var(--vscode-descriptionForeground); font-size: 0.85rem; }
    /* The action cluster sits together at the right; the buttons no longer each
       grab margin-left:auto, which used to spread them apart. */
    .titlebar-actions { margin-left: auto; display: flex; align-items: center; gap: 0.15rem; min-width: 0; }
    /* Copy/Dump are icon-only buttons (tooltips name them), styled like the toolbar. */
    .copy-btn {
      display: flex; align-items: center; justify-content: center;
      color: var(--vscode-icon-foreground, var(--vscode-foreground));
      background: transparent; border: none; padding: 0.3rem; border-radius: 4px; cursor: pointer;
    }
    /* pointer-events:none so hover/click land on the BUTTON (which owns the title
       tooltip + handler), not the title-less SVG — otherwise no tooltip appears. */
    .copy-btn svg { width: 16px; height: 16px; display: block; pointer-events: none; }
    .copy-btn:hover { background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground)); }
    /* "Dumped to <path>" and the copy glyph — its OWN row under the titlebar (not in the button
       flex row), so showing/hiding it never reflows the buttons. Right-aligned to
       sit under the buttons; auto-hides after 5s. */
    .save-notice { display: flex; align-items: center; justify-content: flex-end; gap: 0.3rem; min-width: 0; margin: 0 0 0.25rem; }
    /* The path reads as a link (click opens the file in an editor). */
    .save-path {
      color: var(--vscode-textLink-foreground, var(--vscode-descriptionForeground)); font-size: 0.82em; min-width: 0;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      user-select: text; -webkit-user-select: text; cursor: pointer;
    }
    .save-path:hover { text-decoration: underline; }
    /* Small copy glyph, styled like the Variables pane's revert icon. */
    .copy-path-icon {
      flex: 0 0 auto; cursor: pointer; user-select: none; font-size: 0.95em;
      color: var(--vscode-descriptionForeground); opacity: 0.8;
    }
    .copy-path-icon:hover { opacity: 1; color: var(--vscode-foreground); }
    .error {
      color: var(--vscode-errorForeground);
      font-family: var(--vscode-editor-font-family, monospace);
      white-space: pre-wrap;
      margin-bottom: 1rem;
      /* A long message (a DNU with a big receiver printString, a save hint) must
         not push the panes off the bottom of a short column: cap it and let it
         scroll instead. The min-height is what keeps it from disappearing
         altogether — a scrollable flex item will happily shrink to nothing, and
         a debugger that doesn't say why it stopped is the whole bug. */
      flex: 0 1 auto; min-height: 1.3em; max-height: 30vh; overflow-y: auto;
      /* Selectable so the error text can be copied (Ctrl/Cmd+C); the rest of the
         panel stays non-selectable to keep the custom copy menu the only path. */
      user-select: text; -webkit-user-select: text; cursor: text;
    }
    .error:empty { display: none; }
    /* Transient status flash (e.g. Run to Cursor falling back to a plain Resume).
       Self-dismisses; sits above the error banner and never clobbers it. The
       show class fades it in (and is removed on a timer to fade it out). */
    .flash {
      color: var(--vscode-notificationsInfoIcon-foreground, var(--vscode-foreground));
      background: var(--vscode-editorWidget-background, transparent);
      border: 1px solid var(--vscode-widget-border, transparent);
      border-radius: 4px; padding: 0.25rem 0.6rem; margin-bottom: 0.6rem;
      font-size: 0.9rem; opacity: 0; transition: opacity 0.15s ease-in-out;
    }
    .flash.show { opacity: 1; }
    /* "Create #selector in Class" action shown when parked on a doesNotUnderstand:.
       Styled as a prominent primary button just below the error banner. */
    .dnu-bar { margin: 0 0 0.75rem; }
    .dnu-bar:empty { display: none; }
    .dnu-btn {
      font-family: var(--vscode-font-family);
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      border: none; padding: 0.3rem 0.8rem; border-radius: 2px; cursor: pointer;
    }
    .dnu-btn:hover { background: var(--vscode-button-hoverBackground); }
    .stack { list-style: none; margin: 0; padding: 0; }
    .frame {
      font-family: var(--vscode-editor-font-family, monospace);
      padding: 0.2rem 0.4rem;
      border-bottom: 1px solid var(--vscode-panel-border, transparent);
      cursor: context-menu;
    }
    .frame:hover { background: var(--vscode-list-hoverBackground); }
    .frame.selected { background: var(--vscode-list-activeSelectionBackground); }
    /* Custom right-click menu (the default Cut/Copy/Paste menu is suppressed). */
    .ctx-menu {
      position: fixed; display: none; z-index: 10; min-width: 120px; padding: 0.2rem 0;
      box-sizing: border-box; max-height: 100vh; overflow-y: auto;
      background: var(--vscode-menu-background, var(--vscode-editorWidget-background));
      color: var(--vscode-menu-foreground, var(--vscode-foreground));
      border: 1px solid var(--vscode-menu-border, var(--vscode-editorWidget-border, transparent));
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.36);
    }
    .ctx-menu.show { display: block; }
    .ctx-item { padding: 0.25rem 1rem; cursor: pointer; white-space: nowrap; }
    .ctx-item:hover {
      background: var(--vscode-menu-selectionBackground);
      color: var(--vscode-menu-selectionForeground);
    }
    .frame .level { color: var(--vscode-descriptionForeground); margin-right: 0.6rem; }
    /* A frame the Jasper Assistant points out, its note under it: in the Assistant's own colour,
       so it reads as an opinion about the stack rather than part of it. */
    .frame.marked { border-left: 3px solid ${ASSISTANT_MARK_COLOR}; }
    .frame .mark-note {
      font-family: var(--vscode-font-family); font-style: italic;
      margin: 0.15rem 0 0.1rem 1.2rem; padding: 0.1rem 0.4rem; border-radius: 2px;
      background: ${ASSISTANT_MARK_BACKGROUND};
      white-space: normal; overflow-wrap: anywhere;
    }
    .mark-glyph { color: ${ASSISTANT_MARK_COLOR}; font-size: 1.3em; font-style: normal; line-height: 1; }
    .marks-bar {
      display: flex; align-items: center; gap: 0.4rem; flex: 0 0 auto; margin-bottom: 0.3rem; font-size: 0.9rem;
      padding: 0.15rem 0.4rem; border-left: 3px solid ${ASSISTANT_MARK_COLOR};
      background: ${ASSISTANT_MARK_BACKGROUND};
    }
    .marks-bar .marks-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .marks-bar button {
      flex: 0 0 auto; background: none; border: none; padding: 0 0.2rem; cursor: pointer;
      font-family: var(--vscode-font-family); color: var(--vscode-textLink-foreground);
    }
    .marks-bar button:hover { text-decoration: underline; }
    .frame .pos { color: var(--vscode-descriptionForeground); margin-left: 0.6rem; }
    .empty { color: var(--vscode-descriptionForeground); font-style: italic; }
    /* Pane labels above the Call Stack / Variables panes. */
    .pane-title {
      font-size: 0.9rem; font-weight: 600; margin: 0 0 0.3rem;
      color: var(--vscode-foreground);
    }
    /* Toolbar: icon-only debug controls (the DAP toolbar's codicon glyphs) so it
       stays compact. Tooltips/aria-labels carry the names. */
    .toolbar { display: flex; gap: 0.15rem; margin: 0 0 0.6rem; flex-wrap: wrap; }
    .toolbar button {
      display: flex; align-items: center; justify-content: center;
      color: var(--vscode-icon-foreground, var(--vscode-foreground));
      background: transparent;
      border: none; padding: 0.3rem; border-radius: 4px; cursor: pointer;
    }
    .toolbar button svg { width: 16px; height: 16px; display: block; pointer-events: none; }
    .toolbar button:hover { background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground)); }
    .toolbar button.danger { color: var(--vscode-debugIcon-stopForeground, var(--vscode-errorForeground)); }
    /* A disabled control (e.g. Run to Cursor on a non-breakable doit frame) dims and
       drops its hover affordance, so it reads as unavailable. */
    .toolbar button:disabled { opacity: 0.35; cursor: default; }
    .toolbar button:disabled:hover { background: transparent; }
    /* Call Stack (left) + Variables (right), divided by a draggable splitter.
       --stack-basis is the stack pane's width; the splitter drag rewrites it and
       it's persisted (see debuggerView.js / the saveLayout message). */
    /* The panes row fills the leftover vertical space (flex:1) so the Call Stack /
       Variables get as much room as the column allows.
       The min-height is a FLOOR, not a formality: the panes are the point of the
       panel, so when the column is squeezed (the user drags the source pane up)
       everything else gives up its space first — see the error banner and the
       evaluate pane below. Without it the panes are the only flex child that can
       shrink, so they collapse to nothing and the stack becomes invisible with
       no way to get it back from inside the panel. */
    .main { display: flex; align-items: stretch; --stack-basis: 60%; flex: 1 1 auto; min-height: 5rem; }
    .pane { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
    .stack-pane { flex: 0 0 var(--stack-basis); }
    .vars-pane { flex: 1 1 0; }
    .main .stack { min-width: 0; flex: 1 1 0; min-height: 0; overflow: auto; }
    /* Draggable divider: a thin hit area with a centred 1px rule that thickens
       and lights up on hover / while dragging. */
    .splitter {
      flex: 0 0 9px; align-self: stretch; cursor: col-resize; position: relative;
      margin-top: 1.7rem; /* skip past the pane titles so the rule spans the lists */
    }
    .splitter::before {
      content: ''; position: absolute; top: 0; bottom: 0; left: 4px; width: 1px;
      background: var(--vscode-panel-border, transparent);
    }
    .splitter:hover::before, .splitter.dragging::before {
      left: 3px; width: 3px; background: var(--vscode-focusBorder);
    }
    .vars {
      min-width: 0; flex: 1 1 0; min-height: 0; overflow: auto;
      font-family: var(--vscode-editor-font-family, monospace); font-size: 0.85rem;
    }
    /* Only when the column is genuinely tiny: stack the Variables pane under the
       Call Stack and hide the splitter (a horizontal drag is meaningless in a
       vertical layout). The debugger's own column is a majority of the window
       (see carveDebuggerColumn), so this threshold stays low — otherwise the
       side-by-side layout would never apply and the panel would be needlessly
       tall. */
    @media (max-width: 340px) and (min-height: 420px) {
      .main { flex-direction: column; }
      .stack-pane, .vars-pane { flex: 1 1 0; }
      .splitter { display: none; }
      .vars-pane { margin-top: 0.6rem; }
    }
    /* ── Compact modes ──────────────────────────────────────────────────────
       The panel shares its column with the source editor, so its height is
       whatever is left after the bottom panel, the side bars, and the source
       pane have taken theirs — and that can be very little. Rather than let the
       bottom fall off the edge, give back the padding, the margins, and finally
       the labels, in that order: the stack frames and the reason for the halt
       survive longest. Each step is reversible the moment the room comes back. */
    @media (max-height: 460px) {
      body { padding: 0.35rem 0.5rem; }
      .toolbar { gap: 0.1rem; margin-bottom: 0.35rem; }
      .toolbar button { padding: 0.1rem 0.3rem; }
      .error { margin-bottom: 0.45rem; max-height: 6em; }
      .dnu-bar { margin-bottom: 0.4rem; }
    }
    @media (max-height: 340px) {
      /* Down to the essentials: the pane headings go (the two lists are obvious
         side by side), and the evaluate pane keeps just its box. */
      .pane-title { display: none; }
      .splitter { margin-top: 0; }
      .evalbar { flex: 0 1 auto; }
      .subtitle { display: none; }
    }
    /* An empty result strip is dead space in every mode. */
    .eval-result:empty { display: none; }
    /* Variable groups (Receiver / Instance variables / Arguments & Temps /
       stack temps). Titles toggle their body; the stack-temps group is collapsed. */
    .var-group { margin-bottom: 0.25rem; }
    .var-group-title {
      font-weight: 600; font-size: 0.82rem; cursor: pointer; user-select: none;
      color: var(--vscode-foreground); padding: 0.15rem 0.2rem;
    }
    .var-group-title::before { content: '${SYMBOLS.expanded.glyph}\\00a0'; color: var(--vscode-descriptionForeground); }
    .var-group.collapsed .var-group-title::before { content: '${SYMBOLS.collapsed.glyph}\\00a0'; }
    .var-group.collapsed .var-group-body { display: none; }
    .vars .var {
      padding: 0.15rem 0.2rem; display: flex; gap: 0.5rem; align-items: baseline;
      cursor: default; border-radius: 3px;
    }
    /* Only editable rows invite a click (left-click opens the variable evaluator);
       the pointer cursor signals they're interactive. */
    .vars .var.editable { cursor: pointer; }
    /* While editing, let the error message wrap onto its own line under the input. */
    .vars .var.editing { flex-wrap: wrap; }
    .vars .var:hover { background: var(--vscode-list-hoverBackground); }
    /* Inline variable evaluator: replaces the value cell in place, prefilled with
       the printString. .error flags a rejected (compile/runtime) expression. */
    .vars .var-edit {
      flex: 1 1 auto; min-width: 0; box-sizing: border-box; user-select: text; -webkit-user-select: text;
      font-family: var(--vscode-editor-font-family, monospace); font-size: 0.85em;
      color: var(--vscode-input-foreground); background: var(--vscode-input-background);
      border: 1px solid var(--vscode-focusBorder, var(--vscode-input-border, transparent));
      padding: 0.05rem 0.25rem; border-radius: 2px;
    }
    .vars .var-edit.error {
      border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      background: var(--vscode-inputValidation-errorBackground, var(--vscode-input-background));
      outline: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
    }
    /* The rejected-expression message, on its own line below the input.
       Selectable so the user can copy the real error text. */
    .vars .var-edit-error {
      flex: 1 0 100%; margin-top: 0.15rem; padding-left: 0.1rem;
      color: var(--vscode-errorForeground); font-size: 0.78em; white-space: pre-wrap; word-break: break-word;
      user-select: text; -webkit-user-select: text; cursor: text;
    }
    .vars .var-name { color: var(--vscode-symbolIcon-variableForeground, var(--vscode-foreground)); white-space: nowrap; flex: 0 0 auto; }
    .vars .var-name.self { font-style: italic; }
    /* The value hugs its content (shrink-and-ellipsize, not grow) so the revert
       icon can sit right after it; min-width:0 lets the ellipsis kick in. */
    .vars .var-value { color: var(--vscode-descriptionForeground); white-space: pre; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; min-width: 0; }
    /* Revert icon on an edited row — immediately to the right of the value.
       A long printString ellipsizes (the value shrinks), so the icon stays glued
       to the value and never scrolls off; the dim OOP stays pinned far right. */
    .vars .var-revert {
      flex: 0 0 auto; cursor: pointer; user-select: none;
      color: var(--vscode-descriptionForeground); opacity: 0.8;
    }
    .vars .var-revert:hover { opacity: 1; color: var(--vscode-foreground); }
    /* OOP shown dim at the row end, matching the enhanced inspector header convention. */
    .vars .var-oop {
      flex: 0 0 auto; margin-left: auto; white-space: nowrap;
      font-size: 0.78em; color: var(--vscode-descriptionForeground); opacity: 0.75;
    }
    /* Eval-in-frame bar: ONE line, always — the caret, the expression, and its
       answer beside it. This is for quick calculations against the selected
       frame, so a half-and-half split reads fine and costs the panes a single
       row instead of a resizable block whose answer was the first thing to be
       squeezed out of sight. (Anything worth more room than this wants Inspect,
       not a bigger strip.) */
    .evalbar {
      flex: 0 0 auto; overflow: hidden;
      display: flex; flex-direction: row; align-items: center; gap: 0.4rem;
    }
    /* A lower TAB, the shape the Inspector's evaluate pane has: picking it opens the pane, picking
       it again puts it away. Evaluating is occasional; a permanently open input and an empty result
       strip cost ~40px of every halt, in a panel that is usually short of exactly that — so the pane
       is on demand rather than always present, and which way you left it is remembered like the two
       splitter positions. "Evaluate in this frame…" on a frame selects the tab and focuses the box,
       so the menu is a way IN rather than a separate place the feature lives; Escape puts it away. */
    .eval-tabs { flex: 0 0 auto; display: flex; align-items: stretch; }
    .eval-tab {
      display: flex; align-items: center; cursor: pointer; user-select: none;
      padding: 0.15rem 0.6rem; font-size: 0.85rem; border-radius: 3px 3px 0 0;
      color: var(--vscode-descriptionForeground);
      border: 1px solid transparent; border-bottom: none;
    }
    .eval-tab:hover { color: var(--vscode-foreground); }
    .eval-tab[aria-selected='true'] {
      color: var(--vscode-foreground);
      background: var(--vscode-tab-activeBackground, var(--vscode-editor-background));
      border-color: var(--vscode-panel-border, transparent);
      border-bottom: 1px solid var(--vscode-focusBorder, var(--vscode-panel-border, transparent));
    }
    .eval-tab:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    body.eval-collapsed #evalInput,
    body.eval-collapsed .eval-toolbar,
    body.eval-collapsed .eval-result { display: none; }
    /* The input and its clear button share the row's left half; the button sits
       inside the input's right edge, appearing only once there's something to
       clear — the same affordance the list filters use. */
    .eval-input-wrap { position: relative; flex: 1 1 50%; min-width: 0; display: flex; }
    .clear-btn {
      position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
      visibility: hidden; background: none; border: none; padding: 0 2px;
      cursor: pointer; line-height: 1; font-size: 12px;
      color: var(--vscode-descriptionForeground);
    }
    .clear-btn:hover { color: var(--vscode-foreground); }
    .evalbar.has-text .clear-btn { visibility: visible; }
    .evalbar textarea {
      flex: 1 1 auto; min-width: 0; box-sizing: border-box;
      resize: vertical; min-height: 1.9rem; height: 1.9rem;
      /* WRAP rather than scroll sideways. This box is one line tall, and a horizontal scrollbar is
         about two thirds of that -- it swallowed the text it was meant to let you reach, and did it
         for the PLACEHOLDER alone, so an untouched pane looked broken. Sideways scrolling in a
         1.9rem box was never usable anyway; long expressions wrap, and the box drags taller. */
      white-space: pre-wrap; overflow-x: hidden; overflow-y: auto;
      user-select: text; -webkit-user-select: text;
      font-family: var(--vscode-editor-font-family, monospace);
      color: var(--vscode-input-foreground); background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border, transparent));
      padding: 0.3rem 1.4rem 0.3rem 0.5rem; border-radius: 2px;
    }
    /* Display It / Execute It / Inspect It — the Inspector's button set, so the two evaluate panes
       offer the same three things by the same names. LAST in the row: the expression and its answer
       are what you read, and they belong next to each other; the buttons are what you reach for, and
       reaching is less sensitive to distance than reading is. */
    .eval-toolbar { flex: 0 0 auto; display: flex; gap: 0.25rem; }
    .eval-toolbar .btn {
      font-size: 0.78rem; padding: 0.15rem 0.4rem; cursor: pointer; white-space: nowrap;
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      background: var(--vscode-button-secondaryBackground, transparent);
      border: 1px solid var(--vscode-panel-border, transparent); border-radius: 2px;
    }
    .eval-toolbar .btn:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-list-hoverBackground)); }
    /* Ctrl+K is half-typed and waiting for its closing key. */
    .evalbar.chord-armed textarea { outline: 1px solid var(--vscode-focusBorder); }
    /* The answer sits beside the expression, sharing the row half and half. It
       stays on one line: long printStrings scroll sideways, and the full text is
       on the element's tooltip (set when the result arrives). */
    .eval-result {
      font-family: var(--vscode-editor-font-family, monospace); font-size: 0.85rem;
      white-space: pre; user-select: text; -webkit-user-select: text;
      flex: 1 1 50%; min-width: 0; overflow-x: auto; overflow-y: hidden;
    }
    .eval-result.error { color: var(--vscode-errorForeground); }
  </style>
</head>
<body class="${evalCollapsed ? 'eval-collapsed' : ''}">
  <div class="titlebar">
    <h1>GemStone Debugger</h1>
    <span class="subtitle" id="subtitle">${subtitle}</span>
    <span class="titlebar-actions">
      ${renderSymbolLegendHtml('debugger')}
      <button id="copyBtn" class="copy-btn" title="Copy Stack — copy the full stack (with each frame's variable values) to the clipboard" aria-label="Copy Stack">${TOOLBAR_ICONS.copyStack}</button>
      <button id="dumpBtn" class="copy-btn" title="Dump Stack — write the full stack to a file in ~/.jasper/stacks" aria-label="Dump Stack">${TOOLBAR_ICONS.dumpStack}</button>
      <button id="maximizeBtn" class="copy-btn" title="Maximize / restore this editor group — give the debugger the whole editor area when the column is too small to work in" aria-label="Maximize or restore the editor group">${TOOLBAR_ICONS.maximize}</button>
    </span>
  </div>
  <!-- Dump-path confirmation gets its OWN row (so it never reflows the buttons),
       right-aligned to sit under them. The path opens the file on click. -->
  <div id="saveNotice" class="save-notice" style="display:none;">
    <span id="savePath" class="save-path" role="button" title="Click to open this file in an editor"></span>
    <span id="copyPathBtn" class="copy-path-icon" role="button" title="Copy the file path to the clipboard">${SYMBOLS.copyPath.glyph}</span>
  </div>
  <div class="toolbar" id="toolbar">
    <button data-cmd="resume" title="Resume execution" aria-label="Resume execution">${TOOLBAR_ICONS.resume}</button>
    <button data-cmd="runToCursor" id="runToCursorBtn" disabled title="Run to Cursor" aria-label="Run to Cursor">${TOOLBAR_ICONS.runToCursor}</button>
    <button data-cmd="stepOver" title="Step over (from the selected frame)" aria-label="Step over">${TOOLBAR_ICONS.stepOver}</button>
    <button data-cmd="stepInto" title="Step into" aria-label="Step into">${TOOLBAR_ICONS.stepInto}</button>
    <button data-cmd="stepThrough" title="Step through blocks" aria-label="Step through blocks">${TOOLBAR_ICONS.stepThrough}</button>
    <button data-cmd="restartFrame" title="Restart the selected frame" aria-label="Restart the selected frame">${TOOLBAR_ICONS.restartFrame}</button>
    <button data-cmd="terminate" class="danger" title="Terminate the process" aria-label="Terminate the process">${TOOLBAR_ICONS.terminate}</button>
  </div>
  <div class="flash" id="flash" style="display:none;"></div>
  <div class="error" id="error"></div>
  <div class="dnu-bar" id="dnuBar"></div>
  <div class="main" id="main" style="--stack-basis: ${stackBasis};">
    <div class="pane stack-pane">
      <div class="pane-title">Call Stack</div>
      <div class="marks-bar" id="marksBar" style="display:none;"></div>
      <ul class="stack" id="stack"></ul>
    </div>
    <div class="splitter" id="splitter" title="Drag to resize"></div>
    <div class="pane vars-pane">
      <div class="pane-title">Variables</div>
      <div class="vars" id="variables"></div>
    </div>
  </div>
  ${evaluatePaneHtml()}
  <div id="ctxmenu" class="ctx-menu" role="menu">
    <div class="ctx-item" id="copyFrameItem" role="menuitem">Copy Frame</div>
    <div class="ctx-item" id="browseFrameItem" role="menuitem" style="display:none;">Browse</div>
    <div class="ctx-item" id="homeFrameItem" role="menuitem" style="display:none;">Go to home method</div>
    <div class="ctx-item" id="frameImplItem" role="menuitem" style="display:none;">Implement in…</div>
    <div class="ctx-item" id="frameEvalItem" role="menuitem">Evaluate in this frame…</div>
    <div class="ctx-item" id="dismissMarkItem" role="menuitem" style="display:none;">Dismiss Assistant Mark</div>
  </div>
  <div id="varctxmenu" class="ctx-menu" role="menu">
    <div class="ctx-item" id="varInspectItem" role="menuitem">Inspect</div>
  </div>
  <!-- Progress/busy overlay (#9): hidden until a slow server op crosses the delay.
       The Cancel button shows only when the running op is cancellable. -->
  <div id="busyOverlay" class="busy-overlay" style="display:none;">
    <div class="busy-box">
      <div class="busy-spinner" role="img" aria-label="Working"></div>
      <button id="busyCancel" class="busy-cancel" type="button" style="display:none;">Cancel</button>
    </div>
  </div>
  <script nonce="${nonce}">${evaluatePaneJs}</script>
  <script nonce="${nonce}">${debuggerViewJs}</script>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    DebuggerView.init({
      list: document.getElementById('stack'),
      menu: document.getElementById('ctxmenu'),
      copyFrameItem: document.getElementById('copyFrameItem'),
      browseFrameItem: document.getElementById('browseFrameItem'),
      homeFrameItem: document.getElementById('homeFrameItem'),
      frameImplItem: document.getElementById('frameImplItem'),
      copyBtn: document.getElementById('copyBtn'),
      dumpBtn: document.getElementById('dumpBtn'),
      evalToggle: document.getElementById('evalToggle'),
      evalClear: document.getElementById('evalClear'),
      evalbar: document.getElementById('evalbar'),
      evalToolbar: document.getElementById('evalToolbar'),
      frameEvalItem: document.getElementById('frameEvalItem'),
      dismissMarkItem: document.getElementById('dismissMarkItem'),
      marksBar: document.getElementById('marksBar'),
      maximizeBtn: document.getElementById('maximizeBtn'),
      saveNotice: document.getElementById('saveNotice'),
      savePath: document.getElementById('savePath'),
      copyPathBtn: document.getElementById('copyPathBtn'),
      error: document.getElementById('error'),
      flash: document.getElementById('flash'),
      dnuBar: document.getElementById('dnuBar'),
      toolbar: document.getElementById('toolbar'),
      runToCursorBtn: document.getElementById('runToCursorBtn'),
      variables: document.getElementById('variables'),
      evalInput: document.getElementById('evalInput'),
      evalResult: document.getElementById('evalResult'),
      main: document.getElementById('main'),
      splitter: document.getElementById('splitter'),
      varMenu: document.getElementById('varctxmenu'),
      varInspectItem: document.getElementById('varInspectItem'),
      busyOverlay: document.getElementById('busyOverlay'),
      busyCancel: document.getElementById('busyCancel'),
    }, vscode);
    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
  }

  private dispose(): void {
    this.disposed = true; // an in-flight Nb step/trim continuation must skip the dead panel
    this.gone.abort();
    // Leave the registry FIRST. This method runs as an event listener, so
    // anything it throws is swallowed by VS Code and the rest of it is skipped —
    // and a panel left in `panels` after that is not merely leaked state: the
    // next halt reads it while deciding where to open, and fails there instead.
    // Whatever else goes wrong below, it goes wrong for this panel alone.
    DebuggerPanel.panels.get(this.sessionId)?.delete(this);
    try {
      this.tearDown();
    } finally {
      // Last, and in a finally so `onCleared` always fires: the clear holds the
      // session on a worker, and the releases above are main-thread GCI calls.
      // Closing the panel terminates the suspended process it owned (same as
      // dismissing the error notifier) unless it is bookmarked; best-effort, the
      // session may be gone.
      const cleared = this.onCleared;
      if (!this.processReleasedByCaller) {
        const { sessionId, gsProcess } = this;
        const beingCleared =
          DebuggerPanel.processesBeingCleared.get(sessionId) ?? new Set<bigint>();
        DebuggerPanel.processesBeingCleared.set(sessionId, beingCleared.add(gsProcess));
        // Not when the promise settles: behind a stopped run it settles before the clear runs.
        const clearRan = (): void => void beingCleared.delete(gsProcess);
        void debug
          .clearStack(this.session, gsProcess, clearRan, { waitForRun: true })
          .then(cleared, cleared);
      }
    }
  }

  private tearDown(): void {
    if (this.releaseAutoCommit(false)) {
      const what = this.processReleasedByCaller
        ? "the Debugger couldn't open, so the halted run's changes were not committed."
        : 'the debugged run did not finish, so its changes were not committed.';
      void vscode.window.showWarningMessage(
        `Session ${this.sessionId}: ${what} Abort to discard them — your next change would commit them.`,
      );
    }
    // Capture the pair's columns before the tabs start closing — the panel is
    // already disposed, so this is the remembered value, not a live read.
    const ourColumns = [this.panelGroupColumn, this.sourceGroupColumn];
    if (this.layoutSampler) {
      clearInterval(this.layoutSampler);
      this.layoutSampler = undefined;
    }
    // Release any pinned revert originals so closing the debugger never leaks the
    // session's export set.
    this.clearUndoState();
    // Drop the step-point highlight from the companion editor (which outlives
    // the panel) so a stale highlight doesn't linger after the debugger closes.
    this.decoratedEditor?.setDecorations(DebuggerPanel.stepPointDecoration, []);
    this.decoratedEditor = undefined;
    // Likewise drop the inline-value overlay from the (outliving) source editor.
    this.inlineDecoratedEditor?.setDecorations(DebuggerPanel.inlineValueDecoration, []);
    this.inlineDecoratedEditor = undefined;
    // …and the accent wash: a source tab can outlive the panel (the user may
    // have pinned it), and a document still tinted like a debugger's is a lie.
    for (const editor of this.tintedEditors) {
      editor.setDecorations(DebuggerPanel.sourceTintDecoration, []);
    }
    this.tintedEditors.clear();
    // The source pane is going away — drop its inline-values CodeLens too. (This
    // panel was already removed from `panels` above, so the lens won't re-appear.)
    DebuggerPanel.refreshSourceCodeLenses();
    // Close the companion source editor and any enhanced inspectors this debugger
    // opened — they're artifacts of this debugger and shouldn't outlive it.
    void DebuggerPanel.closeEmptyGroups(ourColumns, this.closeSourceEditors()).catch(() => {
      // Fire-and-forget from an event listener: a sweep that fails is untidy,
      // never fatal, and must not surface as an unhandled rejection.
    });
    // Drop this panel's source tabs from the persisted orphan set (it was already
    // removed from `panels` above, so the union now excludes it). A clean dispose
    // thus leaves nothing to reap; only a window-close-with-debugger-open does.
    DebuggerPanel.persistLiveSourceUris();
    for (const inspector of this.openedInspectors) inspector.close();
    this.openedInspectors.clear();
    // Release this panel's stashed read-only source.
    for (const key of this.stashedSourceKeys) DebuggerPanel.readOnlySources.delete(key);
    this.stashedSourceKeys.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  /**
   * Close the debugger's own editor groups once they're empty.
   *
   * VS Code only retires a group by itself when its last *editor* closes, and
   * the source group we carve is created empty — so a debugger that opens and
   * closes can leave two empty groups behind. They are not merely untidy: every
   * one of them shifts the ViewColumn numbers along, and the next debugger's
   * group gets nested inside them rather than opening as a plain column, which
   * is the shape that used to defeat the split entirely.
   *
   * Waits on the tab closes themselves rather than guessing at them with a
   * timer. A group is only
   * empty once its tabs have actually gone, and "next macrotask" is a guess
   * about that, not a guarantee: sweep too early and the debugger's own group
   * still looks occupied (so it survives, which is the accumulation this exists
   * to prevent), or a user's group is transiently empty mid-renumber and gets
   * closed instead. Only ever closes a group that is genuinely empty, so
   * anything the user put there survives either way.
   *
   * That wait is bounded, because one tab can hold the whole sweep hostage:
   * `tabGroups.close()` resolves only once the editor is really gone, and a
   * DIRTY tab puts a modal save/discard/cancel prompt in front of that, pending
   * for as long as the user leaves the dialog standing. The panel's own group is
   * empty and has nothing to save, so it shouldn't wait on somebody else's
   * prompt. After the deadline we sweep what is empty NOW and then sweep again
   * when the closes finally land — the emptiness check is what keeps both passes
   * safe, so an early one simply finds nothing to do.
   */
  private static async closeEmptyGroups(
    columns: (vscode.ViewColumn | undefined)[],
    tabsClosed: Promise<unknown>,
  ): Promise<void> {
    const wanted = columns.filter((c): c is vscode.ViewColumn => c !== undefined);
    if (wanted.length === 0) return;
    // Captured before the wait below, which a modal save prompt can stretch out for
    // as long as the user leaves the dialog standing — long enough for another
    // debugger to open and renumber the columns these are. See columnLayoutGeneration.
    const generation = DebuggerPanel.columnLayoutGeneration;
    const sweep = (): void => {
      if (DebuggerPanel.columnLayoutGeneration !== generation) return;
      for (const group of vscode.window.tabGroups.all) {
        if (group.tabs.length === 0 && wanted.includes(group.viewColumn)) {
          void Promise.resolve(vscode.window.tabGroups.close(group)).catch(() => {});
        }
      }
    };
    // A rejected close is no reason to abandon the groups that DID close: VS
    // Code throws outright for a tab that vanished from under us between our
    // scan and the close ("Tab close: Invalid tab not found!").
    const settled = tabsClosed.then(
      () => true,
      () => true,
    );
    let deadline: ReturnType<typeof setTimeout>;
    const raced = await Promise.race([
      settled,
      new Promise<false>((resolve) => {
        deadline = setTimeout(() => resolve(false), EMPTY_GROUP_SWEEP_DEADLINE_MS);
      }),
    ]);
    clearTimeout(deadline!); // the usual case: the closes won, so drop the timer
    sweep();
    if (!raced) {
      await settled;
      sweep();
    }
  }

  /**
   * Close the companion source tabs this panel opened. A `gemstone://` method is
   * closed ONLY in our own source column — never the user's own copy of the same
   * method open elsewhere (e.g. the System Browser). Our private read-only scheme
   * is unique to this debugger, so it's safe to close in any column. When the
   * source column is unknown we therefore close only the read-only tabs (closing
   * a shared `gemstone://` everywhere would be the very bug the guard prevents).
   */
  private closeSourceEditors(): Promise<unknown> {
    if (this.shownSourceUris.size === 0 && this.dnuMethodUris.size === 0) {
      return Promise.resolve();
    }
    const closing: Thenable<unknown>[] = [];
    // The source group's ViewColumn can have been renumbered since we captured
    // it (VS Code reassigns columns positionally when groups open/close — e.g. a
    // enhanced inspector opening Beside). The live source editor reports its CURRENT
    // column, so prefer that; fall back to the captured number.
    const sourceColumn = this.sourceGroupColumn;
    for (const group of vscode.window.tabGroups.all) {
      const inOurColumn = sourceColumn !== undefined && group.viewColumn === sourceColumn;
      for (const tab of group.tabs) {
        if (!(tab.input instanceof vscode.TabInputText)) continue;
        const uriStr = tab.input.uri.toString();
        // A DNU template / its compiled method was created BY this debugger, so
        // it's safe to close in ANY column (the FS provider may have swapped the
        // template tab to the compiled method, and possibly into another column).
        if (this.dnuMethodUris.has(uriStr)) {
          closing.push(vscode.window.tabGroups.close(tab));
          continue;
        }
        if (!this.shownSourceUris.has(uriStr)) continue;
        if (inOurColumn || tab.input.uri.scheme === READONLY_SOURCE_SCHEME) {
          closing.push(vscode.window.tabGroups.close(tab));
        }
      }
    }
    this.shownSourceUris.clear();
    this.dnuMethodUris.clear();
    this.sourceEditor = undefined;
    return Promise.all(closing);
  }
}

keepProcessesWhere((sessionId, process) => DebuggerPanel.owns(sessionId, process));
