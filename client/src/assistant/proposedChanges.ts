import type { PreviewCard } from '../refactoring/renameInstVarPanelHtml';

/**
 * A change the Jasper Assistant proposes to the user's code, with the source it replaces as the
 * stone had it when the proposal was read. Nothing is compiled until the user applies it.
 */
export type ProposedChange =
  | {
      kind: 'method';
      className: string;
      isMeta: boolean;
      dictName: string;
      selector: string;
      category: string;
      /** Empty for a method that does not exist yet. */
      oldSource: string;
      newSource: string;
      why?: string;
    }
  | {
      kind: 'deleteMethod';
      className: string;
      isMeta: boolean;
      dictName: string;
      selector: string;
      oldSource: string;
      why?: string;
    }
  | {
      kind: 'classDefinition';
      className: string;
      dictName: string;
      /** The definition as Jasper's definition editor shows it, its category on a line of its
       *  own; empty for a class that does not exist yet. */
      oldSource: string;
      newSource: string;
      why?: string;
    };

export interface Proposal {
  title: string;
  /** Why the changes are made, in a sentence or two. */
  reason?: string;
  changes: ProposedChange[];
}

/** The most changes one proposal holds. */
export const PROPOSAL_LIMIT = 40;

/** The selector a method's source defines, read from its first line: `size`, `+ other`,
 *  `at: i put: v`. Undefined when the source starts with none. */
export function selectorOfSource(source: string): string | undefined {
  const text = source.replace(/^\s+/, '');
  // Keyword parts follow each other with nothing between them but their argument names.
  const part = /([A-Za-z_][A-Za-z0-9_]*:)\s*[A-Za-z_][A-Za-z0-9_]*\s*/y;
  const parts: string[] = [];
  for (let m = part.exec(text); m; m = part.exec(text)) parts.push(m[1]);
  if (parts.length > 0) return parts.join('');
  const binary = /^([-+*/\\~<>=@%|&?,]+)\s*[A-Za-z_]/.exec(text);
  if (binary) return binary[1];
  const unary = /^([A-Za-z_][A-Za-z0-9_]*)\b(?!:)/.exec(text);
  return unary ? unary[1] : undefined;
}

/** `Class>>selector`, `Class class>>selector`, or `Class (class definition)`. */
export function changeName(c: ProposedChange): string {
  if (c.kind === 'classDefinition') return `${c.className} (class definition)`;
  return `${c.className}${c.isMeta ? ' class' : ''}>>${c.selector}`;
}

export function changeNewSource(c: ProposedChange): string {
  return c.kind === 'deleteMethod' ? '' : c.newSource;
}

/** What the change does, in a word or two, for its badge. */
export function changeAction(c: ProposedChange): string {
  if (c.kind === 'deleteMethod') return 'delete';
  if (c.kind === 'classDefinition') return c.oldSource ? 'class definition' : 'new class';
  return c.oldSource ? 'changed' : 'new method';
}

/** The order changes are applied in: class definitions first, so a method that uses a new
 *  instance variable compiles; then methods; deletions last, so a method a change still
 *  calls is not gone before the change that stops calling it. */
export function applyOrder(changes: readonly ProposedChange[]): number[] {
  const rank = { classDefinition: 0, method: 1, deleteMethod: 2 };
  return changes
    .map((c, i) => ({ i, r: rank[c.kind] }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((e) => e.i);
}

/** The changes as the refactorings' preview draws them, in the order they are applied. Each is
 *  optional, and each can be opened in the diff editor; a change that would not change
 *  anything is left out. */
export function proposalCards(p: Proposal): PreviewCard[] {
  return applyOrder(p.changes)
    .filter((i) => p.changes[i].oldSource !== changeNewSource(p.changes[i]))
    .map((i) => {
      const c = p.changes[i];
      return {
        id: String(i),
        label: changeName(c),
        badge: { text: changeAction(c), dashed: c.kind !== 'method' },
        ...(c.why ? { note: c.why } : {}),
        oldSource: c.oldSource,
        newSource: changeNewSource(c),
        required: false,
        openDiff: true,
      };
    });
}

/** What applying one change needs from Jasper; each throws with a message the user can read. */
export interface ApplyDeps {
  /** The change's source as the stone has it now: empty when it is not there. */
  currentSource(c: ProposedChange): Promise<string>;
  /** Applies it, answering anything the user should know that did not stop it. */
  apply(c: ProposedChange, newSource: string): Promise<string | void>;
}

export interface ApplyOutcome {
  applied: ProposedChange[];
  /** The change that stopped the run, and why; the ones after it were not tried. */
  failed?: { change: ProposedChange; message: string };
  notTried: ProposedChange[];
  /** What applied changes left the user to know, such as methods a new class shape lost. */
  notes: string[];
}

/**
 * Apply the changes at `ids` (indexes into the proposal) in applyOrder, each with its text in
 * `texts` when the user edited it. A change whose source moved on since the proposal was read is
 * not applied over: the run stops there, as it does at the first change that fails.
 */
export async function applyChanges(
  p: Proposal,
  ids: readonly number[],
  deps: ApplyDeps,
  texts: ReadonlyMap<number, string> = new Map(),
): Promise<ApplyOutcome> {
  const order = applyOrder(p.changes).filter((i) => ids.includes(i));
  const applied: ProposedChange[] = [];
  const notes: string[] = [];
  for (let k = 0; k < order.length; k++) {
    const c = p.changes[order[k]];
    const rest = order.slice(k + 1).map((i) => p.changes[i]);
    try {
      const now = await deps.currentSource(c);
      if (now !== c.oldSource) {
        return {
          applied,
          failed: {
            change: c,
            message:
              'it changed in the stone after the assistant proposed this, so it was not ' +
              'overwritten. Its tab now shows it against the current source.',
          },
          notTried: rest,
          notes,
        };
      }
      const note = await deps.apply(c, texts.get(order[k]) ?? changeNewSource(c));
      if (note) notes.push(note);
      applied.push(c);
    } catch (e: unknown) {
      return {
        applied,
        failed: { change: c, message: e instanceof Error ? e.message : String(e) },
        notTried: rest,
        notes,
      };
    }
  }
  return { applied, notTried: [], notes };
}

/** The outcome in a sentence or two, for a notification. */
export function outcomeText(o: ApplyOutcome): string {
  const notes = o.notes.map((n) => ` ${n}`).join('');
  const done = o.applied.length;
  const total = done + (o.failed ? 1 : 0) + o.notTried.length;
  if (!o.failed) return `Applied ${done === 1 ? 'the change' : `all ${done} changes`}.${notes}`;
  const message = o.failed.message.trim().replace(/([^.!?])$/, '$1.');
  const stopped = `${changeName(o.failed.change)} was not applied: ${message}`;
  const rest = o.notTried.length
    ? ` The ${o.notTried.length} after it ${o.notTried.length === 1 ? 'was' : 'were'} not tried.`
    : '';
  return `Applied ${done} of ${total} changes.${notes} ${stopped}${rest}`;
}
