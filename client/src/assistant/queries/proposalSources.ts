import type { NbQueryExecutor, QueryExecutor } from '../../queries/types';
import { classLookupExpr, escapeString } from '../../queries/util';
import {
  classNameFromDefinition,
  dictNameFromDefinition,
  splitOutCategory,
  withCategoryLine,
} from '../../classDefinitionText';
import {
  HeldClass,
  Proposal,
  ProposedChange,
  isClassChange,
  selectorOfSource,
} from '../proposedChanges';

/** What the stone holds for one change: the class's dictionary, the method's category, and the
 *  source the change would replace. `found` is false when the class is not there, or, for a
 *  method, when the class does not implement it. */
export interface CurrentSource {
  classFound: boolean;
  found: boolean;
  dictName: string;
  category: string;
  source: string;
}

/** A change to look up: a method by its class, side and selector, or a class's definition. */
export type SourceRef =
  | { kind: 'method'; className: string; isMeta: boolean; selector: string; dict?: string }
  | { kind: 'classDefinition'; className: string; dict?: string }
  | { kind: 'classComment'; className: string; dict?: string };

/** The most refs one piece of Smalltalk reads, to keep a big proposal's from growing with it. */
const REFS_AT_ONCE = 40;

// Fields and records are split by control characters no source holds.
const FIELD = '\u0001';
const RECORD = '\u0002';

/** Smalltalk answering, for each ref in order, its class's dictionary, whether the method is
 *  there, its category, and its source; for a definition, the class's category and definition. */
export function currentSourcesCode(refs: readonly SourceRef[]): string {
  const lookups = refs.map((r) => {
    const cls = `(${classLookupExpr(r.className, r.dict)})`;
    if (r.kind === 'classComment') {
      // The comment the class stores, never GemStone's placeholder for a class with none.
      return `[:out | | c t | c := ${cls}.
  c isNil ifTrue: [out nextPutAll: '0'; nextPut: f; nextPut: f; nextPut: f]
   ifFalse: [t := [c _extraDictAt: #comment] on: Error do: [:e | nil].
     out nextPutAll: '1'; nextPut: f; nextPutAll: (dictName value: c); nextPut: f; nextPut: f;
       nextPutAll: (t ifNil: [''])]]`;
    }
    if (r.kind === 'classDefinition') {
      return `[:out | | c | c := ${cls}.
  c isNil ifTrue: [out nextPutAll: '0'; nextPut: f; nextPut: f; nextPut: f]
   ifFalse: [out nextPutAll: '1'; nextPut: f; nextPutAll: (dictName value: c); nextPut: f;
     nextPutAll: (c category ifNil: ['']); nextPut: f; nextPutAll: c definition]]`;
    }
    const sel = `#'${escapeString(r.selector)}'`;
    return `[:out | | c b m | c := ${cls}.
  c isNil ifTrue: [out nextPutAll: '0'; nextPut: f; nextPut: f; nextPut: f]
   ifFalse: [b := ${r.isMeta ? 'c class' : 'c'}.
     m := b compiledMethodAt: ${sel} otherwise: nil.
     out nextPutAll: (m isNil ifTrue: ['1'] ifFalse: ['2']); nextPut: f;
       nextPutAll: (dictName value: c); nextPut: f;
       nextPutAll: (m isNil ifTrue: [''] ifFalse: [(b categoryOfSelector: ${sel}) ifNil: ['']]);
       nextPut: f; nextPutAll: (m isNil ifTrue: [''] ifFalse: [m sourceString])]]`;
  });
  return `| f r out dictName |
f := Character withValue: 1. r := Character withValue: 2.
out := WriteStream on: String new.
dictName := [:c | ((System myUserProfile symbolList dictionaryAndSymbolOf: c)
  ifNil: [''] ifNotNil: [:pair | (pair at: 1) name asString])].
{ ${lookups.join('.\n')} } do: [:each | each value: out] separatedBy: [out nextPut: r].
out contents`;
}

/** `refs` split into the batches one query each reads. */
function batches<T>(refs: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < refs.length; i += REFS_AT_ONCE) out.push(refs.slice(i, i + REFS_AT_ONCE));
  return out;
}

/** What `raw`, the answer to {@link currentSourcesCode}, says of each of `refs`. */
function parseCurrentSources(refs: readonly SourceRef[], raw: string): CurrentSource[] {
  const records = raw.split(RECORD);
  return refs.map((ref, i) => {
    const [state = '0', dictName = '', category = '', ...rest] = (records[i] ?? '').split(FIELD);
    const source = rest.join(FIELD);
    const isDefinition = ref.kind === 'classDefinition';
    return {
      classFound: state !== '0',
      found: isDefinition || ref.kind === 'classComment' ? state === '1' : state === '2',
      dictName,
      category: isDefinition ? '' : category,
      // The definition as Jasper's definition editor shows it, so the diff compares like with
      // like: GemStone's definition leaves the category out.
      source: isDefinition && state === '1' ? withCategoryLine(source, category) : source,
    };
  });
}

/** What the stone holds now for each ref, in order. */
export function currentSources(
  execute: QueryExecutor,
  refs: readonly SourceRef[],
): CurrentSource[] {
  return batches(refs).flatMap((batch) =>
    parseCurrentSources(batch, execute(currentSourcesCode(batch))),
  );
}

/** {@link currentSources}, read without blocking. */
export async function currentSourcesNb(
  execute: NbQueryExecutor,
  refs: readonly SourceRef[],
): Promise<CurrentSource[]> {
  const read: CurrentSource[] = [];
  for (const batch of batches(refs)) {
    read.push(...parseCurrentSources(batch, await execute(currentSourcesCode(batch))));
  }
  return read;
}

/** The identity of the class `className` names now, to tell afterwards whether a definition
 *  made a new version of it; '' when there is none. */
export function classOop(execute: QueryExecutor, className: string, dict?: string): string {
  return execute(
    `(${classLookupExpr(className, dict)}) ifNil: [''] ifNotNil: [:c | c asOop printString]`,
  );
}

/**
 * After a definition made a new version of a class, what stayed with the version it replaced
 * (`oldOop`): its methods, by name in order, on both sides, that the new version lacks -- the save copies every
 * method that still compiles, so these are the ones that do not -- and its subclasses still
 * bound under their own names, which the save could not give a new version.
 */
export function leftOnEarlierVersion(
  execute: QueryExecutor,
  className: string,
  dict: string | undefined,
  oldOop: string,
): { methods: string[]; subclasses: string[] } {
  if (!/^\d+$/.test(oldOop)) return { methods: [], subclasses: [] };
  const raw = execute(`| old new methods subs |
new := ${classLookupExpr(className, dict)}.
old := Object _objectForOop: ${oldOop}.
methods := WriteStream on: String new. subs := WriteStream on: String new.
(new isNil or: [old isNil or: [old == new]]) ifFalse: [
  { old -> new. old class -> new class } do: [:sides |
    sides key selectors do: [:sel |
      (sides value includesSelector: sel) ifFalse: [
        methods nextPutAll: sides value name; nextPutAll: '>>'; nextPutAll: sel;
          nextPut: (Character withValue: 1)]]].
  old subclasses do: [:each | each classHistory last == each ifTrue: [
    subs nextPutAll: each name; nextPut: (Character withValue: 1)]]].
methods contents, (String with: (Character withValue: 2)), subs contents`);
  const [names = '', subclasses = ''] = raw.split(RECORD);
  return {
    methods: names.split(FIELD).filter(Boolean).sort(),
    subclasses: subclasses.split(FIELD).filter(Boolean),
  };
}

/** A change as the assistant writes it, before Jasper reads what it would replace. */
export type ChangeSpec =
  | {
      kind: 'method';
      className: string;
      classSide?: boolean;
      dictionary?: string;
      category?: string;
      source: string;
      why?: string;
    }
  | {
      kind: 'deleteMethod';
      className: string;
      classSide?: boolean;
      dictionary?: string;
      selector: string;
      why?: string;
    }
  | { kind: 'classDefinition'; definition: string; why?: string; holds?: readonly HeldClass[] }
  | { kind: 'deleteClass'; className: string; dictionary?: string; why?: string }
  | {
      kind: 'classComment';
      className: string;
      dictionary?: string;
      comment: string;
      why?: string;
    };

/** Smalltalk answering the names of every class below `className`, one per line. */
function subclassNamesCode(className: string, dict?: string): string {
  return `| c out | c := ${classLookupExpr(className, dict)}. out := WriteStream on: String new.
c isNil ifFalse: [c allSubclasses do: [:each | out nextPutAll: each name; lf]].
out contents`;
}

/** The stone's side of a change: what reading it again compares against. */
export function sourceRef(c: ProposedChange): SourceRef {
  if (c.kind === 'classComment') {
    return { kind: 'classComment', className: c.className, dict: c.dictName || undefined };
  }
  return isClassChange(c)
    ? { kind: 'classDefinition', className: c.className, dict: c.dictName || undefined }
    : {
        kind: 'method',
        className: c.className,
        isMeta: c.isMeta,
        selector: c.selector,
        dict: c.dictName || undefined,
      };
}

/**
 * The proposal `specs` make, each change paired with the source it would replace as the stone
 * has it now. `problems` names the specs left out: a method whose class is not there (and no
 * definition in the proposal makes it), a deletion of a method that is not there, and source
 * that does not start with a method's selector or a class definition. `earlier` holds the changes
 * of the parts already sent: a class one of them defines, or deletes, counts as if it were here.
 */
export function readProposal(
  execute: QueryExecutor,
  title: string,
  reason: string | undefined,
  specs: readonly ChangeSpec[],
  earlier: readonly ProposedChange[] = [],
): { proposal: Proposal; problems: string[] } {
  const problems: string[] = [];
  const kept: { spec: ChangeSpec; ref: SourceRef; className: string }[] = [];
  for (const spec of specs) {
    if (spec.kind === 'classComment') {
      const ref: SourceRef = {
        kind: 'classComment',
        className: spec.className,
        dict: spec.dictionary,
      };
      kept.push({ spec, ref, className: spec.className });
      continue;
    }
    if (spec.kind === 'deleteClass') {
      const ref: SourceRef = {
        kind: 'classDefinition',
        className: spec.className,
        dict: spec.dictionary,
      };
      kept.push({ spec, ref, className: spec.className });
      continue;
    }
    if (spec.kind === 'classDefinition') {
      const className = classNameFromDefinition(spec.definition);
      if (!className) problems.push('a class definition that names no class');
      else {
        const dict = dictNameFromDefinition(spec.definition);
        kept.push({ spec, className, ref: { kind: 'classDefinition', className, dict } });
      }
      continue;
    }
    const selector = spec.kind === 'method' ? selectorOfSource(spec.source) : spec.selector;
    if (!selector) {
      problems.push(`source for ${spec.className} that does not start with a selector`);
      continue;
    }
    const ref: SourceRef = {
      kind: 'method',
      className: spec.className,
      isMeta: !!spec.classSide,
      selector,
      dict: spec.dictionary,
    };
    kept.push({ spec, ref, className: spec.className });
  }
  const now = currentSources(
    execute,
    kept.map((k) => k.ref),
  );
  const defined = new Map([
    ...earlier.flatMap((c): [string, string][] =>
      c.kind === 'classDefinition' ? [[c.className, c.dictName]] : [],
    ),
    ...kept.flatMap((k, i): [string, string][] =>
      k.spec.kind === 'classDefinition'
        ? [[k.className, now[i].dictName || dictNameFromDefinition(k.spec.definition) || '']]
        : [],
    ),
  ]);
  const deleted = new Set([
    ...earlier.flatMap((c) => (c.kind === 'deleteClass' ? [c.className] : [])),
    ...kept.flatMap((k) => (k.spec.kind === 'deleteClass' ? [k.className] : [])),
  ]);
  const changes: ProposedChange[] = [];
  kept.forEach(({ spec, ref, className }, i) => {
    const found = now[i];
    const why = spec.why ? { why: spec.why } : {};
    if (spec.kind === 'classComment') {
      const dictName = found.classFound ? found.dictName : defined.get(className);
      if (dictName === undefined) {
        problems.push(`the comment of ${className}, since there is no class ${className}`);
        return;
      }
      changes.push({
        kind: 'classComment',
        className,
        dictName,
        oldSource: found.found ? found.source : '',
        newSource: spec.comment,
        ...why,
      });
      return;
    }
    if (spec.kind === 'deleteClass') {
      if (!found.found) {
        problems.push(`the deletion of class ${className}, which does not exist`);
        return;
      }
      // Deleting a class unbinds its name only: a subclass left behind would still be there,
      // inheriting from a class nothing names, as the Explorer refuses to leave it.
      const staying = execute(subclassNamesCode(className, spec.dictionary))
        .split('\n')
        .filter((name) => name && !deleted.has(name));
      if (staying.length) {
        const one = staying.length === 1;
        problems.push(
          `the deletion of class ${className}, whose ${one ? 'subclass' : 'subclasses'} ` +
            `${staying.join(', ')} would be left behind: delete ${one ? 'it' : 'them'} too, or keep it`,
        );
        return;
      }
      changes.push({
        kind: 'deleteClass',
        className,
        dictName: found.dictName,
        oldSource: found.source,
        ...why,
      });
      return;
    }
    if (spec.kind === 'classDefinition') {
      changes.push({
        kind: 'classDefinition',
        className,
        dictName: defined.get(className) ?? '',
        oldSource: found.found ? found.source : '',
        newSource: keepingCategory(spec.definition, found.found ? found.source : ''),
        ...why,
        ...(spec.holds?.length ? { holds: spec.holds } : {}),
      });
      return;
    }
    const name = `${className}${spec.classSide ? ' class' : ''}>>${ref.kind === 'method' ? ref.selector : ''}`;
    const dictName = found.classFound ? found.dictName : defined.get(className);
    if (dictName === undefined) {
      problems.push(`${name}, since there is no class ${className}`);
      return;
    }
    if (spec.kind === 'deleteMethod') {
      if (!found.found) {
        problems.push(`the deletion of ${name}, which does not exist`);
        return;
      }
      changes.push({
        kind: 'deleteMethod',
        className,
        isMeta: !!spec.classSide,
        dictName,
        selector: spec.selector,
        category: found.category,
        oldSource: found.source,
        ...why,
      });
      return;
    }
    changes.push({
      kind: 'method',
      className,
      isMeta: !!spec.classSide,
      dictName,
      selector: ref.kind === 'method' ? ref.selector : '',
      category: found.found ? found.category : spec.category?.trim() || 'as yet unclassified',
      oldSource: found.found ? found.source : '',
      newSource: spec.source,
      ...why,
    });
  });
  return { proposal: { title, ...(reason ? { reason } : {}), changes }, problems };
}

/** A definition the model wrote without a category line keeps the class's category: saving it
 *  as written would move the class out of its category. */
function keepingCategory(definition: string, current: string): string {
  if (splitOutCategory(definition).category !== undefined) return definition;
  return withCategoryLine(definition, splitOutCategory(current).category ?? '');
}

/** `p` with each change's stone side read again: after some were applied, or the stone moved. */
export function rereadProposal(execute: QueryExecutor, p: Proposal): Proposal {
  return withStoneSides(p, currentSources(execute, p.changes.map(sourceRef)));
}

/** {@link rereadProposal}, read without blocking. */
export async function rereadProposalNb(execute: NbQueryExecutor, p: Proposal): Promise<Proposal> {
  return withStoneSides(p, await currentSourcesNb(execute, p.changes.map(sourceRef)));
}

function withStoneSides(p: Proposal, now: readonly CurrentSource[]): Proposal {
  return {
    ...p,
    changes: p.changes.map((c, i) => ({ ...c, oldSource: now[i].found ? now[i].source : '' })),
  };
}

/** The change's source as the stone has it now: empty when it is not there. */
export function currentSourceOf(execute: QueryExecutor, c: ProposedChange): string {
  const [now] = currentSources(execute, [sourceRef(c)]);
  return now.found ? now.source : '';
}

/** A class move as the assistant asks for it. */
export interface MoveSpec {
  className: string;
  dictionary?: string;
  toDictionary?: string;
  toCategory?: string;
  why?: string;
}

/** Smalltalk answering whether dictionary `name` is on the symbol list ('0' when not), and
 *  whether it already binds `className` ('2'). */
function dictionaryCode(name: string, className: string): string {
  return `| d | d := System myUserProfile symbolList detect: [:each | each name = #'${escapeString(name)}'] ifNone: [nil].
d isNil ifTrue: ['0'] ifFalse: [(d includesKey: #'${escapeString(className)}') ifTrue: ['2'] ifFalse: ['1']]`;
}

/** `definition` naming `dict` as the dictionary it is in. */
function inDictionary(definition: string, dict: string): string {
  return definition.replace(/\binDictionary:\s*[A-Za-z_]\w*/, `inDictionary: ${dict}`);
}

/**
 * The proposal to move a class into another dictionary, another class category, or both, shown as
 * its definition before and after; or why it cannot be made.
 */
export function readClassMove(
  execute: QueryExecutor,
  spec: MoveSpec,
): { proposal: Proposal } | { problem: string } {
  const { className } = spec;
  const toDict = spec.toDictionary?.trim() || undefined;
  const toCategory = spec.toCategory?.trim();
  if (toCategory === '') {
    return { problem: 'Name the class category to move it to, or leave it out.' };
  }
  if (!toDict && toCategory === undefined) {
    return { problem: 'Say where to move it: a dictionary, a class category, or both.' };
  }
  const [now] = currentSources(execute, [
    { kind: 'classDefinition', className, dict: spec.dictionary },
  ]);
  if (!now.found) {
    return {
      problem: spec.dictionary
        ? `There is no class ${className} in ${spec.dictionary}.`
        : `There is no class ${className}.`,
    };
  }
  const { source: bare, category: oldCategory = '' } = splitOutCategory(now.source);
  const movesDict = toDict !== undefined && toDict !== now.dictName;
  const movesCategory = toCategory !== undefined && toCategory !== oldCategory;
  if (movesDict) {
    const state = execute(dictionaryCode(toDict, className));
    if (state === '0') return { problem: `There is no dictionary ${toDict}.` };
    if (state === '2') return { problem: `${toDict} already has something named ${className}.` };
  }
  if (!movesDict && !movesCategory) {
    const already = [
      toDict ? `in ${now.dictName}` : '',
      toCategory !== undefined ? `under '${oldCategory}'` : '',
    ].filter(Boolean);
    return { problem: `${className} is already ${already.join(' and ')}.` };
  }
  const where = [
    movesDict ? `to ${toDict}` : '',
    movesCategory ? `under '${toCategory}'` : '',
  ].filter(Boolean);
  return {
    proposal: {
      title: `Move class ${className} ${where.join(', ')}`,
      changes: [
        {
          kind: 'moveClass',
          className,
          dictName: now.dictName,
          ...(movesDict ? { toDictName: toDict } : {}),
          ...(movesCategory ? { toCategory } : {}),
          oldSource: now.source,
          newSource: withCategoryLine(
            movesDict ? inDictionary(bare, toDict) : bare,
            movesCategory ? toCategory : oldCategory,
          ),
          ...(spec.why ? { why: spec.why } : {}),
        },
      ],
    },
  };
}
