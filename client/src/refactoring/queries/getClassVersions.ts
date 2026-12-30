/** A class's position in its class history: the 1-based index of the currently
 *  bound version and the total number of versions. Rendered as a `[vcurrent/total]`
 *  tag on the row, with the numbers spelled out in its tooltip. */
export interface ClassVersionInfo {
  current: number;
  total: number;
}

// For the class in Smalltalk variable `cls`, an Array of its 1-based position in its class
// history and the history's size, both Integers; nil when it has only one version or its
// history can't be read. Guarded as classCategoryExpr is. Read as part of the dictionary
// listing's row details (getDictionaryListing).
export function classVersionExpr(cls: string): string {
  return `([| hist n i | hist := ${cls} classHistory.
    n := hist isNil ifTrue: [0] ifFalse: [hist size].
    ((n isKindOf: Integer) and: [n > 1]) ifTrue: [i := hist indexOf: ${cls}].
    ((i isKindOf: Integer) and: [i > 0]) ifTrue: [Array with: i with: n] ifFalse: [nil]]
        on: Error, Halt, AlmostOutOfStack do: [:e | nil])`;
}
