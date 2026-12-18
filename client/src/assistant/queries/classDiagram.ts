import type { NbQueryExecutor } from '../../queries/types';
import { classLookupExpr } from '../../queries/util';
import { splitOutCategory } from '../../classDefinitionText';
import type { HeldClass, Proposal, ProposedChange } from '../proposedChanges';

/** The most classes a class diagram draws: past it the boxes are too small to read. */
export const CLASS_DIAGRAM_LIMIT = 40;

/** Whether the class is in the stone as drawn, or what a proposal not applied yet does to it. */
export type DiagramState = 'existing' | 'new' | 'changed' | 'deleted';

export interface DiagramClass {
  className: string;
  /** Empty when no dictionary of the user's holds it under its name. */
  dictName: string;
  state: DiagramState;
  /** Empty for a class with none. */
  superclassName: string;
  /** The instance variables it adds, not those it inherits. */
  instVars: string[];
  /** Its selectors, a class-side one after `class `. */
  methods: string[];
  isTest: boolean;
  note?: string;
  /** The proposal that creates, changes or deletes it. */
  proposalTitle?: string;
}

/** A relationship from one of the diagram's classes to another, by their places in it. */
export type DiagramLink =
  | { kind: 'inherits'; from: number; to: number }
  /** Methods of `from` whose code names `to`. */
  | { kind: 'uses'; from: number; to: number; methods: string[] }
  /** What the assistant says an instance variable holds; Jasper checks only that `from` has it. */
  | {
      kind: 'holds';
      from: number;
      to: number;
      variable: string;
      many: boolean;
      note?: string;
    };

export interface ClassDiagram {
  classes: DiagramClass[];
  links: DiagramLink[];
}

/** What the assistant says one of `holder`'s instance variables holds. */
export type NamedHold = HeldClass & { holder: string };

/** A class as the stone has it. `uses` pairs a method (written as in DiagramClass) with a class
 *  of those asked about that its compiled code names. */
interface StoneClass {
  dictName: string;
  superclassName: string;
  instVars: string[];
  allInstVars: string[];
  isTest: boolean;
  methods: string[];
  uses: [string, string][];
}

const FIELD = '\u0001';
const RECORD = '\u0002';

/** Smalltalk answering, for each of `names` in order, what StoneClass holds; a name that is no
 *  class answers an empty record. */
export function classFactsCode(names: readonly string[]): string {
  const found = names.map((n) => `(${classLookupExpr(n)})`);
  return `| f r out all put test |
f := Character withValue: 1. r := Character withValue: 2.
out := WriteStream on: String new.
all := { ${found.join('.\n')} } collect: [:c | c isBehavior ifTrue: [c] ifFalse: [nil]].
put := [:names | names do: [:each | out nextPutAll: each asString] separatedBy: [out space]].
test := System myUserProfile symbolList objectNamed: #TestCase.
all do: [:c | c ifNotNil: [
  out nextPutAll: ((System myUserProfile symbolList dictionaryAndSymbolOf: c)
      ifNil: [''] ifNotNil: [:pair | (pair at: 1) name asString]); nextPut: f;
    nextPutAll: (c superclass ifNil: [''] ifNotNil: [:s | s name asString]); nextPut: f.
  put value: c instVarNames. out nextPut: f.
  put value: c allInstVarNames. out nextPut: f;
    nextPutAll: ((test notNil and: [c isSubclassOf: test]) ifTrue: ['1'] ifFalse: ['0']); nextPut: f.
  { c -> ''. c class -> 'class ' } do: [:side |
    side key selectors do: [:sel | | m |
      m := side key compiledMethodAt: sel otherwise: nil.
      out nextPutAll: side value; nextPutAll: sel.
      m ifNotNil: [all do: [:other |
        (other notNil and: [other ~~ c and: [m _literalsIncludesValue: other]])
          ifTrue: [out tab; nextPutAll: other name asString]]].
      out nextPut: Character lf]]]]
  separatedBy: [out nextPut: r].
out contents`;
}

async function stoneClasses(
  execute: NbQueryExecutor,
  names: readonly string[],
): Promise<Map<string, StoneClass>> {
  const found = new Map<string, StoneClass>();
  if (names.length === 0) return found;
  const records = (await execute(classFactsCode(names))).split(RECORD);
  const words = (text = '') => text.split(' ').filter(Boolean);
  names.forEach((name, i) => {
    const f = (records[i] ?? '').split(FIELD);
    if (f.length < 6) return;
    const methods: string[] = [];
    const uses: [string, string][] = [];
    for (const line of f[5].split('\n').filter(Boolean)) {
      const [method, ...used] = line.split('\t');
      methods.push(method);
      for (const u of used) uses.push([method, u]);
    }
    found.set(name, {
      dictName: f[0],
      superclassName: f[1],
      instVars: words(f[2]),
      allInstVars: words(f[3]),
      isTest: f[4] === '1',
      methods,
      uses,
    });
  });
  return found;
}

/** The superclass and instance variables a class definition gives, read from its text. */
export function shapeOfDefinition(definition: string): {
  superclassName: string;
  instVars: string[];
} {
  const { source } = splitOutCategory(definition);
  const superclassName = /^\s*([A-Za-z_]\w*)\s+\w*[sS]ubclass:/.exec(source)?.[1] ?? '';
  const vars =
    /\binstVarNames:\s*#?\(([^)]*)\)/.exec(source)?.[1] ??
    /\b(?:instVarNames|instanceVariableNames):\s*'([^']*)'/.exec(source)?.[1] ??
    '';
  return {
    superclassName: superclassName === 'nil' ? '' : superclassName,
    instVars: vars.match(/[A-Za-z_]\w*/g) ?? [],
  };
}

/** The names in a method's source that could be classes: capitalized words of its code, not of
 *  its comments, strings, symbols or selectors. */
export function globalsNamed(source: string): Set<string> {
  const code = source.replace(
    /"[^"]*"|'(?:[^']|'')*'|\$[\s\S]|#'(?:[^']|'')*'|#[A-Za-z_][\w:]*/g,
    ' ',
  );
  return new Set(code.match(/\b[A-Z]\w*\b(?!:(?!=))/g) ?? []);
}

const methodKey = (c: { isMeta: boolean; selector: string }) =>
  `${c.isMeta ? 'class ' : ''}${c.selector}`;

/** The name of a class as the assistant may write it: no backticks, and no ` class`. */
function plainName(name: string): string {
  return name
    .trim()
    .replace(/^`|`$/g, '')
    .replace(/\s+class$/, '');
}

/** The classes `p` creates, changes or deletes, in the order it first names them. */
export function proposalClasses(p: Proposal): string[] {
  const touched = p.changes.filter((c) => c.kind !== 'classComment' && c.kind !== 'moveClass');
  return [...new Set(touched.map((c) => c.className))];
}

/** What the changes of `proposals` make of one class, over what the stone has (`now`). */
function overlay(
  name: string,
  now: StoneClass | undefined,
  proposals: readonly Proposal[],
): { cls: DiagramClass; uses: [string, string][]; holds: HeldClass[] } {
  const methods = new Set(now?.methods ?? []);
  const uses = new Map<string, Set<string>>();
  for (const [method, used] of now?.uses ?? []) {
    uses.set(method, (uses.get(method) ?? new Set()).add(used));
  }
  const cls: DiagramClass = {
    className: name,
    dictName: now?.dictName ?? '',
    state: now ? 'existing' : 'new',
    superclassName: now?.superclassName ?? '',
    instVars: now?.instVars ?? [],
    methods: [],
    isTest: now?.isTest ?? false,
  };
  const holds: HeldClass[] = [];
  const changes = proposals.flatMap((p) =>
    p.changes.filter((c) => c.className === name).map((c): [Proposal, ProposedChange] => [p, c]),
  );
  for (const [p, c] of changes) {
    let alters = false;
    if (c.kind === 'classDefinition') {
      const shape = shapeOfDefinition(c.newSource);
      // By shape, not by text: GemStone rewords a definition once it is applied.
      alters =
        !now ||
        shape.superclassName !== now.superclassName ||
        shape.instVars.join(' ') !== now.instVars.join(' ');
      cls.superclassName = shape.superclassName;
      cls.instVars = shape.instVars;
      cls.dictName ||= c.dictName;
      holds.push(...(c.holds ?? []));
    } else if (c.kind === 'method') {
      alters = c.oldSource !== c.newSource;
      methods.add(methodKey(c));
      uses.set(methodKey(c), globalsNamed(c.newSource));
    } else if (c.kind === 'deleteMethod') {
      alters = methods.delete(methodKey(c));
      uses.delete(methodKey(c));
    } else if (c.kind === 'deleteClass') {
      alters = !!now;
      if (now) cls.state = 'deleted';
    }
    if (!alters) continue;
    if (cls.state === 'existing') cls.state = 'changed';
    // The tab that creates or deletes the class is the one to open for it.
    if (!cls.proposalTitle || c.kind === 'classDefinition' || c.kind === 'deleteClass') {
      cls.proposalTitle = p.title;
    }
  }
  cls.methods = [...methods].sort(
    (a, b) => Number(a.startsWith('class ')) - Number(b.startsWith('class ')) || (a < b ? -1 : 1),
  );
  return {
    cls,
    uses: [...uses].flatMap(([m, used]) => [...used].map((u): [string, string] => [m, u])),
    holds,
  };
}

export interface DiagramAsk {
  classNames: readonly string[];
  /** Proposals whose classes are drawn as they would be once applied. */
  proposals?: readonly Proposal[];
  holds?: readonly NamedHold[];
  notes?: ReadonlyMap<string, string>;
}

/**
 * The classes named, and those the proposals touch, with how they relate. Inheritance comes from
 * the definitions and uses from the code: the stone's compiled methods, or the proposed source of
 * one not applied yet. `problems` names what was left out, for the assistant to read.
 */
export async function readClassDiagram(
  execute: NbQueryExecutor,
  ask: DiagramAsk,
): Promise<{ diagram: ClassDiagram; problems: string[] }> {
  const proposals = ask.proposals ?? [];
  const problems: string[] = [];
  const wanted = [
    ...new Set([
      ...ask.classNames.map(plainName),
      ...proposals.flatMap(proposalClasses),
      ...(ask.holds ?? []).flatMap((h) => [plainName(h.holder), plainName(h.className)]),
    ]),
  ].filter(Boolean);
  // Read with them, undrawn: a proposed class's superclass, for what it inherits.
  const supers = proposals.flatMap((p) =>
    p.changes.flatMap((c) =>
      c.kind === 'classDefinition' ? [shapeOfDefinition(c.newSource).superclassName] : [],
    ),
  );
  const stone = await stoneClasses(execute, [...new Set([...wanted, ...supers])].filter(Boolean));
  const defined = new Set(
    proposals.flatMap((p) =>
      p.changes.flatMap((c) => (c.kind === 'classDefinition' ? [c.className] : [])),
    ),
  );
  const exists = (name: string) => stone.has(name) || defined.has(name);

  const unknown = wanted.filter((n) => !exists(n));
  if (unknown.length) problems.push(`not classes: ${unknown.join(', ')}`);
  const known = wanted.filter(exists);
  const shown = known.slice(0, CLASS_DIAGRAM_LIMIT);
  if (known.length > shown.length) {
    problems.push(
      `past the ${CLASS_DIAGRAM_LIMIT} a diagram draws: ${known.slice(shown.length).join(', ')}`,
    );
  }

  const read = shown.map((n) => overlay(n, stone.get(n), proposals));
  const classes = read.map((r) => r.cls);
  const at = new Map(shown.map((n, i) => [n, i]));
  const byName = new Map(classes.map((c) => [c.className, c]));
  // Up the proposed classes to the first the stone has, whose own chain GemStone answered.
  const inherited = (name: string, seen = new Set<string>()): { vars: string[]; test: boolean } => {
    const now = stone.get(name);
    const cls = byName.get(name);
    if (!cls || !defined.has(name) || seen.has(name)) {
      return { vars: now?.allInstVars ?? [], test: name === 'TestCase' || !!now?.isTest };
    }
    const up = inherited(cls.superclassName, seen.add(name));
    return { vars: [...up.vars, ...cls.instVars], test: up.test };
  };
  const links: DiagramLink[] = [];
  read.forEach(({ cls, uses, holds }, from) => {
    const all = inherited(cls.className);
    // TestCase itself is a class to draw among others.
    cls.isTest = all.test && cls.className !== 'TestCase';
    const note = ask.notes?.get(cls.className);
    if (note) cls.note = note;
    const sup = at.get(cls.superclassName);
    if (sup !== undefined && sup !== from) links.push({ kind: 'inherits', from, to: sup });

    const said = [
      ...(ask.holds ?? []).filter((h) => plainName(h.holder) === cls.className),
      ...holds,
    ];
    const seen = new Set<string>();
    for (const h of said) {
      const to = at.get(plainName(h.className));
      const key = `${h.variable}\t${plainName(h.className)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!all.vars.includes(h.variable)) {
        problems.push(`${cls.className} has no instance variable ${h.variable}`);
      } else if (to !== undefined) {
        links.push({
          kind: 'holds',
          from,
          to,
          variable: h.variable,
          many: !!h.many,
          ...(h.note ? { note: h.note } : {}),
        });
      }
    }

    const byTarget = new Map<number, string[]>();
    for (const [method, used] of uses) {
      const to = at.get(used);
      if (to === undefined || to === from) continue;
      byTarget.set(to, [...(byTarget.get(to) ?? []), method]);
    }
    for (const [to, methods] of byTarget) {
      links.push({ kind: 'uses', from, to, methods: methods.sort() });
    }
  });
  return { diagram: { classes, links }, problems };
}

/** `d` with only the classes joined to one of `names`, through however many links. */
export function connectedTo(d: ClassDiagram, names: readonly string[]): ClassDiagram {
  const kept = new Set(d.classes.flatMap((c, i) => (names.includes(c.className) ? [i] : [])));
  for (let before = -1; before !== kept.size;) {
    before = kept.size;
    for (const l of d.links) {
      if (kept.has(l.from)) kept.add(l.to);
      else if (kept.has(l.to)) kept.add(l.from);
    }
  }
  const order = [...kept].sort((a, b) => a - b);
  const moved = new Map(order.map((i, k) => [i, k]));
  return {
    classes: order.map((i) => d.classes[i]),
    links: d.links
      .filter((l) => kept.has(l.from))
      .map((l) => ({ ...l, from: moved.get(l.from)!, to: moved.get(l.to)! })),
  };
}
