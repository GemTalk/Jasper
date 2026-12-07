import {
  methodSerialization,
  parseMethodSearchResults,
  type MethodSearchResult,
} from '../../queries/methodSearch';
import type { QueryExecutor } from '../../queries/types';
import { classLookupExpr, escapeString, isValidSelector } from '../../queries/util';

export interface TrailStep {
  className: string;
  dictionary?: string;
  classSide?: boolean;
  selector: string;
  note: string;
  /** 0 for a main step; one more than the step above for a method that step sends. */
  depth?: number;
  /** The code in the method the note is about, copied from its source. */
  focus?: string;
}

export interface FoundStep {
  method: MethodSearchResult;
  note: string;
  depth?: number;
  focus?: string;
}

/** Smalltalk answering an Array of each step's method, in step order: nil for a step whose class
 *  or method is not there, or whose selector is not one; for an inherited method, the method
 *  where it is defined. */
export function trailCode(steps: readonly TrailStep[]): string {
  const lookups = steps.map((s) => {
    if (!isValidSelector(s.selector)) return 'nil';
    const cls = `(${classLookupExpr(s.className, s.dictionary)})`;
    const beh = s.classSide ? `${cls} ifNotNil: [:c | c class]` : cls;
    const sel = `#'${escapeString(s.selector)}'`;
    return `(((${beh}) ifNotNil: [:b | b whichClassIncludesSelector: ${sel}]) ifNotNil: [:w | w compiledMethodAt: ${sel}])`;
  });
  return `{ ${lookups.join('. ')} }`;
}

/** Each step's method, in step order, undefined where the step names none (or one no dictionary's
 *  class holds). Each row the stone writes carries its step's number, so a missing step can never
 *  take the method of a later step with the same selector. */
export function trailMethods(
  execute: QueryExecutor,
  steps: readonly TrailStep[],
): (MethodSearchResult | undefined)[] {
  const raw = execute(`| found methods steps sl classDict stream limit |
found := ${trailCode(steps)}.
methods := OrderedCollection new.
steps := OrderedCollection new.
found doWithIndex: [:m :i | m isNil ifFalse: [methods add: m. steps add: i]].
methods := methods asArray.
${methodSerialization(0, steps.length, 'stream tab; nextPutAll: (steps at: i) printString.')}`);
  const perStep: (MethodSearchResult | undefined)[] = steps.map(() => undefined);
  for (const line of raw.split('\n')) {
    const [method] = parseMethodSearchResults(line);
    const at = Number(line.split('\t')[6]) - 1;
    if (method && method.dictName !== '' && at >= 0 && at < steps.length) perStep[at] = method;
  }
  return perStep;
}

/** Where `focus` (code copied from `source`) is in it, as UTF-16 offsets, or undefined when it is
 *  not there. Spaces and line breaks may differ, since a copy rarely keeps the indentation. */
export function findFocus(
  source: string,
  focus: string,
): { start: number; end: number } | undefined {
  const exact = source.indexOf(focus);
  if (exact >= 0) return { start: exact, end: exact + focus.length };
  const words = focus.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return undefined;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const found = new RegExp(escaped.join('\\s+')).exec(source);
  return found ? { start: found.index, end: found.index + found[0].length } : undefined;
}

/** Pair each step with its method (trailMethods' answer, one per step), and name the steps that
 *  found none. A class-side step may find an inherited instance method (`new` in Class). */
export function matchTrail(
  steps: readonly TrailStep[],
  methods: readonly (MethodSearchResult | undefined)[],
): { found: FoundStep[]; missing: TrailStep[] } {
  const found: FoundStep[] = [];
  const missing: TrailStep[] = [];
  steps.forEach((step, i) => {
    const m = methods[i];
    if (m) found.push({ method: m, note: step.note, depth: step.depth, focus: step.focus });
    else missing.push(step);
  });
  return { found, missing };
}
