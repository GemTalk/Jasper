// Part of the dictionary listing's row details (getDictionaryListing), the mirror of
// definedInstVarCountExpr: the two together decide whether a class row shows an expansion
// chevron for its variable sub-tree.

// How many class variables the class in Smalltalk variable `cls` defines itself; 0 when
// they can't be read. Guarded as classCategoryExpr is.
export function definedClassVarCountExpr(cls: string): string {
  return `([| n | n := ${cls} classVarNames size. (n isKindOf: Integer) ifTrue: [n] ifFalse: [0]]
    on: Error, Halt, AlmostOutOfStack do: [:e | 0])`;
}
