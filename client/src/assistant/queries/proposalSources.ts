import type { QueryExecutor } from '../../queries/types';
import { classLookupExpr, escapeString } from '../../queries/util';
import {
  classNameFromDefinition,
  dictNameFromDefinition,
  splitOutCategory,
  withCategoryLine,
} from '../../classDefinitionText';
import { Proposal, ProposedChange, selectorOfSource } from '../proposedChanges';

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
  | { kind: 'classDefinition'; className: string; dict?: string };

// Fields and records are split by control characters no source holds.
const FIELD = '\u0001';
const RECORD = '\u0002';

/** Smalltalk answering, for each ref in order, its class's dictionary, whether the method is
 *  there, its category, and its source; for a definition, the class's category and definition. */
export function currentSourcesCode(refs: readonly SourceRef[]): string {
  const lookups = refs.map((r) => {
    const cls = `(${classLookupExpr(r.className, r.dict)})`;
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

/** What the stone holds now for each ref, in order. */
export function currentSources(
  execute: QueryExecutor,
  refs: readonly SourceRef[],
): CurrentSource[] {
  if (refs.length === 0) return [];
  const records = execute(currentSourcesCode(refs)).split(RECORD);
  return refs.map((ref, i) => {
    const [state = '0', dictName = '', category = '', ...rest] = (records[i] ?? '').split(FIELD);
    const source = rest.join(FIELD);
    const isDefinition = ref.kind === 'classDefinition';
    return {
      classFound: state !== '0',
      found: isDefinition ? state === '1' : state === '2',
      dictName,
      category: isDefinition ? '' : category,
      // The definition as Jasper's definition editor shows it, so the diff compares like with
      // like: GemStone's definition leaves the category out.
      source: isDefinition && state === '1' ? withCategoryLine(source, category) : source,
    };
  });
}

/** The identity of the class `className` names now, to tell afterwards whether a definition
 *  made a new version of it; '' when there is none. */
export function classOop(execute: QueryExecutor, className: string, dict?: string): string {
  return execute(
    `(${classLookupExpr(className, dict)}) ifNil: [''] ifNotNil: [:c | c asOop printString]`,
  );
}

/**
 * After a definition made a new version of a class, copy every method of the version it
 * replaced (`oldOop`) that the new one lacks, on both sides, each into its own category. A new
 * version starts with no methods: without this they are left behind on the old version. Answers
 * how many were copied, the methods that would not compile against the new shape (they
 * name an instance variable it no longer has), which stay behind, and the subclasses of the old
 * version, which still descend from it: GemStone does not re-version them.
 */
export function copyMethodsForward(
  execute: QueryExecutor,
  className: string,
  dict: string | undefined,
  oldOop: string,
): { copied: number; failed: string[]; subclasses: string[] } {
  if (!/^\d+$/.test(oldOop)) return { copied: 0, failed: [], subclasses: [] };
  const raw = execute(`| old new copied failed subs |
new := ${classLookupExpr(className, dict)}.
old := Object _objectForOop: ${oldOop}.
copied := 0. failed := WriteStream on: String new. subs := WriteStream on: String new.
(new isNil or: [old isNil or: [old == new]]) ifFalse: [
  { old -> new. old class -> new class } do: [:sides |
    sides key selectors do: [:sel |
      (sides value includesSelector: sel) ifFalse: [
        [sides value
            compileMethod: (sides key sourceCodeAt: sel)
            dictionaries: System myUserProfile symbolList
            category: ((sides key categoryOfSelector: sel) ifNil: ['as yet unclassified'])
            environmentId: 0.
          copied := copied + 1]
          on: Error
          do: [:e | failed nextPutAll: sides value name; nextPutAll: '>>'; nextPutAll: sel;
            nextPut: (Character withValue: 1). e return: nil]]]].
  old subclasses do: [:each | subs nextPutAll: each name; nextPut: (Character withValue: 1)]].
copied printString, (String with: (Character withValue: 2)), failed contents,
  (String with: (Character withValue: 2)), subs contents`);
  const [count = '0', names = '', subclasses = ''] = raw.split(RECORD);
  return {
    copied: Number(count) || 0,
    failed: names.split(FIELD).filter(Boolean),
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
  | { kind: 'classDefinition'; definition: string; why?: string };

/** The stone's side of a change: what reading it again compares against. */
export function sourceRef(c: ProposedChange): SourceRef {
  return c.kind === 'classDefinition'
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
 * that does not start with a method's selector or a class definition.
 */
export function readProposal(
  execute: QueryExecutor,
  title: string,
  reason: string | undefined,
  specs: readonly ChangeSpec[],
): { proposal: Proposal; problems: string[] } {
  const problems: string[] = [];
  const kept: { spec: ChangeSpec; ref: SourceRef; className: string }[] = [];
  for (const spec of specs) {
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
  const defined = new Map(
    kept.flatMap((k, i) =>
      k.spec.kind === 'classDefinition'
        ? [[k.className, now[i].dictName || dictNameFromDefinition(k.spec.definition) || '']]
        : [],
    ),
  );
  const changes: ProposedChange[] = [];
  kept.forEach(({ spec, ref, className }, i) => {
    const found = now[i];
    const why = spec.why ? { why: spec.why } : {};
    if (spec.kind === 'classDefinition') {
      changes.push({
        kind: 'classDefinition',
        className,
        dictName: defined.get(className) ?? '',
        oldSource: found.found ? found.source : '',
        newSource: keepingCategory(spec.definition, found.found ? found.source : ''),
        ...why,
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
  const now = currentSources(execute, p.changes.map(sourceRef));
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
