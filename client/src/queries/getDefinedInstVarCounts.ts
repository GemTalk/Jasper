// Part of the dictionary listing's row details (getDictionaryListing): whether a class row shows
// an expansion chevron for its variable sub-tree, so classes with no locally-defined variables
// stay flat.

// How many instance variables the class in Smalltalk variable `cls` defines itself; 0 when
// they can't be read. Guarded as classCategoryExpr is.
export function definedInstVarCountExpr(cls: string): string {
  return `([| n | n := ${cls} instVarNames size. (n isKindOf: Integer) ifTrue: [n] ifFalse: [0]]
    on: Error, Halt, AlmostOutOfStack do: [:e | 0])`;
}
