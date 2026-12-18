/**
 * The frames of a stopped stack the Jasper Assistant points out, and what it reads to choose them.
 *
 * A mark belongs to one stop: frame 4 is another frame after a step. So each stop has an id
 * (`stopId`), which the Assistant reads with the stack and gives back with its marks, and marks for
 * a stop the Debugger has left are refused rather than drawn on the wrong frames.
 */
import type { FrameVarRow, StackDumpRow } from './debugQueries';

export interface FrameMark {
  /** The frame's number in the Debugger's Call Stack, 1 at the top. */
  frame: number;
  note: string;
}

/** A mark with what the Call Stack says of its frame, for showing it outside the Debugger. */
export interface MarkedFrame extends FrameMark {
  label: string;
  position: string;
}

export interface FrameMarks {
  title: string;
  marks: readonly FrameMark[];
}

/** The most frames listed for the Assistant, so endless recursion cannot fill its context. */
export const FRAMES_LISTED = 100;
/** The frames nearest the top, whose receiver, arguments and temporaries are listed too. */
export const FRAMES_WITH_VARIABLES = 30;
/** How much of each value is listed; one frame read by itself shows more. */
export const LISTED_VALUE_CHARS = 100;

/** A frame's `position` is left out of both readings: its line comes from the instruction pointer
 *  and can be the line before the one it stopped on. The step point's place in the source is exact. */
interface ListedFrame {
  level: number;
  label: string;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The marks whose frames are in `frames`, in stack order, several on one frame as one; and the
 *  frame numbers that are not. */
export function resolveMarks(
  frames: readonly { level: number; label: string; position: string }[],
  marks: readonly FrameMark[],
): { found: MarkedFrame[]; missing: number[] } {
  const notes = new Map<number, string[]>();
  for (const m of marks) notes.set(m.frame, [...(notes.get(m.frame) ?? []), m.note]);
  const found = frames.flatMap((f) => {
    const noted = notes.get(f.level);
    if (!noted) return [];
    notes.delete(f.level);
    return [{ frame: f.level, note: noted.join('; '), label: f.label, position: f.position }];
  });
  return { found, missing: [...notes.keys()] };
}

/** The `rows` whose names `inner`, the variables of the blocks inside them, does not have. */
export function innermost<T extends { name: string }>(
  rows: readonly T[],
  inner: readonly { name: string }[],
): T[] {
  return rows.filter((v) => !inner.some((i) => i.name === v.name));
}

/** The whole stack as the Assistant reads it. */
export function stackListing(
  stop: {
    stopId: string;
    stopError: string;
    /** With the server levels each stands for, the innermost first. */
    frames: readonly (ListedFrame & { serverLevels: readonly number[] })[];
    others: string[];
  },
  variables: readonly StackDumpRow[],
): string {
  const lines = [
    `stack: ${stop.stopId}`,
    `Stopped with: ${stop.stopError || '(no error: stopped after a step or restart)'}`,
    '',
  ];
  for (const f of stop.frames.slice(0, FRAMES_LISTED)) {
    lines.push(`${f.level}. ${f.label}`);
    const listed: StackDumpRow[] = [];
    for (const serverLevel of f.serverLevels) {
      const rows = variables.filter(
        (v) => v.serverLevel === serverLevel && (v.group === 'receiver' || v.group === 'argtemps'),
      );
      listed.push(...innermost(rows, listed));
    }
    lines.push(...listed.map((v) => `     ${v.name} = ${oneLine(v.value)}`));
  }
  if (stop.frames.length > FRAMES_LISTED) {
    lines.push(`...and ${stop.frames.length - FRAMES_LISTED} more frames below these.`);
  }
  if (stop.others.length > 0) {
    lines.push('', 'Other Debuggers open on this session, read with their stack id:');
    lines.push(...stop.others);
  }
  return lines.join('\n');
}

const GROUP_NAMES: Partial<Record<FrameVarRow['group'], string>> = {
  receiver: 'Receiver',
  instvars: 'Instance variables',
  argtemps: 'Arguments and temporaries',
  homeargtemps: "The enclosing method's arguments and temporaries",
};

/** A method's source, led by a line with the 1-based offset of `stepPoint` in it, or 0 when it has
 *  none; read by {@link parseStoppedSource}. */
export function stoppedSourceCode(methodOop: bigint, stepPoint: number | undefined): string {
  return `| meth offsets at |
meth := Object _objectForOop: ${methodOop}.
offsets := meth _sourceOffsets.
at := ${stepPoint ?? 0}.
((at > 0 and: [offsets notNil and: [at <= offsets size]])
  ifTrue: [(offsets at: at) printString] ifFalse: ['0'])
  , (String with: Character lf) , meth sourceString`;
}

export interface StoppedSource {
  source: string;
  /** 0-based place in `source` it is stopped at, when known. */
  stoppedAt?: number;
}

export function parseStoppedSource(answer: string): StoppedSource {
  const end = answer.indexOf('\n');
  const offset = parseInt(answer.slice(0, end), 10);
  return { source: answer.slice(end + 1), ...(offset > 0 ? { stoppedAt: offset - 1 } : {}) };
}

/** One frame as the Assistant reads it: its variables, and its source with the line it is
 *  stopped on marked. */
export function frameDetail(
  stopId: string,
  frame: ListedFrame,
  variables: readonly FrameVarRow[],
  { source, stoppedAt }: StoppedSource,
): string {
  const lines = [`stack: ${stopId}`, `Frame ${frame.level}: ${frame.label}`];
  for (const [group, name] of Object.entries(GROUP_NAMES)) {
    const rows = variables.filter((v) => v.group === group);
    if (rows.length === 0) continue;
    lines.push('', `${name}:`, ...rows.map((v) => `  ${v.name} = ${oneLine(v.value)}`));
  }
  const split = (text: string) => text.split(/\r\n|\r|\n/);
  const stoppedLine = stoppedAt === undefined ? -1 : split(source.slice(0, stoppedAt)).length - 1;
  if (stoppedAt !== undefined) {
    lines.push('', `Stopped at the send that begins: ${split(source.slice(stoppedAt))[0]}`);
  }
  lines.push('', 'Source, with > at the line it is stopped on:');
  split(source).forEach((text, i) => lines.push(`${i === stoppedLine ? '>' : ' '} ${text}`));
  return lines.join('\n');
}
