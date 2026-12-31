/**
 * Safe delete: the question asked before a method, class, instance variable or class
 * variable is removed.
 *
 * Deleting used to be unguarded — a modal every time, whatever the target, and you found
 * out from a doesNotUnderstand or a failed recompile that something still needed it. Here
 * the reference scan comes first, and the answer decides the interaction:
 *
 *   - nothing references the target → no question at all; the caller deletes and announces
 *     it afterwards, so an unasked deletion is still visible;
 *   - something does → a confirmation that says how many and which — one line per
 *     referencing class — can show them, and only then offers to remove anyway. Opening one
 *     of those references abandons the deletion: the user went to look at code, which is not
 *     an answer to the question, and the question should not chase them there.
 *
 * References are a confirmation rather than a refusal on purpose: deleting a referenced
 * thing is sometimes exactly the intent (the callers are going too), and refusing outright
 * would take away something the Explorer can do today. What the guard changes is that you
 * are told first.
 *
 * What a scan can and cannot see is worth being honest about. For a METHOD the question is
 * asked of the selector, image-wide, because that is what the image can answer — so a
 * dispatch through `perform:` or a symbol built at runtime is invisible to it, and a
 * same-named selector on an unrelated class is a false positive. The caller narrows this
 * where it can: removing an override is not offered as a risk at all, since those sends
 * resolve to the inherited implementation. For the two VARIABLE kinds the scan is exact —
 * bytecode access and binding identity leave no room for either error.
 *
 * The scans themselves live with the queries — sendersOfAsync, referencesToClassInDictAsync,
 * methodsAccessingInstVarAsync, methodsAccessingClassVarAsync — so this module is pure decision,
 * and unit-tests without a stone.
 */
import * as vscode from 'vscode';
import { MethodSearchResult } from '../queries/methodSearch';
import { compareMethods, compareNames } from '../methodOrder';
import { showMethodResults } from '../methodResultsPicker';

export type SafeDeleteKind =
  | 'method'
  | 'class'
  | 'instance variable'
  | 'class variable'
  // Several removed as one action, e.g. `3 methods`.
  | `${number} methods`
  | `${number} instance variables`;

/** Whether the target is several things at once, e.g. `3 methods`. */
function isSeveral(kind: SafeDeleteKind): boolean {
  return /^\d+ /.test(kind);
}

/** What is about to be deleted, and everything known about why it might not be safe. */
export interface SafeDeleteTarget {
  kind: SafeDeleteKind;
  /** How the target reads after its kind: `#at: from Array`, `Doomed from UserGlobals`,
   *  `balance from Account`. */
  label: string;
  /** Methods that still reference the target. Empty means nothing does — the whole point
   *  of the guard. Callers exclude references that go away WITH the target (a recursive
   *  self-send, a doomed subclass's method), which are not reasons to ask. */
  references: MethodSearchResult[];
  /** Non-method reasons this deletion takes more with it than the target — the subclasses
   *  that go with a class. Presence forces a confirmation, but there is nothing to browse. */
  blockers?: string[];
  /** Heading for the blocker line. */
  blockerLead?: string;
  /** An extra line for the confirmation, e.g. the not-committed-yet reminder. */
  note?: string;
  /** Why the reference scan could not answer. Set means we do not KNOW the target is
   *  unreferenced, so the deletion is confirmed rather than assumed safe. */
  scanFailed?: string;
  /** The scan came back at the server-side row cap, so `references` is a page rather than
   *  the whole truth and the count is reported as a floor. Set by the caller from the RAW
   *  scan, before it excludes the references that go away with the target: those exclusions
   *  can take a capped 500 down to 499, and a count that no longer looks capped would then be
   *  stated as exact fact when the real number may be thousands. */
  truncated?: boolean;
  /** Label for the confirm button; defaults to `Remove Anyway` when something is in the
   *  way and `Remove` when the only reason to ask is that we could not check. */
  confirmLabel?: string;
  /** Replaces "nothing referenced it" in the notification for a deletion that goes through
   *  unasked for a reason other than having no references at all — removing an override,
   *  where the senders survive because they resolve to the inherited implementation. */
  silentNote?: string;
}

/** What the guard decided. `silent` means nothing was in the way and no question was
 *  asked — the caller deletes and then calls announceSilentDelete. */
export type SafeDeleteDecision = 'silent' | 'confirmed' | 'cancelled';

const SHOW_REFERENCES = 'Show References…';

/** How many blockers to name before summarising the rest. */
const NAMED_BLOCKER_LIMIT = 8;

/** How many receivers to give a line of their own before summarising the rest. */
const NAMED_RECEIVER_LIMIT = 8;

/** How many selectors to name on one receiver's line before summarising that line. */
const NAMED_SELECTOR_LIMIT = 6;

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

function listing(items: string[]): string {
  const shown = items.slice(0, NAMED_BLOCKER_LIMIT);
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join(', ')}, …(+${rest} more)` : shown.join(', ');
}

/** How a non-default method environment is named in the dialog. Environment 0 is left
 *  unadorned so the ordinary single-environment stone reads exactly as it always did.
 *
 *  This goes on the RECEIVER, which is why it is bracketed and sits mid-name rather than
 *  taking `describeMethodResult`'s trailing ` · env N`: a grouped line carries several
 *  selectors (`Account [env 1] >> #balance, #deposit:`), and a suffix at the end of that
 *  line would read as applying only to the last of them. The two spellings name the same
 *  thing in two different positions, not two different things. */
export function environmentSuffix(environmentId: number): string {
  return environmentId === 0 ? '' : ` [env ${environmentId}]`;
}

/** The referencing methods as one line per receiver, the receiver named once however many
 *  of its methods are involved:
 *
 *      Account >> #balance, #deposit:
 *      Account class >> #resetCount
 *      Savings >> #accrue
 *
 *  Removing an instance or class variable usually hits several methods of the SAME class,
 *  so repeating the class name on every entry was most of the text and made the list hard
 *  to scan. A class and its metaclass are different receivers and stay on separate lines —
 *  `Account >> #x` and `Account class >> #x` are different methods.
 *
 *  So are `Account >> #x` in environment 0 and `Account >> #x` in environment 1, and those
 *  get their own line too, labelled with the environment:
 *
 *      Account >> #balance
 *      Account [env 1] >> #balance
 *
 *  Without the label the two are indistinguishable, and the reader is told "1 method" for
 *  what is really two — the same collapse the scans themselves were just fixed not to make.
 *  Environment 0 stays unlabelled, so nothing changes on a stone that never raised
 *  `gemstone.maxEnvironment`, which is the overwhelmingly common case.
 *
 *  Receivers are ordered by name, instance side before class side, then by environment, and
 *  each receiver's selectors by name, so the same reference set always reads the same way. A
 *  superclass, or any class outside the target's own hierarchy, is just another receiver and
 *  likewise appears once: senders of a method and references to a class can come from
 *  anywhere in the image. (A VARIABLE's accessors cannot come from a superclass — the scan
 *  starts at the class that declares it and walks down — so those lists only ever name that
 *  class and its subclasses.) */
export function groupReferencesByReceiver(references: MethodSearchResult[]): string[] {
  const byReceiver = new Map<
    string,
    {
      receiver: string;
      className: string;
      isMeta: boolean;
      environmentId: number;
      selectors: string[];
    }
  >();
  for (const r of references) {
    const receiver = `${r.className}${r.isMeta ? ' class' : ''}${environmentSuffix(r.environmentId)}`;
    const key = `${r.className}|${r.isMeta}|${r.environmentId}`;
    const group = byReceiver.get(key) ?? {
      receiver,
      className: r.className,
      isMeta: r.isMeta,
      environmentId: r.environmentId,
      selectors: [],
    };
    // The caller dedupes on all four parts of a method's identity, so a repeat here would
    // be the same method twice; don't render it twice if one slips through.
    if (!group.selectors.includes(r.selector)) group.selectors.push(r.selector);
    byReceiver.set(key, group);
  }

  // Sort on the parts rather than the rendered string, so the order does not depend on how a
  // collator weighs the space in `Account class` or the bracket in `[env 1]`.
  const groups = [...byReceiver.values()].sort((a, b) =>
    compareMethods({ ...a, selector: '' }, { ...b, selector: '' }),
  );
  for (const group of groups) group.selectors.sort(compareNames);
  const shown = groups.slice(0, NAMED_RECEIVER_LIMIT);
  const restReceivers = groups.length - shown.length;

  const lines = shown.map(({ receiver, selectors }) => {
    const named = selectors.slice(0, NAMED_SELECTOR_LIMIT);
    const rest = selectors.length - named.length;
    const tail = rest > 0 ? `, …(+${rest} more)` : '';
    return `${receiver} >> ${named.map((sel) => `#${sel}`).join(', ')}${tail}`;
  });
  if (restReceivers > 0) {
    lines.push(`…(+${restReceivers} more ${plural(restReceivers, 'class', 'classes')})`);
  }
  return lines;
}

function detailFor(target: SafeDeleteTarget): string {
  const lines: string[] = [];
  const it = isSeveral(target.kind) ? 'them' : 'it';
  if (target.scanFailed) {
    lines.push(`Could not check what references ${it}: ${target.scanFailed}`);
  }
  if (target.references.length > 0) {
    const n = target.references.length;
    // The scan is capped server-side and the client cannot tell a full page from an exact
    // answer, so at the cap the count is stated as a floor rather than as fact. Saying
    // "500 methods reference it" when the truth may be thousands is a worse failure than
    // hedging, because the whole point of the dialog is that its numbers can be trusted.
    //
    // Whether the cap was hit is the CALLER's observation of the raw scan, not something to
    // re-derive from `n`: by the time the references reach here the caller has dropped the
    // ones that go away with the target, so a capped scan can arrive under the cap and would
    // then read as exact.
    const atCap = target.truncated === true;
    const count = atCap ? `At least ${n}` : `${n}`;
    lines.push(
      `${count} ${plural(n, 'method', 'methods')} still ${plural(n, 'references', 'reference')} ${it}${atCap ? ' (the list below is not complete)' : ''}:`,
    );
    // One line per referencing class, so the block reads as a list rather than a paragraph.
    lines.push(groupReferencesByReceiver(target.references).join('\n'));
  }
  if (target.blockers && target.blockers.length > 0) {
    lines.push(`${target.blockerLead ?? 'Also removed'}: ${listing(target.blockers)}`);
  }
  if (target.note) lines.push(target.note);
  return lines.join('\n\n');
}

function nothingInTheWay(target: SafeDeleteTarget): boolean {
  return (
    target.references.length === 0 &&
    !(target.blockers && target.blockers.length > 0) &&
    !target.scanFailed
  );
}

/** Decide whether the deletion goes ahead, asking only when something might break. */
export async function decideSafeDelete(
  sessionId: number,
  target: SafeDeleteTarget,
): Promise<SafeDeleteDecision> {
  if (nothingInTheWay(target)) return 'silent';

  const confirmLabel =
    target.confirmLabel ?? (target.references.length > 0 ? 'Remove Anyway' : 'Remove');
  const buttons = target.references.length > 0 ? [SHOW_REFERENCES, confirmLabel] : [confirmLabel];
  const message = `Remove ${target.kind} ${target.label}?`;
  const detail = detailFor(target);

  // Browsing is a detour, and how it ends decides whether the question comes back. OPENING
  // one of the references means the user has gone to read that method — they are somewhere
  // else now, doing something other than deleting, so re-raising a modal over the code they
  // just asked to see would be an interruption, and one whose default action is
  // destructive. Closing the list without opening anything is the opposite: they looked at
  // the list, learned what it said, and are still deciding — so ask again.
  //
  // With exactly ONE reference there is no list to close: showMethodResults opens the single
  // result outright, so Show References… ends the deletion in a single click and starting it
  // again is how you go through with it. That is the same rule, not an exception to it — the
  // user is now reading that method either way — and it errs toward not deleting.
  for (;;) {
    const choice = await vscode.window.showWarningMessage(
      message,
      { modal: true, detail },
      ...buttons,
    );
    if (choice === SHOW_REFERENCES) {
      const opened = await showMethodResults(
        sessionId,
        target.references,
        `References to ${target.kind} ${target.label}`,
      );
      if (opened) return 'cancelled';
      continue;
    }
    return choice === confirmLabel ? 'confirmed' : 'cancelled';
  }
}

/** Report a deletion the user was never asked about, so it does not happen invisibly.
 *  Only for the `silent` decision — a confirmed deletion already had the user's attention. */
export function announceSilentDelete(target: SafeDeleteTarget): void {
  void vscode.window.showInformationMessage(silentDeleteMessage(target));
}

/** Said when a removal the user went ahead with never started: a run held the session. */
export function announceNotRemoved(target: Pick<SafeDeleteTarget, 'kind' | 'label'>): void {
  void vscode.window.showWarningMessage(
    `The ${target.kind} ${target.label} ${isSeveral(target.kind) ? 'were' : 'was'} not removed: a run is still going on this session. Try again once it ends.`,
  );
}

/** The same sentence, for a caller that has its own notice to put it on — a deletion that is
 *  also UNDOABLE says both things at once rather than stacking two notices for one action, and
 *  only `notifyUndoable` can carry the button (#434). */
export function silentDeleteMessage(target: SafeDeleteTarget): string {
  return `Removed ${target.kind} ${target.label} — ${target.silentNote ?? 'nothing referenced it'}.`;
}
