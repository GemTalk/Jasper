import type { MethodSearchResult } from '../../queries/methodSearch';
import type { QueryExecutor } from '../../queries/types';
import { classLookupExpr, escapeString } from '../../queries/util';
import { methodNoteKey } from './startingPoints';
import { trailMethods } from './trail';

/** The most methods a call graph places: past it the boxes are too small to read. */
export const CALL_GRAPH_LIMIT = 60;

/** One call as the assistant names it: `Class>>selector` or `Class class>>selector` each end. */
export interface NamedCall {
  caller: string;
  callee: string;
  note?: string;
}

export interface MethodRef {
  className: string;
  classSide: boolean;
  selector: string;
}

export interface GraphMethod {
  method: MethodSearchResult;
  note?: string;
}

/** A call between two of the graph's methods, by their places in it. `found` is whether the
 *  caller's compiled code sends the callee's selector, inside its blocks too. */
export interface GraphCall {
  from: number;
  to: number;
  note?: string;
  found: boolean;
}

export interface CallGraph {
  methods: GraphMethod[];
  calls: GraphCall[];
}

/** `Class>>selector` or `Class class>>selector`, as the assistant writes a method (backticks,
 *  spaces around `>>` and Pharo's `>>#selector` allowed); undefined for anything else. */
export function parseMethodRef(text: string): MethodRef | undefined {
  const m = /^`?\s*([A-Za-z_][A-Za-z0-9_]*)(\s+class)?\s*>>\s*#?(\S+?)\s*`?$/.exec(text.trim());
  return m ? { className: m[1], classSide: !!m[2], selector: m[3] } : undefined;
}

function refName(r: MethodRef): string {
  return methodNoteKey(r.className, r.classSide, r.selector);
}

function methodKey(m: MethodSearchResult): string {
  return `${m.dictName}\t${methodNoteKey(m.className, m.isMeta, m.selector)}\t${m.environmentId}`;
}

/** Smalltalk answering a String of one digit per pair: 1 where the first method sends the second
 *  one's selector. A send the compiler inlines (`==`, `yourself`) or a `perform:` of a literal
 *  Symbol is only in the method's literals, so those are looked at as well. */
export function sendsCode(pairs: readonly [MethodSearchResult, string][]): string {
  const checks = pairs.map(([m, selector]) => {
    const beh = m.isMeta ? 'c class' : 'c';
    const sel = `#'${escapeString(selector)}'`;
    return (
      `((${classLookupExpr(m.className, m.dictName)}) ifNil: [false] ifNotNil: [:c | ` +
      `(${beh} compiledMethodAt: #'${escapeString(m.selector)}' otherwise: nil) ifNil: [false] ` +
      `ifNotNil: [:m | (m _selectorPool includes: ${sel}) or: [m _literalsIncludesValue: ${sel}]]])`
    );
  });
  return `| out | out := WriteStream on: String new.
{ ${checks.join('. ')} } do: [:b | out nextPut: (b == true ifTrue: [$1] ifFalse: [$0])].
out contents`;
}

/**
 * The graph the calls name: each method found on the stone once (an inherited one where it is
 * defined), each call between two found methods, checked against the caller's code. `unknown`
 * names what is not a method; `overLimit` says methods past CALL_GRAPH_LIMIT were left out.
 */
export function callGraphFromCalls(
  execute: QueryExecutor,
  calls: readonly NamedCall[],
  notes: ReadonlyMap<string, string> = new Map(),
): { graph: CallGraph; unknown: string[]; overLimit: boolean } {
  const refs = new Map<string, MethodRef | undefined>();
  for (const c of calls) {
    for (const text of [c.caller, c.callee]) {
      if (!refs.has(text)) refs.set(text, parseMethodRef(text));
    }
  }
  const parsed = [...refs.entries()].filter((e): e is [string, MethodRef] => !!e[1]);
  const found = trailMethods(
    execute,
    parsed.map(([, r]) => ({ ...r, note: '' })),
  );
  const methods: GraphMethod[] = [];
  const placeOf = new Map<string, number>();
  const placeByText = new Map<string, number>();
  const unknown: string[] = [...refs.entries()].filter(([, r]) => !r).map(([text]) => text);
  let overLimit = false;
  parsed.forEach(([text, ref], i) => {
    const m = found[i];
    if (!m) {
      unknown.push(text);
      return;
    }
    let at = placeOf.get(methodKey(m));
    if (at === undefined) {
      if (methods.length >= CALL_GRAPH_LIMIT) {
        overLimit = true;
        return;
      }
      at = methods.length;
      placeOf.set(methodKey(m), at);
      methods.push({ method: m });
    }
    placeByText.set(text, at);
    const note = notes.get(refName(ref)) ?? notes.get(text);
    if (note && !methods[at].note) methods[at].note = note;
  });
  const kept: GraphCall[] = [];
  const seen = new Set<string>();
  for (const c of calls) {
    const from = placeByText.get(c.caller);
    const to = placeByText.get(c.callee);
    if (from === undefined || to === undefined || seen.has(`${from}>${to}`)) continue;
    seen.add(`${from}>${to}`);
    kept.push({ from, to, ...(c.note ? { note: c.note } : {}), found: false });
  }
  if (kept.length > 0) {
    const answer = execute(
      sendsCode(kept.map((c) => [methods[c.from].method, methods[c.to].method.selector])),
    ).trim();
    kept.forEach((c, i) => (c.found = answer[i] === '1'));
  }
  return { graph: { methods, calls: kept }, unknown, overLimit };
}

/** The methods no call in the graph reaches, in graph order: where its chains start. When every
 *  method is called (a cycle), the first. */
export function graphRoots(graph: CallGraph): number[] {
  const called = new Set(graph.calls.filter((c) => c.from !== c.to).map((c) => c.to));
  const roots = graph.methods.map((_, i) => i).filter((i) => !called.has(i));
  return roots.length > 0 || graph.methods.length === 0 ? roots : [0];
}

/** The graph as a tree read from its roots, each method once at its first place, its callees
 *  after it one deeper, `call` the call that led there: `again` marks a method met before,
 *  listed but not followed again. */
export function callTree(
  graph: CallGraph,
): { at: number; depth: number; again: boolean; call?: GraphCall }[] {
  const out: { at: number; depth: number; again: boolean; call?: GraphCall }[] = [];
  const done = new Set<number>();
  const walk = (at: number, depth: number, call?: GraphCall) => {
    const again = done.has(at);
    out.push({ at, depth, again, ...(call ? { call } : {}) });
    if (again) return;
    done.add(at);
    for (const c of graph.calls) if (c.from === at && c.to !== at) walk(c.to, depth + 1, c);
  };
  for (const r of graphRoots(graph)) walk(r, 0);
  // A cycle no root reaches (A calls B calls A, while C calls neither).
  graph.methods.forEach((_, i) => {
    if (!done.has(i)) walk(i, 0);
  });
  return out;
}
