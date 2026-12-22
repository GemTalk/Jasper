import { NbQueryExecutor } from '../../queries/types';
import { ClassNameEntry } from '../../queries/getAllClassNames';
import {
  classLookupExpr,
  dictionaryNamesExpr,
  symbolListIndexOfClassExpr,
} from '../../queries/util';

/** The most classes one hierarchy is drawn for: each is a lookup in the code sent. */
export const HIERARCHY_LIMIT = 1000;

/** A class and its superclasses, from Object down to it. */
export type ClassChain = ClassNameEntry[];

/** Each of `classes` with its superclasses, in their order; a class that is gone is left out.
 *  A superclass no dictionary holds under its own name has dictIndex 0 and no dictionary name. */
export async function superclassChains(
  execute: NbQueryExecutor,
  classes: readonly ClassNameEntry[],
): Promise<ClassChain[]> {
  const lookups = classes
    .slice(0, HIERARCHY_LIMIT)
    .map((c) => `(${classLookupExpr(c.className, c.dictIndex > 0 ? c.dictIndex : c.dictName)})`);
  // `home`, not `idx`: symbolListIndexOfClassExpr declares an `idx` of its own, and GemStone
  // refuses a name redefined in an enclosing scope.
  const raw = await execute(`| ws dictNames |
ws := WriteStream on: Unicode7 new.
dictNames := ${dictionaryNamesExpr('System myUserProfile symbolList')}.
{ ${lookups.join('.\n')} } do: [:found | | chain k |
  found isBehavior ifTrue: [
    chain := OrderedCollection new.
    k := found theNonMetaClass.
    [k notNil] whileTrue: [chain addFirst: k. k := k superclass].
    chain
      do: [:each | | home |
        home := ${symbolListIndexOfClassExpr('each')}.
        ws nextPutAll: home printString; tab;
          nextPutAll: (home > 0
            ifTrue: [((dictNames at: home) ifNil: ['']) asString]
            ifFalse: ['']); tab;
          nextPutAll: each name]
      separatedBy: [ws tab].
    ws lf]].
ws contents`);
  return parseChains(raw);
}

export function parseChains(raw: string): ClassChain[] {
  return raw
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const f = line.split('\t');
      const chain: ClassChain = [];
      for (let i = 0; i + 2 < f.length; i += 3) {
        chain.push({ dictIndex: parseInt(f[i], 10), dictName: f[i + 1], className: f[i + 2] });
      }
      return chain;
    })
    .filter((chain) => chain.length > 0);
}

export interface HierarchyNode {
  entry: ClassNameEntry;
  depth: number;
  /** In the answer, rather than a superclass shown to connect it to the others. */
  listed: boolean;
}

/** The classes of `chains` as a tree, depth first, each class's subclasses by name. With `trim`,
 *  it starts at the most specific class every chain shares, so a tree of collections starts at
 *  Collection, not Object; several unrelated classes start at Object. Without it, every tree starts
 *  at Object, for a question about where classes sit. */
export function hierarchyTree(chains: readonly ClassChain[], trim = true): HierarchyNode[] {
  interface Node {
    entry: ClassNameEntry;
    listed: boolean;
    children: Map<string, Node>;
  }
  const root: Node = {
    entry: { dictIndex: 0, dictName: '', className: '' },
    listed: false,
    children: new Map(),
  };
  for (const chain of chains) {
    let at = root;
    chain.forEach((entry, i) => {
      let next = at.children.get(entry.className);
      if (!next) {
        next = { entry, listed: false, children: new Map() };
        at.children.set(entry.className, next);
      }
      if (i === chain.length - 1) next.listed = true;
      at = next;
    });
  }
  let top = root;
  while (trim && top.children.size === 1) {
    const only = [...top.children.values()][0];
    if (only.listed || only.children.size !== 1) break;
    top = only;
  }
  const byName = (a: Node, b: Node) =>
    a.entry.className < b.entry.className ? -1 : a.entry.className > b.entry.className ? 1 : 0;
  const out: HierarchyNode[] = [];
  const walk = (node: Node, depth: number) => {
    out.push({ entry: node.entry, depth, listed: node.listed });
    for (const kid of [...node.children.values()].sort(byName)) walk(kid, depth + 1);
  };
  for (const kid of [...top.children.values()].sort(byName)) walk(kid, 0);
  return out;
}
