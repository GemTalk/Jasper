import { getMethodSource } from '../../queries/getMethodSource';
import type { QueryExecutor } from '../../queries/types';
import { classLookupExpr } from '../../queries/util';
import { GraphMethod, MethodRef, parseMethodRef, sendsCode } from './callGraph';
import { methodNoteKey } from './startingPoints';
import { trailMethods } from './trail';

/** The most steps a sequence diagram draws: past it the story is too long to follow. */
export const SEQUENCE_LIMIT = 60;

/** One step as the assistant names it: the method that runs, and the method that sends it, or
 *  none for a step that starts from outside the code (the user, a scheduler, a test). */
export interface NamedStep {
  caller?: string;
  callee: string;
  note?: string;
  /** What the story waits for before this step, such as "until the route is due". */
  waits?: string;
  /** The code in the method the note is about, copied from its source. */
  focus?: string;
  /** What the method answers, when that matters to the story: drawn as an arrow back. */
  answers?: string;
  /** Whether this step is where what the user asked about happens. */
  answersQuestion?: boolean;
}

/** A loop, a choice between branches (`alt`), steps that happen only sometimes (`opt`), or steps
 *  that end the story early (`break`). */
export type FrameKind = 'loop' | 'alt' | 'opt' | 'break';

/** A frame as the assistant names it: each section's steps by their numbers in its list, from
 *  1. Only `alt` has more than one section, one per branch. */
export interface NamedFrame {
  kind: FrameKind;
  sections: { condition: string; code?: string; firstStep: number; lastStep: number }[];
}

/** A frame around steps, by their places in the sequence. `holder` is the method that sends the
 *  section's first step, where the loop or choice has to be, by its place in `methods`; `code` is
 *  the condition as the assistant quoted it, and `codeFound` whether that code is in the holder;
 *  absent when not checked. */
export interface SequenceFrame {
  kind: FrameKind;
  sections: {
    condition: string;
    first: number;
    last: number;
    holder?: number;
    code?: string;
    codeFound?: boolean;
  }[];
}

/** A step between the sequence's methods, by their places in it. `from` is absent for a step
 *  from outside; `found` is whether the caller's compiled code sends the callee's selector. */
export interface SequenceStep {
  from?: number;
  to: number;
  note?: string;
  waits?: string;
  focus?: string;
  answers?: string;
  answersQuestion?: boolean;
  found: boolean;
}

export interface Sequence {
  methods: GraphMethod[];
  steps: SequenceStep[];
  /** Who or what starts the steps that come from outside the code, as the diagram names it. */
  startedBy?: string;
  frames?: SequenceFrame[];
  /** The classes in the story that are exceptions, which the diagram puts last in their
   *  dictionary, so the arrow that signals one runs to the right. */
  exceptions?: { className: string; dictName: string }[];
}

function methodKey(m: GraphMethod['method']): string {
  return `${m.dictName}\t${methodNoteKey(m.className, m.isMeta, m.selector)}\t${m.environmentId}`;
}

/**
 * The steps, in their order, between methods found on the stone (an inherited one where it is
 * defined), each with a caller checked against the caller's code. A step whose method is not
 * found is left out and named in `unknown`, as is a caller that is not found: that step is kept
 * as one from outside, so the story stays whole.
 */
export function sequenceFromSteps(
  execute: QueryExecutor,
  named: readonly NamedStep[],
  namedFrames: readonly NamedFrame[] = [],
): {
  sequence: Sequence;
  unknown: string[];
  overLimit: boolean;
  /** Frames left out, in words: no step of theirs was kept, or they cross another frame. */
  badFrames: string[];
} {
  const refs = new Map<string, MethodRef | undefined>();
  for (const s of named) {
    for (const text of s.caller ? [s.caller, s.callee] : [s.callee]) {
      if (!refs.has(text)) refs.set(text, parseMethodRef(text));
    }
  }
  const parsed = [...refs.entries()].filter((e): e is [string, MethodRef] => !!e[1]);
  const found = trailMethods(
    execute,
    parsed.map(([, r]) => ({ ...r, note: '' })),
  );
  const unknown: string[] = [...refs.entries()].filter(([, r]) => !r).map(([text]) => text);
  const methods: GraphMethod[] = [];
  const placeOf = new Map<string, number>();
  const placeByText = new Map<string, number>();
  parsed.forEach(([text], i) => {
    const m = found[i];
    if (!m) {
      unknown.push(text);
      return;
    }
    let at = placeOf.get(methodKey(m));
    if (at === undefined) {
      at = methods.length;
      placeOf.set(methodKey(m), at);
      methods.push({ method: m });
    }
    placeByText.set(text, at);
  });
  const steps: SequenceStep[] = [];
  // Each named step's place among the steps kept, for the frames, which number named steps.
  const keptAt: (number | undefined)[] = [];
  let overLimit = false;
  for (const s of named) {
    const to = placeByText.get(s.callee);
    keptAt.push(to === undefined || steps.length >= SEQUENCE_LIMIT ? undefined : steps.length);
    if (to === undefined) continue;
    if (steps.length >= SEQUENCE_LIMIT) {
      overLimit = true;
      break;
    }
    const from = s.caller === undefined ? undefined : placeByText.get(s.caller);
    steps.push({
      ...(from !== undefined ? { from } : {}),
      to,
      ...(s.note ? { note: s.note } : {}),
      ...(s.waits ? { waits: s.waits } : {}),
      ...(s.focus ? { focus: s.focus } : {}),
      ...(s.answers ? { answers: s.answers } : {}),
      ...(s.answersQuestion ? { answersQuestion: true } : {}),
      found: true,
    });
  }
  const sent = steps.filter((s) => s.from !== undefined);
  if (sent.length > 0) {
    const answer = execute(
      sendsCode(sent.map((s) => [methods[s.from!].method, methods[s.to].method.selector])),
    ).trim();
    sent.forEach((s, i) => (s.found = answer[i] === '1'));
  }
  const { frames, badFrames } = placeFrames(namedFrames, keptAt);
  checkConditions(execute, frames, namedFrames, steps, methods);
  const exceptions = exceptionClasses(execute, methods);
  return {
    sequence: {
      methods,
      steps,
      ...(frames.length ? { frames: frames.map((f) => f.frame) } : {}),
      ...(exceptions.length ? { exceptions } : {}),
    },
    unknown,
    overLimit,
    badFrames,
  };
}

/** The classes of `methods` that are exceptions, asked of the stone in one call. */
function exceptionClasses(
  execute: QueryExecutor,
  methods: readonly GraphMethod[],
): { className: string; dictName: string }[] {
  const classes: { className: string; dictName: string }[] = [];
  for (const { method: m } of methods) {
    if (!classes.some((c) => c.className === m.className && c.dictName === m.dictName)) {
      classes.push({ className: m.className, dictName: m.dictName });
    }
  }
  if (classes.length === 0) return [];
  const checks = classes.map(
    (c) =>
      `((${classLookupExpr(c.className, c.dictName)}) ifNil: [false] ifNotNil: [:c | ` +
      `c == AbstractException or: [c inheritsFrom: AbstractException]])`,
  );
  // Only the order of the columns hangs on this, so a stone that cannot answer leaves it as met.
  let answer = '';
  try {
    answer = execute(`| out | out := WriteStream on: String new.
{ ${checks.join('. ')} } do: [:b | out nextPut: (b == true ifTrue: [$1] ifFalse: [$0])].
out contents`).trim();
  } catch {
    return [];
  }
  return classes.filter((_, i) => answer[i] === '1');
}

function frameName(f: NamedFrame): string {
  const first = f.sections[0];
  return `${f.kind} [${first?.condition ?? ''}]`;
}

/** The frames whose sections still hold a kept step, each section narrowed to the kept steps in
 *  it. A frame that only partly overlaps one kept before it, or a branch of one, is left out:
 *  frames nest or keep apart, as their boxes must. Sections of an `alt` must follow each other in order. */
function placeFrames(
  named: readonly NamedFrame[],
  keptAt: readonly (number | undefined)[],
): { frames: { frame: SequenceFrame; from: number }[]; badFrames: string[] } {
  const frames: { frame: SequenceFrame; from: number }[] = [];
  const badFrames: string[] = [];
  const spans: [number, number][] = [];
  named.forEach((f, from) => {
    const wanted = f.kind === 'alt' ? f.sections : f.sections.slice(0, 1);
    const sections: SequenceFrame['sections'] = [];
    for (const sec of wanted) {
      const kept = keptAt
        .slice(Math.max(0, sec.firstStep - 1), Math.max(0, sec.lastStep))
        .filter((k): k is number => k !== undefined);
      if (kept.length === 0) continue;
      sections.push({ condition: sec.condition, first: kept[0], last: kept[kept.length - 1] });
    }
    const inOrder = sections.every((sec, i) => i === 0 || sec.first > sections[i - 1].last);
    if (sections.length === 0 || !inOrder) {
      badFrames.push(frameName(f));
      return;
    }
    // An alt's branches count as well as its whole box: a frame inside the box can still cross
    // the dashed line between two branches.
    const own: [number, number][] = [
      [sections[0].first, sections[sections.length - 1].last],
      ...(sections.length > 1
        ? sections.map((sec): [number, number] => [sec.first, sec.last])
        : []),
    ];
    const crosses = own.some(([lo, hi]) =>
      spans.some(([a, b]) => (lo < a && hi >= a && hi < b) || (lo > a && lo <= b && hi > b)),
    );
    if (crosses) {
      badFrames.push(frameName(f));
      return;
    }
    spans.push(...own);
    frames.push({ frame: { kind: f.kind, sections }, from });
  });
  return { frames, badFrames };
}

const squeeze = (code: string) => code.replace(/\s+/g, ' ').trim();

/** Name the method that sends each section's first step, where the choice or the loop has to be,
 *  and mark a section whose condition is given as code with whether that code is in it. */
function checkConditions(
  execute: QueryExecutor,
  frames: readonly { frame: SequenceFrame; from: number }[],
  named: readonly NamedFrame[],
  steps: readonly SequenceStep[],
  methods: readonly GraphMethod[],
): void {
  const sources = new Map<number, string>();
  for (const { frame, from } of frames) {
    for (const sec of frame.sections) {
      const code = named[from].sections.find((n) => n.condition === sec.condition)?.code;
      const sender = steps[sec.first].from;
      if (sender === undefined) continue;
      sec.holder = sender;
      if (!code?.trim()) continue;
      sec.code = code;
      if (!sources.has(sender)) {
        const m = methods[sender].method;
        sources.set(
          sender,
          getMethodSource(execute, m.className, m.isMeta, m.selector, m.environmentId, m.dictName),
        );
      }
      sec.codeFound = squeeze(sources.get(sender)!).includes(squeeze(code));
    }
  }
}
