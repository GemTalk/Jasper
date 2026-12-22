import { QueryExecutor } from '../../queries/types';
import type { MethodSearchResult } from '../../queries/methodSearch';

/** How often the profiler samples, in nanoseconds: 5,000 samples a second keeps a long run's tree
 *  quick to gather, and is still plenty to see where the time goes. */
export const PROFILE_INTERVAL_NS = 200000;

/** The most nodes of a profile's call tree sent back; the smallest are left out first. */
export const PROFILE_NODE_LIMIT = 3000;

/** The most characters of the profiler's printed report sent back. */
export const PROFILE_REPORT_LIMIT = 500000;

/** A call path's share of the samples below which it is left out: too thin to see or click. */
export const PROFILE_MIN_SHARE = 0.002;

/** One method on one call path of a profile, in the order of a depth-first walk. */
export interface ProfileNode {
  /** 0 for the profiled code itself, 1 for what it called, and so on. */
  depth: number;
  /** Samples taken in this method or anything it called, on this path. */
  total: number;
  /** Samples taken in this method itself. */
  self: number;
  className: string;
  isMeta: boolean;
  /** The method's selector; for a block, its home method's. Empty for the profiled code. */
  selector: string;
  block: boolean;
  /** The class of the receiver, when it differs from the class the method is in. */
  receiver: string;
  /** The method to open, when a dictionary holds its class. */
  method?: MethodSearchResult;
}

export interface Profile {
  samples: number;
  /** How long the code ran, in milliseconds, profiler included. */
  ms: number;
  nodes: ProfileNode[];
  /** What the code signalled, when it failed part way: the profile is of the run up to there. */
  error?: string;
  /** The profiler's own printed report, as `ProfMonitorTree monitorBlock:` answers it. */
  report?: string;
}

/**
 * Run Smalltalk under GemStone's sampling profiler (ProfMonitorTree) and answer its call tree,
 * starting at the code itself: the profiler's own frames above it are left out.
 *
 * `code` runs as the body of a block, as in methodsFromCode. An error it signals ends the run and
 * is reported with what was sampled until then. The profiler's sample file is always removed.
 */
export function profileFromCode(execute: QueryExecutor, code: string): Profile {
  // ProfMonitorTree has no accessor for its tree: its root is read as an instance variable.
  const raw =
    execute(`| code prof start ms failure classDict root top busiest ws count minTally walk report |
classDict := IdentityDictionary new.
System myUserProfile symbolList do: [:dict | | dictName |
  dictName := dict name.
  dict keysAndValuesDo: [:k :v |
    (v isBehavior and: [(classDict includesKey: v) not and: [k = v name asSymbol]])
      ifTrue: [classDict at: v put: dictName]]].
code := [
${code}
].
busiest := [:pme | (pme children asSortedCollection: [:a :b | a tally >= b tally]) first].
start := Time millisecondClockValue.
prof := ProfMonitorTree
  runBlock: [code on: Error do: [:e | failure := e messageText ifNil: [e class name]]]
  intervalNs: ${PROFILE_INTERVAL_NS}.
ms := Time millisecondClockValue - start.
ws := WriteStream on: Unicode7 new.
[prof gatherResults.
 root := prof instVarAt: (ProfMonitorTree allInstVarNames indexOf: #rootPME).
 "Down the busiest path to the profiler's block in runBlock:. Below it come the block passed to
  runBlock:, then on:do:, then the code."
 top := root.
 [top notNil and: [(top cmethod notNil and: [top cmethod selector isNil
     and: [top cmethod inClass == ProfMonitor]]) not]]
   whileTrue: [top := top children isEmpty ifTrue: [nil] ifFalse: [busiest value: top]].
 3 timesRepeat: [(top notNil and: [top children notEmpty]) ifTrue: [top := busiest value: top]].
 top isNil ifTrue: [top := root].
 ws nextPutAll: 'PROFILE'; tab; nextPutAll: prof numberOfSamples printString; tab;
   nextPutAll: ms printString; tab;
   nextPutAll: ((failure ifNil: ['']) asString collect: [:ch |
     (ch == Character tab or: [ch == Character lf or: [ch == Character cr]])
       ifTrue: [$ ] ifFalse: [ch]]); lf.
 count := 0.
 minTally := (top tally * ${PROFILE_MIN_SHARE}) ceiling max: 1.
 walk := nil.
 walk := [:pme :depth | | m sel home cls methodSel kidSum |
   count := count + 1.
   m := pme cmethod.
   sel := m isNil ifTrue: [nil] ifFalse: [m selector].
   home := m isNil ifTrue: [nil] ifFalse: [m homeMethod].
   cls := sel notNil ifTrue: [m inClass] ifFalse: [home isNil ifTrue: [nil] ifFalse: [home inClass]].
   methodSel := sel ifNil: [home isNil ifTrue: [''] ifFalse: [home selector ifNil: ['']]].
   kidSum := pme children inject: 0 into: [:a :k | a + k tally].
   ws nextPutAll: depth printString; tab;
     nextPutAll: pme tally printString; tab;
     nextPutAll: (pme tally - kidSum max: 0) printString; tab;
     nextPutAll: (cls isNil ifTrue: [''] ifFalse: [classDict at: cls theNonMetaClass ifAbsent: ['']]); tab;
     nextPutAll: (cls isNil ifTrue: [''] ifFalse: [cls theNonMetaClass name]); tab;
     nextPutAll: ((cls notNil and: [cls isMeta]) ifTrue: ['1'] ifFalse: ['0']); tab;
     nextPutAll: methodSel; tab;
     nextPutAll: (sel isNil ifTrue: ['1'] ifFalse: ['0']); tab;
     nextPutAll: (pme rcvrClass isNil ifTrue: [''] ifFalse: [pme rcvrClass name]); tab;
     nextPutAll: ((cls isNil or: [methodSel isEmpty]) ifTrue: [''] ifFalse: [
       ((cls categoryOfSelector: methodSel asSymbol) ifNil: ['']) asString]); lf.
   ((pme children select: [:k | k tally >= minTally])
       asSortedCollection: [:a :b | a tally >= b tally]) do: [:k |
     (count < ${PROFILE_NODE_LIMIT} and: [depth < 200]) ifTrue: [walk value: k value: depth + 1]]].
 walk value: top value: 0.
 "The report follows the tree, after a line no tree line can be: tree lines start with a digit."
 report := prof report.
 ws nextPutAll: 'REPORT'; lf;
   nextPutAll: (report copyFrom: 1 to: (report size min: ${PROFILE_REPORT_LIMIT}))]
  ensure: [prof removeFile].
ws contents`);
  return parseProfile(raw);
}

export function parseProfile(raw: string): Profile {
  const all = raw.split('\n');
  const reportAt = all.indexOf('REPORT');
  const lines = (reportAt < 0 ? all : all.slice(0, reportAt)).filter((l) => l.length > 0);
  const report = reportAt < 0 ? undefined : all.slice(reportAt + 1).join('\n');
  const head = (lines[0] ?? '').split('\t');
  const nodes = lines.slice(1).map((line): ProfileNode => {
    const [depth, total, self, dictName, className, isMeta, selector, block, receiver, category] =
      line.split('\t');
    const meta = isMeta === '1';
    return {
      depth: parseInt(depth, 10),
      total: parseInt(total, 10),
      self: parseInt(self, 10),
      className,
      isMeta: meta,
      selector,
      block: block === '1',
      receiver: receiver === className ? '' : receiver,
      ...(dictName && className && selector
        ? {
            method: {
              dictName,
              className,
              isMeta: meta,
              selector,
              category: category ?? '',
              environmentId: 0,
            },
          }
        : {}),
    };
  });
  return {
    samples: head[0] === 'PROFILE' ? parseInt(head[1], 10) : 0,
    ms: head[0] === 'PROFILE' ? parseInt(head[2], 10) : 0,
    nodes,
    ...(head[3] ? { error: head[3] } : {}),
    ...(report ? { report } : {}),
  };
}

/** How a node is named: `Class>>selector`, a block as `[] in Class>>selector`. */
export function profileNodeName(n: ProfileNode): string {
  if (!n.className && !n.selector)
    return n.depth === 0 ? 'the profiled code' : '[] in the profiled code';
  const method = `${n.className}${n.isMeta ? ' class' : ''}>>${n.selector}`;
  return n.block ? `[] in ${method}` : method;
}
