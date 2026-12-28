import type { TableRow } from './answerFormats';
import type { PreviewCard } from '../refactoring/renameInstVarPanelHtml';
import { shapeOfDefinition } from './queries/classDiagram';

/** An instance variable and the class of what it holds, or of each thing it holds (`many`). */
export interface HeldClass {
  variable: string;
  className: string;
  many?: boolean;
  note?: string;
}

/**
 * A change the Jasper Assistant proposes to the user's code, with the source it replaces as the
 * stone had it when the proposal was read. Nothing is compiled until the user applies it.
 */
export type ProposedChange = ChangeTo & {
  /** The part of its proposal it came in, for one sent in parts. */
  part?: number;
};

type ChangeTo =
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
      /** Where the method is filed: a method's editor is opened by it. */
      category: string;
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
      /** What its instance variables hold, as the assistant says: for the class diagram. */
      holds?: readonly HeldClass[];
    }
  | {
      kind: 'classComment';
      className: string;
      dictName: string;
      /** The comment the class stores now: empty for none, and for a class not there yet. */
      oldSource: string;
      newSource: string;
      why?: string;
    }
  | {
      kind: 'deleteClass';
      className: string;
      dictName: string;
      /** Its definition, as for a class definition. */
      oldSource: string;
      why?: string;
    }
  | {
      /** Into another dictionary, another class category, or both. */
      kind: 'moveClass';
      className: string;
      /** The dictionary it is in now. */
      dictName: string;
      toDictName?: string;
      toCategory?: string;
      /** Its definition now, and as it reads once moved: only the definition's dictionary and
       *  category differ. Shown, never applied as source: moving a class keeps the same class. */
      oldSource: string;
      newSource: string;
      why?: string;
    };

/** The changes to a class as a whole, rather than to one of its methods. */
export type ClassChange = Extract<
  ProposedChange,
  { kind: 'classDefinition' | 'classComment' | 'deleteClass' | 'moveClass' }
>;

export function isClassChange(c: ProposedChange): c is ClassChange {
  return (
    c.kind === 'classDefinition' ||
    c.kind === 'classComment' ||
    c.kind === 'deleteClass' ||
    c.kind === 'moveClass'
  );
}

export interface Proposal {
  title: string;
  /** Why the changes are made, in a sentence or two. */
  reason?: string;
  changes: ProposedChange[];
  /** For a proposal that creates classes: expressions using one of them, opened in a Workspace
   *  once it is applied, as show_example_in_workspace takes them. */
  example?: { className: string; code: string };
  /** For one too big for a single call: how many parts the assistant said there are, and those
   *  that have come, in order. */
  parts?: { total: number; sent: ProposalPart[] };
}

/** One call's share of a proposal, numbered from 1. */
export interface ProposalPart {
  number: number;
  name?: string;
}

/** The most changes the assistant sends in one call; a bigger proposal comes in parts. */
export const PROPOSAL_LIMIT = 40;

/** The parts the assistant said there are that have not come. */
export function missingParts(p: Proposal): number[] {
  const sent = new Set((p.parts?.sent ?? []).map((s) => s.number));
  return Array.from({ length: p.parts?.total ?? 0 }, (_, i) => i + 1).filter((n) => !sent.has(n));
}

/** "part 3", "parts 2 and 3". */
export function partsNamed(numbers: readonly number[]): string {
  const last = String(numbers.at(-1));
  if (numbers.length < 2) return `part ${last}`;
  return `parts ${numbers.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * `sent`, which is part `part.number` of `part.of`, with the parts that came before it. A part
 * sent again takes the place of its earlier self, and a change takes the place of one an earlier
 * part makes to the same thing: applied one after the other, the second would be refused, its
 * source having changed. Part 1 starts over, so the same request made again later does not join
 * what was proposed the first time.
 */
export function joinPart(
  earlier: Proposal | undefined,
  sent: Proposal,
  part: ProposalPart & { of: number },
): Proposal {
  const { number, name } = part;
  const before = number > 1 && earlier?.parts ? earlier : undefined;
  const target = (c: ProposedChange) => `${c.dictName} ${changeName(c)}`;
  const again = new Set(sent.changes.map(target));
  const parts = [
    ...(before?.parts?.sent ?? []).filter((s) => s.number !== number),
    { number, ...(name ? { name } : {}) },
  ].sort((a, b) => a.number - b.number);
  const reason = before?.reason ?? sent.reason;
  const example = sent.example ?? before?.example;
  return {
    title: before?.title ?? sent.title,
    ...(reason ? { reason } : {}),
    changes: [
      ...(before?.changes ?? []).filter((c) => c.part !== number && !again.has(target(c))),
      ...sent.changes.map((c) => ({ ...c, part: number })),
    ],
    ...(example ? { example } : {}),
    parts: { total: Math.max(part.of, parts[parts.length - 1].number), sent: parts },
  };
}

/** A change as the assistant made it, without the stone's side, which a reread replaces. */
const changeKey = (c: ProposedChange) => JSON.stringify({ ...c, oldSource: undefined });

/** Where each change of `from` is in `to`, by index, to keep what the user did with it. Nothing
 *  is kept from a different proposal under the same title, unless `to` is the same model with
 *  more of its parts. */
export function keptChanges(from: Proposal, to: Proposal): Map<number, number> {
  const was = from.changes.map(changeKey);
  const is = to.changes.map(changeKey);
  const same = was.length === is.length && was.every((key, i) => key === is[i]);
  if (!same && !(from.parts && to.parts)) return new Map();
  return new Map(
    was.flatMap((key, i): [number, number][] => {
      const at = same ? i : is.indexOf(key);
      return at < 0 ? [] : [[i, at]];
    }),
  );
}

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

/** `Class>>selector`, `Class class>>selector`, `Class (class definition)`, `Class (class
 *  comment)`, or `Class (class)` for the class as a whole. */
export function changeName(c: ProposedChange): string {
  if (c.kind === 'classDefinition') return `${c.className} (class definition)`;
  if (c.kind === 'classComment') return `${c.className} (class comment)`;
  if (c.kind === 'deleteClass' || c.kind === 'moveClass') return `${c.className} (class)`;
  return `${c.className}${c.isMeta ? ' class' : ''}>>${c.selector}`;
}

export function changeNewSource(c: ProposedChange): string {
  return c.kind === 'deleteMethod' || c.kind === 'deleteClass' ? '' : c.newSource;
}

/** What the change does, in a word or two, for its badge. */
export function changeAction(c: ProposedChange): string {
  if (c.kind === 'deleteMethod') return 'delete';
  if (c.kind === 'deleteClass') return 'delete class';
  if (c.kind === 'moveClass') return 'move class';
  if (c.kind === 'classComment') return c.oldSource ? 'comment' : 'new comment';
  if (c.kind === 'classDefinition') return c.oldSource ? 'class definition' : 'new class';
  return c.oldSource ? 'changed' : 'new method';
}

/** The places of the class definitions, each after its superclass's when that is defined too:
 *  otherwise in the order given. */
function definitionOrder(changes: readonly ProposedChange[]): number[] {
  const at = new Map<string, number>();
  changes.forEach((c, i) => {
    if (c.kind === 'classDefinition' && !at.has(c.className)) at.set(c.className, i);
  });
  const ordered = new Set<number>();
  const visiting = new Set<number>();
  const place = (i: number) => {
    const c = changes[i];
    if (c.kind !== 'classDefinition' || ordered.has(i) || visiting.has(i)) return;
    visiting.add(i);
    const above = at.get(shapeOfDefinition(c.newSource).superclassName);
    if (above !== undefined) place(above);
    ordered.add(i);
  };
  changes.forEach((_, i) => place(i));
  return [...ordered];
}

/** The order changes are applied in: class definitions first, a superclass before its
 *  subclasses, so a method that uses a new instance variable compiles; then class comments and methods; deletions last, so a method a change still
 *  calls is not gone before the change that stops calling it, and a class last of all, after
 *  the changes that stop using it. */
export function applyOrder(changes: readonly ProposedChange[]): number[] {
  const rank = {
    classDefinition: 0,
    classComment: 1,
    method: 2,
    deleteMethod: 3,
    moveClass: 4,
    deleteClass: 5,
  };
  const definitions = new Map(definitionOrder(changes).map((i, place) => [i, place]));
  return changes
    .map((c, i) => ({ i, r: rank[c.kind], place: definitions.get(i) ?? i }))
    .sort((a, b) => a.r - b.r || a.place - b.place)
    .map((e) => e.i);
}

/** The class or method a proposed change is to, as the stone has it now: nothing when it is not
 *  there yet, or no longer. */
export function changeOpens(c: ProposedChange): TableRow['opens'] {
  if (!c.oldSource) return undefined;
  if (isClassChange(c)) {
    return {
      kind: 'class',
      entry: { dictIndex: 0, dictName: c.dictName, className: c.className },
    };
  }
  return {
    kind: 'method',
    method: {
      dictName: c.dictName,
      className: c.className,
      isMeta: c.isMeta,
      selector: c.selector,
      category: c.category,
      environmentId: 0,
    },
  };
}

/** What applying a change did: the source it replaced, and the text that replaced it. */
export interface AppliedChange {
  before: string;
  after: string;
}

/** The applied changes the stone has not gone back on: one whose source is again what it replaced
 *  (an abort, or an undo, took it back) is offered to apply again. Judged by what it replaced, both
 *  read from the stone alike, rather than by the text applied, which GemStone may lay out its own
 *  way, as it does a class definition. */
export function stillApplied(
  p: Proposal,
  applied: ReadonlyMap<number, AppliedChange>,
): Map<number, AppliedChange> {
  return new Map([...applied].filter(([i, done]) => p.changes[i]?.oldSource !== done.before));
}

function partLabel(p: Proposal, number: number): string {
  const name = p.parts?.sent.find((s) => s.number === number)?.name;
  return `Part ${number}${name ? `: ${name}` : ''}`;
}

/** The changes as the refactorings' preview draws them, in the order they are applied. One still
 *  to apply is optional and can be opened in the diff editor. One already applied (`applied`,
 *  by index) stays, to show what it changed, but cannot be ticked; so does one the stone already
 *  has some other way, showing just its source. The name of a change to something the stone has
 *  opens it. */
export function proposalCards(
  p: Proposal,
  applied: ReadonlyMap<number, AppliedChange> = new Map(),
): PreviewCard[] {
  return applyOrder(p.changes).map((i) => {
    const c = p.changes[i];
    const common = {
      id: String(i),
      label: changeName(c),
      group: c.className,
      ...(c.part ? { part: { number: c.part, label: partLabel(p, c.part) } } : {}),
      ...(c.why ? { note: c.why } : {}),
      required: false,
      opens: !!changeOpens(c),
    };
    const done = applied.get(i);
    if (done) {
      return {
        ...common,
        // Named as it was before it was applied: a new method is "changed" once it is there.
        badge: { text: `${changeAction({ ...c, oldSource: done.before })}: applied` },
        oldSource: done.before,
        newSource: done.after,
        done: true,
      };
    }
    if (c.oldSource === changeNewSource(c)) {
      return {
        ...common,
        badge: { text: 'already in the stone' },
        oldSource: c.oldSource,
        newSource: c.oldSource,
        done: true,
      };
    }
    return {
      ...common,
      badge: { text: changeAction(c), dashed: c.kind !== 'method' },
      oldSource: c.oldSource,
      newSource: changeNewSource(c),
      // A class goes, or moves, as it is: there is no source of it to edit first.
      openDiff: c.kind !== 'deleteClass' && c.kind !== 'moveClass',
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
 * not applied over: the run stops there, as it does at the first change that fails. `onChange`
 * is told each change before it is tried.
 */
export async function applyChanges(
  p: Proposal,
  ids: readonly number[],
  deps: ApplyDeps,
  texts: ReadonlyMap<number, string> = new Map(),
  onChange: (step: number, total: number, c: ProposedChange) => void = () => {},
): Promise<ApplyOutcome> {
  const order = applyOrder(p.changes).filter((i) => ids.includes(i));
  const applied: ProposedChange[] = [];
  const notes: string[] = [];
  for (let k = 0; k < order.length; k++) {
    const c = p.changes[order[k]];
    const rest = order.slice(k + 1).map((i) => p.changes[i]);
    onChange(k + 1, order.length, c);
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
