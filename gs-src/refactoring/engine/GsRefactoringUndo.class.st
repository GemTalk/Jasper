"
The undo record for the MOST RECENT applied refactoring, and the executor that
puts it back (issue #434).

How the record is built -- STATE-BASED, not kind-based
------------------------------------------------------
A refactoring stages a GsRefactoringChangeSet and applies it through its own
`applyDeselected:`. This class wraps that apply:

  1. work out the set of (class, side, selector) METHOD SLOTS the about-to-be-applied
     changes touch -- for each change its `selector`, plus its `newSelector` when it
     has one (a #methodRename touches two slots on the same class);
  2. snapshot each slot's LIVE state (does the method exist, its source, its category)
     BEFORE the apply;
  3. run the refactoring's own apply, untouched;
  4. snapshot the same slots again AFTER;
  5. diff the two snapshots into an INVERSE GsRefactoringChangeSet that puts every
     slot back the way it was.

Diffing live state rather than inverting each change kind is what makes this
faithful: a change that FAILED, or that was a no-op, simply shows no difference
between the two snapshots and contributes nothing to the inverse -- so the undo
never tries to reverse something that did not happen, and no per-kind inverse
table has to be kept in step with the engines.

The inverse is an ordinary GsRefactoringChangeSet of ordinary GsRefactoringChanges,
so the client previews and applies an undo through the very same paginated
preview + per-change deselection path every forward refactoring already uses.

Ordering inside the inverse: restore-what-was-deleted first, then recompile-what-
changed, then delete-what-was-created. Undoing a rename therefore brings the
original selector back BEFORE the new one is removed.

TWO mechanisms, one entry
-------------------------
A second kind of entry exists for the operations whose exact opposite the same engine already
performs -- rename class, rename instance variable, rename class variable, and add/remove
instance variable. Those cannot be reversed by the change-set diff above:
the diff is keyed by class NAME (and by (class, side, selector) slots), and a rename is
precisely the thing that moves the key. A rename also re-versions the class, so there is
no method-slot difference to invert.

Instead such an entry records the OPERATION -- kind, class, from-name, to-name, scope --
and reversing it REBUILDS the same rename engine in the opposite direction and previews
and applies THAT. So `mechanism` answers either:

  #changeSet     -- apply the recorded inverse change set (method refactorings)
  #mirror        -- rebuild the SAME engine performing the opposite operation, and apply that
  #historyRevert -- revert every class the refactoring reshaped to the classHistory version it
                    had BEFORE the apply, then unbind any class the refactoring created

Both are previewed and applied through the same client path, because both end up
answering an ordinary change set to page over.

A #mirror is deliberately NOT a rollback and the UI says so: GemStone has no transaction
savepoints, so the reversal is a fresh forward operation. Class history GROWS; it never
shrinks. For a rename the compensation is real -- it carries methods forward, so anything
written AFTER the original rename survives, which a classHistory revert would have discarded.
For add/remove it is weaker and the UI must say which: reversing an ADD removes the variable
and DROPS any method written since that uses it (`mirrorDropCount` counts them), and reversing
a REMOVE brings the name back but not the values it held nor the methods the removal dropped.

Un-ticking a row means three different things across these kinds -- see
`deselectionFor:` -- so the mechanism alone is not enough for a client to render honestly.

The #historyRevert mechanism -- the wholesale one
------------------------------------------------
The remaining class reshapes (instance-variable structure, extract superclass, split class)
have no mirror operation. They are reversed by putting each reshaped class back to the
classHistory version it had before the apply, via GsClassHistory>>revertClassNamed:toIndex:,
and then unbinding whatever class the refactoring CREATED (an inserted superclass or an
extracted component has no earlier version to revert to).

Two properties of that, both of which the UI must state:

- Order is TOP-DOWN, parent before child -- NOT reverse order. GsClassHistory re-versions each
  subclass onto its parent's restored version, so reverting a child first would re-parent it
  onto a version its parent is about to supersede. This is the main correctness trap here.
- Reverting takes the historical version's METHODS as well as its shape, so this returns those
  classes to their PRE-REFACTORING STATE -- anything written on them since the refactoring is
  discarded. `discardedMethodsFor:atIndex:` finds exactly which methods those are, per class, so
  the preview can name them rather than let the user discover it afterwards. Eric's call
  (2026-08-19): put the thing refactored back as it was, and make sure the user knows that is
  what is happening.

The apply result's undoRecorded field reports whether anything was recorded, so the client can
say so rather than silently offering nothing.

Nothing here commits. An undo of an uncommitted refactoring stays uncommitted; an
undo of a committed one needs the user's own commit, exactly like every apply.

The entry lives in SessionTemps for the session's lifetime, alongside the preview
tokens -- one entry, the last one (a buffer of recent refactorings is deliberately
left for later). A reconnect starts a fresh SessionTemps and so a fresh, empty undo.
"
Class {
	#name : 'GsRefactoringUndo',
	#superclass : 'Object',
	#instVars : [
		'label',
		'engineName',
		'sequence',
		'changeSet',
		'reverseOp',
		'reverseRef',
		'revertPlan',
		'removePlan'
	],
	#category : 'Refactoring-Core'
}

{ #category : 'constants' }
GsRefactoringUndo class >> entryKey [
	"The SessionTemps key the single undo entry lives under."
	^#GsRefactoringLastUndo
]

{ #category : 'constants' }
GsRefactoringUndo class >> sequenceKey [
	"The SessionTemps key holding the monotonic per-session entry counter. It keeps
	 counting up across a cleared entry, so a stale client label can never look current."
	^#GsRefactoringUndoSequence
]

{ #category : 'constants' }
GsRefactoringUndo class >> methodKinds [
	"The change kinds this Tier-1 undo can reverse. Anything else means the refactoring
	 reshaped a class, and no entry is recorded -- see the class comment."
	^#(#methodAdd #methodRemove #methodRecompile #methodRename)
]

{ #category : 'accessing' }
GsRefactoringUndo class >> currentEntry [
	"The most recent undo entry, or nil when there is nothing to undo."
	^SessionTemps current at: self entryKey ifAbsent: [nil]
]

{ #category : 'accessing' }
GsRefactoringUndo class >> clear [
	"Forget the recorded undo (there is nothing to undo any more)."
	SessionTemps current removeKey: self entryKey ifAbsent: [].
	^'ok'
]

{ #category : 'accessing' }
GsRefactoringUndo class >> nextSequence [
	| n |
	n := (SessionTemps current at: self sequenceKey ifAbsent: [0]) + 1.
	SessionTemps current at: self sequenceKey put: n.
	^n
]

{ #category : 'accessing' }
GsRefactoringUndo class >> statusJson [
	"What the client polls to decide whether to offer Undo (and what to call it):

	   { available: true, label: .., engine: .., sequence: N, total: N }
	   { available: false }"
	| undo |
	undo := self currentEntry.
	undo isNil ifTrue: [^'{"available":false}'].
	^undo statusJson
]

{ #category : 'recording' }
GsRefactoringUndo class >> recordAndApplyForToken: token engine: engineName deselected: deselectedIds label: aLabel [
	"Apply a previously-started preview (by token, exactly as the engine's own
	 applyForToken:deselected: does) and RECORD how to put it back. Answers the
	 refactoring's own apply-result envelope, with one extra field appended:
	 an undoRecorded boolean, so the client knows whether to offer Undo without a
	 second round trip.

	 Recording is strictly best-effort and never allowed to break an apply: if the
	 snapshot or the diff raises, the previous entry is cleared (never left stale) and
	 the apply's own result is returned unchanged."
	| ref slots before result after undo recorded histSlots histBefore |
	ref := SessionTemps current at: token asSymbol ifAbsent: [nil].
	ref isNil ifTrue: [^'{"applied":0,"failed":[],"error":"preview session expired","undoRecorded":false}'].
	slots := [self slotsTouchedIn: ref changeSet deselected: deselectedIds] on: Error do: [:ex | nil].
	before := slots isNil ifTrue: [nil] ifFalse: [[self snapshot: slots] on: Error do: [:ex | nil]].
	"Method HISTORY is not bound to undo eligibility. slotsTouchedIn: answers nil as soon as any
	 change reshapes a class, because no Tier-1 undo can reverse that -- but the method changes in
	 that same change set still happened, and their history is still owed. So the history pair is
	 taken over the method slots alone, whether or not an undo entry will be recorded."
	histSlots := [self methodSlotsIn: ref changeSet deselected: deselectedIds] on: Error do: [:ex | nil].
	histBefore := histSlots isNil ifTrue: [nil] ifFalse: [[self snapshot: histSlots] on: Error do: [:ex | nil]].
	"The apply itself is NEVER wrapped: it must behave exactly as it does without undo."
	result := ref applyDeselected: deselectedIds.
	recorded := false.
	histBefore isNil ifFalse: [
		[self recordMethodHistoryFrom: histBefore to: (self snapshot: histSlots)]
			on: Error do: [:ex | nil]].
	before isNil
		ifTrue: [self clear]
		ifFalse: [
			[after := self snapshot: slots.
			 undo := self entryFrom: before to: after label: aLabel engine: engineName.
			 undo isNil
				ifTrue: [self clear]
				ifFalse: [
					SessionTemps current at: self entryKey put: undo.
					recorded := true]]
				on: Error do: [:ex | self clear]].
	^self result: result withUndoRecorded: recorded
]

{ #category : 'recording' }
GsRefactoringUndo class >> methodSlotsIn: aChangeSet deselected: deselectedIds [
	"Every METHOD SLOT the applying changes touch, de-duplicated -- the same list
	 slotsTouchedIn: builds, except that a change which is NOT a method change is skipped rather
	 than abandoning the whole answer.

	 That difference is the point. slotsTouchedIn: answers nil for a change set that reshapes a
	 class, because undo cannot reverse one; method history has no such limit, and the methods such
	 a refactoring recompiles are owed their versions either way."
	| ids kinds slots seen |
	ids := (deselectedIds collect: [:e | e asSymbol]) asIdentitySet.
	kinds := self methodKinds asIdentitySet.
	slots := OrderedCollection new.
	seen := Set new.
	aChangeSet changes do: [:change |
		((ids includes: change id asSymbol) not
			and: [kinds includes: change kind asSymbol]) ifTrue: [
				self add: change selector forChange: change to: slots seen: seen.
				change newSelector isNil ifFalse: [
					self add: change newSelector forChange: change to: slots seen: seen]]].
	^slots asArray
]

{ #category : 'recording' }
GsRefactoringUndo class >> recordMethodHistoryFrom: beforeStates to: afterStates [
	"Add the version this refactoring just compiled to each recompiled method's history.

	 Method history is otherwise bracketed around the CLIENT's compile query only, so a
	 method changed by a refactoring gained no version and its history silently stopped at
	 the last hand edit. This is the one place that fixes it for every refactoring at once:
	 the before/after snapshots taken for the undo entry are exactly the pair history wants,
	 already narrowed to the method slots the change set touched.

	 Only slots that EXIST afterwards are recorded -- the old selector of a rename is gone,
	 and a removal is not a version of anything. A slot that did not exist before (the new
	 selector of a rename) has nothing to seed, so its history starts at the source the
	 rename compiled.

	 The recorder is JasperMethodHistory, which the Jasper client installs into SessionTemps
	 at login; it is absent on a session that never ran that bootstrap (a plain topaz login,
	 say), and this is then a no-op. Guarded and best-effort throughout, exactly like the
	 undo recording it rides along with: a refactoring must never fail because history could
	 not be written."
	| hist env |
	hist := SessionTemps current at: #JasperMethodHistory otherwise: nil.
	hist isNil ifTrue: [^self].
	env := GsRefactoringEnvironment new.
	1 to: beforeStates size do: [:i |
		[| b a slot cls target |
		 b := beforeStates at: i.
		 a := afterStates at: i.
		 (a at: 2) ifTrue: [
			slot := a at: 1.
			cls := env classNamed: (slot at: 2) inDictionaryNamed: (slot at: 1).
			cls isNil ifFalse: [
				target := (slot at: 3) ifTrue: [cls class] ifFalse: [cls].
				hist
					recordRefactoredIn: target
					selector: (slot at: 4) asSymbol
					oldSource: ((b at: 2) ifTrue: [b at: 3] ifFalse: [nil])
					newSource: (a at: 3)
					category: (a at: 4)]]]
			on: Error do: [:ex | nil]]
]

{ #category : 'recording' }
GsRefactoringUndo class >> reversibleKinds [
	"The operation kinds a #mirror entry can reverse. Each names an engine whose forward
	 operation has an exact opposite the same engine already performs -- a rename with the two
	 names swapped, or an add/remove flipped."
	^#(#classRename #instVarRename #classVarRename #instVarAdd #instVarRemove)
]

{ #category : 'recording' }
GsRefactoringUndo class >> deselectionFor: aKind [
	"What un-ticking a row in the preview MEANS for this kind. The three answers are genuinely
	 different and a client that treats them alike will mislead:

	   #perChange   -- the change is simply not applied (rename class)
	   #dropsMethod -- the method is NOT carried onto the new class version, i.e. it is DELETED
	                   (rename instance variable: that is the only way a method disappears there)
	   #ignored     -- the engine applies its whole change set regardless; un-ticking does
	                   nothing at all (rename class variable, add/remove instance variable --
	                   the shape edits and descendant re-parents must move together)

	 So `#ignored` rows must render disabled rather than invite a click that silently does
	 nothing, and `#dropsMethod` must not be described as 'un-tick what you want to keep' --
	 there, un-ticking is what throws it away."
	| kind |
	kind := aKind asSymbol.
	kind == #classRename ifTrue: [^#perChange].
	kind == #instVarRename ifTrue: [^#dropsMethod].
	^#ignored
]

{ #category : 'recording' }
GsRefactoringUndo class >> recordReverseRename: aKind className: cn from: fromName to: toName scopeKind: sk scopeDictName: sdn label: aLabel engine: engineName [
	"Unscoped; see the #classDictName: variant, which this delegates to. Kept so a caller that
	 has no dictionary to give still records what it always did (#396)."
	^self
		recordReverseRename: aKind className: cn from: fromName to: toName
		scopeKind: sk scopeDictName: sdn classDictName: nil label: aLabel engine: engineName
]

{ #category : 'recording' }
GsRefactoringUndo class >> recordReverseRename: aKind className: cn from: fromName to: toName scopeKind: sk scopeDictName: sdn classDictName: cd label: aLabel engine: engineName [
	"Record that a reversible operation was applied, so it can be reversed by re-applying the
	 opposite one. Named for its first use (renames); it now also records instance-variable
	 add/remove, whose opposite is the other operation of the same engine.

	 `cn` is the class to look the operation up on AFTERWARDS. For a rename, `fromName` is the
	 name in force now and `toName` the name to go back to. For an add/remove, `fromName` is the
	 instance-variable name and `toName` is unused. Answers 'ok', or 'unsupported' for a kind
	 this cannot reverse (recording nothing rather than recording something wrong).

	 The caller records this only once the forward apply has actually landed -- see the
	 client's rename flows, which check the apply result first."
	| kind op |
	kind := aKind asSymbol.
	(self reversibleKinds asIdentitySet includes: kind) ifFalse: [^'unsupported'].
	"Filled slot by slot rather than with a six-argument `Array with:...`: 3.6.2's Array class
	 does not implement past four (MessageNotUnderstood 2010), so the longer forms are a 3.7-only
	 convenience the matrix cannot use."
	op := Array new: 8.
	op at: 1 put: kind.
	op at: 2 put: cn asString.
	op at: 3 put: fromName asString.
	op at: 4 put: toName asString.
	op at: 5 put: (sk isNil ifTrue: [nil] ifFalse: [sk asSymbol]).
	op at: 6 put: (sdn isNil ifTrue: [nil] ifFalse: [sdn asString]).
	"Slot 7 is the HOME dictionary of `cn` -- distinct from slot 6, which is a rename's SCOPE.
	 Without it the reversal re-resolved `cn` by first-match and re-applied the opposite
	 operation to a same-named class in another dictionary (#396).

	 It is the SymbolDictionary OBJECT, resolved here, at record time. The client sends a
	 SymbolList index, and an index is only meaningful while the list keeps its order -- Jasper
	 lets the user insert, remove and reorder dictionaries (and undo those edits) between a
	 refactoring and its Undo, after which the index names a different dictionary and the
	 reversal reshapes a class the user never touched. SessionTemps holds objects, so the
	 reference can be pinned instead of re-derived. Slot 8 pins the class the same way: its
	 class history, the one object every version of it shares and no other class does, so undo
	 can tell 'the same class, re-versioned' from 'a different class of the same name'."
	op at: 7 put: (self dictionaryObjectFor: cd).
	op at: 8 put: (self lineageOfClassNamed: cn inDictionary: (op at: 7)).
	SessionTemps current
		at: self entryKey
		put: (self new
			setLabel: aLabel
			engine: engineName
			sequence: self nextSequence
			reverseOp: op).
	^'ok'
]

{ #category : 'recording' }
GsRefactoringUndo class >> dictionaryObjectFor: aDictRef [
	"The SymbolDictionary aDictRef names -- a SymbolList index, a dictionary name, an actual
	 SymbolDictionary, or nil for 'no dictionary was recorded'. Answers nil when it resolves to
	 nothing, which scopes exactly as an unrecorded dictionary does."
	| sl |
	aDictRef isNil ifTrue: [^nil].
	(aDictRef isKindOf: SymbolDictionary) ifTrue: [^aDictRef].
	sl := System myUserProfile symbolList.
	(aDictRef isKindOf: Integer) ifTrue: [
		^(aDictRef < 1 or: [aDictRef > sl size]) ifTrue: [nil] ifFalse: [sl at: aDictRef]].
	sl do: [:d |
		(d name notNil and: [d name asSymbol == aDictRef asSymbol]) ifTrue: [^d]].
	^nil
]

{ #category : 'recording' }
GsRefactoringUndo class >> lineageOfClassNamed: aName inDictionary: aDictOrNil [
	"The class history of the class aDictOrNil binds under aName, or nil when there is no such
	 class (or no dictionary was recorded). Recorded so undo can require that the name still
	 resolves to THAT class and not to a same-named replacement."
	| bound |
	aDictOrNil isNil ifTrue: [^nil].
	bound := aDictOrNil at: aName asSymbol ifAbsent: [nil].
	(bound isKindOf: Class) ifFalse: [^nil].
	^[bound classHistory] on: Error do: [:e | nil]
]

{ #category : 'constants' }
GsRefactoringUndo class >> pendingCaptureKey [
	"Where a BEFORE-the-apply class-history capture waits until the apply is known to have landed.
	 Separate from the entry key so a failed apply cannot leave a half-made entry behind."
	^#GsRefactoringUndoPendingCapture
]

{ #category : 'recording' }
GsRefactoringUndo class >> captureClassHistoryOf: aRootClassName [
	"Snapshot, BEFORE a class-reshaping apply, the classHistory index of the named class and every
	 descendant -- TOP-DOWN, which is the order the reversal must replay them in. Held pending
	 until commitHistoryRevert:engine:created: promotes it. Answers 'ok', or 'not a class' when the
	 name does not resolve (recording nothing rather than something wrong).

	 Unscoped; see #captureClassHistoryOf:inDictionary:."
	^self captureClassHistoryOf: aRootClassName inDictionary: nil
]

{ #category : 'recording' }
GsRefactoringUndo class >> captureClassHistoryOf: aRootClassName inDictionary: aDictName [
	"As #captureClassHistoryOf:, with the root resolved inside aDictName rather than by
	 first-match across the symbol list -- which captured, and later reverted, a same-named class
	 from another dictionary (#396).

	 Each entry records the dictionary of ITS OWN class, not the root's: a subtree can span
	 dictionaries, and the reversal has to put every class back where it actually lives. Slot 4
	 is its name, for display; slot 5 is the dictionary OBJECT, which is what the reversal
	 resolves through. Two dictionaries can share a name, and an index recorded now would name a
	 different dictionary once the user inserts, removes or reorders one (#396)."
	| env cls ordered plan |
	env := GsRefactoringEnvironment new.
	cls := env classNamed: aRootClassName inDictionaryNamed: aDictName.
	cls isNil ifTrue: [^'not a class'].
	ordered := OrderedCollection new.
	ordered add: cls.
	ordered addAll: (env descendantsOf: cls).
	plan := ordered collect: [:c | | entry home |
		home := env dictionaryDefiningClass: c.
		entry := Array new: 5.
		entry at: 1 put: c name asString.
		entry at: 2 put: (c classHistory indexOf: c).
		entry at: 3 put: c definition.
		entry at: 4 put: (home isNil
			ifTrue: [nil]
			ifFalse: [home name ifNil: [nil] ifNotNil: [:nm | nm asString]]).
		entry at: 5 put: home.
		entry].
	SessionTemps current at: self pendingCaptureKey put: plan asArray.
	^'ok'
]

{ #category : 'recording' }
GsRefactoringUndo class >> discardPendingCapture [
	"Throw away a capture whose apply did not land."
	SessionTemps current removeKey: self pendingCaptureKey ifAbsent: [].
	^'ok'
]

{ #category : 'recording' }
GsRefactoringUndo class >> commitHistoryRevert: aLabel engine: engineName created: createdNames [
	"Promote a pending capture into THE undo entry, now that the apply is known to have landed.
	 `createdNames` are classes the refactoring brought into existence, which have no earlier
	 version to revert to and are unbound instead. Answers 'ok', or 'nothing captured' when no
	 capture is pending -- so a caller that forgot to capture fails loudly rather than silently
	 recording an empty undo."
	| plan |
	plan := SessionTemps current at: self pendingCaptureKey ifAbsent: [nil].
	plan isNil ifTrue: [^'nothing captured'].
	SessionTemps current removeKey: self pendingCaptureKey ifAbsent: [].
	SessionTemps current
		at: self entryKey
		put: (self new
			setLabel: aLabel
			engine: engineName
			sequence: self nextSequence
			revertPlan: plan
			removePlan: ((createdNames ifNil: [#()]) collect: [:e | e asString]) asArray).
	^'ok'
]

{ #category : 'recording' }
GsRefactoringUndo class >> result: aJsonString withUndoRecorded: aBoolean [
	"Append an undoRecorded:<bool> field to an apply-result envelope. The engines build that
	 envelope as a string, so this splices the field in before the closing brace rather
	 than re-parsing it. A payload that is not shaped like an object is passed through
	 untouched -- the apply's own answer always matters more than this annotation."
	| s i |
	s := aJsonString.
	(s isNil or: [s isEmpty]) ifTrue: [^s].
	i := s size.
	[i > 0 and: [(s at: i) isSeparator]] whileTrue: [i := i - 1].
	(i > 0 and: [(s at: i) == $}]) ifFalse: [^s].
	^(s copyFrom: 1 to: i - 1), ',"undoRecorded":',
		(aBoolean ifTrue: ['true'] ifFalse: ['false']), '}'
]

{ #category : 'recording' }
GsRefactoringUndo class >> slotsTouchedIn: aChangeSet deselected: deselectedIds [
	"Every METHOD SLOT the about-to-be-applied changes touch, de-duplicated: an Array of
	 (dictionary, className, isMeta, selector). Answers nil -- meaning 'do not record an
	 undo' -- when any applying change is not a method change (see the class comment).

	 A #methodRename touches TWO slots on the same class: the old selector (removed) and
	 the new one (compiled), so both are snapshotted.

	 Ids are compared as Symbols: a deselected id arrives as a string literal, which on
	 3.6.x is a Unicode string, and comparing it to the byte-string change id would raise
	 (the 3.6.2 Unicode-comparison trap). asSymbol canonicalises both."
	| ids kinds slots seen |
	ids := (deselectedIds collect: [:e | e asSymbol]) asIdentitySet.
	kinds := self methodKinds asIdentitySet.
	slots := OrderedCollection new.
	seen := Set new.
	aChangeSet changes do: [:change |
		(ids includes: change id asSymbol) ifFalse: [
			(kinds includes: change kind asSymbol) ifFalse: [^nil].
			self add: change selector forChange: change to: slots seen: seen.
			change newSelector isNil ifFalse: [
				self add: change newSelector forChange: change to: slots seen: seen]]].
	^slots asArray
]

{ #category : 'recording' }
GsRefactoringUndo class >> add: aSelector forChange: aChange to: slots seen: seen [
	"Add the (dictionary, class, side, selector) slot aChange addresses under aSelector, unless an
	 identical slot is already in the list.

	 The dictionary is part of the key because a class name does not identify a class: a
	 whole-system change set can touch the same selector on a same-named class in each of two
	 dictionaries, and keyed by `Class>>selector` alone the second slot was dropped -- the undo
	 then restored one class and reported success for both (#396).

	 The slot carries the dictionary OBJECT the change pinned, and the key its oop, not its name.
	 Two dictionaries can share a name, so a slot that kept only the name snapshotted the FIRST
	 one's class, saw no change, and recorded an undo that undid nothing."
	| meta dict key |
	aSelector isNil ifTrue: [^self].
	meta := aChange isMeta == true.
	dict := aChange dict.
	key := ((dict isKindOf: SymbolDictionary) ifTrue: [dict asOop] ifFalse: [dict]) printString,
		' ', aChange className asString,
		(meta ifTrue: [' class>>'] ifFalse: ['>>']), aSelector asString.
	(seen includes: key) ifTrue: [^self].
	seen add: key.
	slots add: (Array
		with: dict
		with: aChange className asString
		with: meta
		with: aSelector asString)
]

{ #category : 'recording' }
GsRefactoringUndo class >> snapshot: slots [
	"The LIVE state of each slot right now: an Array, parallel to slots, of
	 (slot, exists, source, category). A class that cannot be resolved -- or a selector
	 the class does not implement -- reads as 'does not exist', which is exactly what the
	 diff needs."
	| env |
	env := GsRefactoringEnvironment new.
	^slots collect: [:slot | | cls target m |
		cls := env classNamed: (slot at: 2) inDictionaryNamed: (slot at: 1).
		target := cls isNil
			ifTrue: [nil]
			ifFalse: [(slot at: 3) ifTrue: [cls class] ifFalse: [cls]].
		m := target isNil
			ifTrue: [nil]
			ifFalse: [target compiledMethodAt: (slot at: 4) asSymbol environmentId: 0 otherwise: nil].
		Array
			with: slot
			with: m notNil
			with: (m isNil ifTrue: [nil] ifFalse: [m sourceString])
			with: (m isNil
				ifTrue: [nil]
				ifFalse: [(target categoryOfSelector: (slot at: 4) asSymbol environmentId: 0)
					ifNotNil: [:c | c asString]])]
]

{ #category : 'recording' }
GsRefactoringUndo class >> entryFrom: beforeStates to: afterStates label: aLabel engine: engineName [
	"The inverse change set for what actually changed between the two snapshots, wrapped
	 in an entry -- or nil when nothing changed (every staged change failed, or the apply
	 was a no-op), in which case there is nothing to offer an undo for.

	 Three ordered passes, so an undo restores before it deletes:
	   1. methods that EXISTED and are now GONE       -> #methodAdd  (put them back)
	   2. methods that exist BOTH sides but differ    -> #methodRecompile (old source)
	   3. methods that did NOT exist and now DO       -> #methodRemove (take them away)"
	| cs |
	cs := GsRefactoringChangeSet new.
	1 to: beforeStates size do: [:i | | b a |
		b := beforeStates at: i.
		a := afterStates at: i.
		((b at: 2) and: [(a at: 2) not])
			ifTrue: [self stageRestore: b in: cs]].
	1 to: beforeStates size do: [:i | | b a |
		b := beforeStates at: i.
		a := afterStates at: i.
		((b at: 2) and: [a at: 2])
			ifTrue: [(self source: (b at: 3) matches: (a at: 3))
				ifFalse: [self stageRecompile: b over: a in: cs]]].
	1 to: beforeStates size do: [:i | | b a |
		b := beforeStates at: i.
		a := afterStates at: i.
		((b at: 2) not and: [a at: 2])
			ifTrue: [self stageRemove: a in: cs]].
	cs isEmpty ifTrue: [^nil].
	^self new setLabel: aLabel engine: engineName sequence: self nextSequence changeSet: cs
]

{ #category : 'recording' }
GsRefactoringUndo class >> stageRestore: aState in: aChangeSet [
	"Put back a method the refactoring removed. oldSource is nil (it is not there now), so
	 the client's diff renders it as an all-added method -- which is what undoing it does."
	| slot |
	slot := aState at: 1.
	aChangeSet
		addMethodAddInDictionary: (slot at: 1)
		className: (slot at: 2)
		isMeta: (slot at: 3)
		selector: (slot at: 4)
		category: (aState at: 4)
		newSource: (aState at: 3)
]

{ #category : 'recording' }
GsRefactoringUndo class >> stageRecompile: beforeState over: afterState in: aChangeSet [
	"Recompile a method the refactoring rewrote, back to its earlier source and category.
	 oldSource is what the refactoring LEFT (so the diff reads forward: what is there now
	 -> what undoing restores)."
	| slot |
	slot := beforeState at: 1.
	aChangeSet
		addMethodRecompileInDictionary: (slot at: 1)
		className: (slot at: 2)
		isMeta: (slot at: 3)
		selector: (slot at: 4)
		category: (beforeState at: 4)
		oldSource: (afterState at: 3)
		newSource: (beforeState at: 3)
]

{ #category : 'recording' }
GsRefactoringUndo class >> stageRemove: afterState in: aChangeSet [
	"Remove a method the refactoring created. oldSource is what it created, so the diff
	 renders it as an all-removed method."
	| slot |
	slot := afterState at: 1.
	aChangeSet
		addMethodRemoveInDictionary: (slot at: 1)
		className: (slot at: 2)
		isMeta: (slot at: 3)
		selector: (slot at: 4)
		category: (afterState at: 4)
		oldSource: (afterState at: 3)
]

{ #category : 'comparing' }
GsRefactoringUndo class >> source: a matches: b [
	"Whether two method sources are the same text, comparing CHARACTER BY CHARACTER
	 (a GemStone Character is unique per code point, so == is exact). Written this way
	 rather than as `a = b` deliberately: on 3.6.x comparing a byte String against a
	 Unicode-promoted one raises (error 2718) instead of answering false, and a source
	 read back from a recompiled method is not guaranteed to be the same String class as
	 the one read before it."
	(a isNil or: [b isNil]) ifTrue: [^a isNil and: [b isNil]].
	a size = b size ifFalse: [^false].
	1 to: a size do: [:i | ((a at: i) == (b at: i)) ifFalse: [^false]].
	^true
]

{ #category : 'paginated preview' }
GsRefactoringUndo class >> startPreviewToken: token maxBytes: maxBytes [
	"Start a preview of the recorded undo, in exactly the envelope shape every forward
	 refactoring's preview uses (so the client parses and renders it the same way), plus
	 `label` / `engine` naming what is being undone. Re-checks each change against the
	 stone first, so drift is visible before anything is undone. Nothing is compiled."
	| undo |
	undo := self currentEntry.
	undo isNil ifTrue: [
		^'{"error":"There is no refactoring to undo in this session.",' ,
		  '"token":"","label":"","engine":"","total":0,' ,
		  '"page":{"changes":[],"nextOffset":0,"done":true}}'].
	"A recorded reversal that can no longer run refuses HERE, with the reason, rather than
	 opening a panel over an empty change set."
	undo reverseUnavailableReason ifNotNil: [:why |
		^'{"error":', (GsRefactoringJson jsonQuote: why),
		  ',"token":"","label":', (GsRefactoringJson jsonQuote: undo label),
		  ',"engine":"","mechanism":', (GsRefactoringJson jsonQuote: undo mechanism asString),
		  ',"deselection":', (GsRefactoringJson jsonQuote: undo deselection asString),
		  ',"dropCount":0',
		  ',"total":0,"page":{"changes":[],"nextOffset":0,"done":true}}'].
	undo refreshWarnings.
	SessionTemps current at: token asSymbol put: undo.
	^'{"token":', (GsRefactoringJson jsonQuote: token asString),
	  ',"label":', (GsRefactoringJson jsonQuote: undo label),
	  ',"engine":', (GsRefactoringJson jsonQuote: undo engineName),
	  ',"mechanism":', (GsRefactoringJson jsonQuote: undo mechanism asString),
	  ',"reverseKind":', (undo reverseKind
		ifNil: ['null']
		ifNotNil: [:k | GsRefactoringJson jsonQuote: k asString]),
	  ',"deselection":', (GsRefactoringJson jsonQuote: undo deselection asString),
	  ',"dropCount":', (undo mechanism == #historyRevert
		ifTrue: [undo totalDiscardedCount printString]
		ifFalse: [undo mirrorDropCount printString]),
	  ',"sequence":', undo sequence printString,
	  ',"drifted":', undo driftedCount printString,
	  ',"total":', undo size printString,
	  ',"page":', (undo pageJsonFrom: 1 maxBytes: maxBytes), '}'
]

{ #category : 'paginated preview' }
GsRefactoringUndo class >> pageForToken: token from: startIndex maxBytes: maxBytes [
	"A page from a started undo preview, by token."
	^(SessionTemps current at: token asSymbol ifAbsent: [nil])
		ifNil: ['{"error":"preview session expired","changes":[],"nextOffset":0,"done":true}']
		ifNotNil: [:undo | undo pageJsonFrom: startIndex maxBytes: maxBytes]
]

{ #category : 'applying' }
GsRefactoringUndo class >> applyForToken: token deselected: deselectedIds [
	"Apply a started undo preview (by token), skipping deselectedIds. No commit."
	^(SessionTemps current at: token asSymbol ifAbsent: [nil])
		ifNil: ['{"applied":0,"failed":[],"error":"preview session expired"}']
		ifNotNil: [:undo | undo applyDeselected: deselectedIds]
]

{ #category : 'paginated preview' }
GsRefactoringUndo class >> clearToken: token [
	"Drop a finished undo preview from SessionTemps. The recorded ENTRY is untouched --
	 closing the preview must not throw the undo away."
	SessionTemps current removeKey: token asSymbol ifAbsent: [].
	^'ok'
]

{ #category : 'accessing' }
GsRefactoringUndo >> changeSet [
	"The INVERSE change set: applying it puts the refactoring back."
	^changeSet
]

{ #category : 'accessing' }
GsRefactoringUndo >> engineName [
	^engineName ifNil: ['']
]

{ #category : 'accessing' }
GsRefactoringUndo >> label [
	"What the refactoring that is being undone called itself, supplied by the client at
	 apply time (it is the side that knows -- e.g. 'Rename #total to #sum')."
	^label ifNil: ['the last refactoring']
]

{ #category : 'accessing' }
GsRefactoringUndo >> sequence [
	^sequence ifNil: [0]
]

{ #category : 'accessing' }
GsRefactoringUndo >> size [
	"How many changes the reversal would apply. For a #mirror that means building the
	 reverse rename, which is why callers that only want a cheap yes/no ask `mechanism`."
	revertPlan isNil ifFalse: [^self revertChangeSet size].
	^reverseOp isNil ifTrue: [changeSet size] ifFalse: [self reverseChangeSet size]
]

{ #category : 'accessing' }
GsRefactoringUndo >> mechanism [
	"See the class comment: #changeSet, #mirror, or #historyRevert."
	revertPlan isNil ifFalse: [^#historyRevert].
	^reverseOp isNil ifTrue: [#changeSet] ifFalse: [#mirror]
]

{ #category : 'accessing' }
GsRefactoringUndo >> revertPlan [
	"Array of (className, historyIndex, definitionAtCaptureTime), TOP-DOWN. nil unless this is a
	 #historyRevert entry."
	^revertPlan
]

{ #category : 'accessing' }
GsRefactoringUndo >> removePlan [
	"Names of classes the refactoring created, to be unbound by the reversal."
	^removePlan ifNil: [#()]
]

{ #category : 'history revert' }
GsRefactoringUndo >> discardedMethodsFor: aClassName atIndex: anIndex inDictionary: aDictName [
	"The methods reverting aClassName to version anIndex would DISCARD: those the class has NOW
	 that the target version either lacks, or holds different source for. This is what makes the
	 reversal a return to the PRE-REFACTORING STATE rather than a merge, and naming them is the
	 difference between the user choosing that and discovering it afterwards. Answers an Array of
	 'Foo>>bar' / 'Foo class>>bar' strings, both sides."
	| env cls hist target out |
	env := GsRefactoringEnvironment new.
	cls := env classNamed: aClassName inDictionaryNamed: aDictName.
	cls isNil ifTrue: [^Array new].
	hist := cls classHistory.
	(anIndex < 1 or: [anIndex > hist size]) ifTrue: [^Array new].
	target := hist at: anIndex.
	target == cls ifTrue: [^Array new].
	out := OrderedCollection new.
	(Array with: false with: true) do: [:meta | | now then |
		now := meta ifTrue: [cls class] ifFalse: [cls].
		then := meta ifTrue: [target class] ifFalse: [target].
		now selectors do: [:sel | | mNow mThen |
			mNow := now compiledMethodAt: sel environmentId: 0 otherwise: nil.
			mThen := then compiledMethodAt: sel environmentId: 0 otherwise: nil.
			(mNow notNil and: [mThen isNil
				or: [(GsRefactoringUndo source: mNow sourceString matches: mThen sourceString) not]])
				ifTrue: [out add: aClassName, (meta ifTrue: [' class>>'] ifFalse: ['>>']), sel asString]]].
	^out asArray
]

{ #category : 'private' }
GsRefactoringUndo >> commaList: aCollection [
	"aCollection joined with commas, capped so one warning cannot swamp the preview row."
	| shown ws |
	shown := aCollection size > 8 ifTrue: [aCollection copyFrom: 1 to: 8] ifFalse: [aCollection].
	ws := WriteStream on: String new.
	shown keysAndValuesDo: [:i :e |
		i = 1 ifFalse: [ws nextPutAll: ', '].
		ws nextPutAll: e asString].
	aCollection size > shown size ifTrue: [
		ws nextPutAll: ' (and '; nextPutAll: (aCollection size - shown size) printString;
		   nextPutAll: ' more)'].
	^ws contents
]

{ #category : 'history revert' }
GsRefactoringUndo >> dictRefForEntry: anEntry [
	"How to address a revert-plan entry's dictionary in a lookup: its CURRENT SymbolList index,
	 found from the dictionary object the capture pinned -- 0 when that dictionary is no longer on
	 the list, which resolves to no class and is reported rather than redirected. A plan recorded
	 before the object was pinned has only the name (slot 4), or nothing, and scopes as it did."
	| home sl |
	home := anEntry size >= 5 ifTrue: [anEntry at: 5] ifFalse: [nil].
	home isNil ifTrue: [^anEntry size >= 4 ifTrue: [anEntry at: 4] ifFalse: [nil]].
	sl := System myUserProfile symbolList.
	1 to: sl size do: [:i | (sl at: i) == home ifTrue: [^i]].
	^0
]

{ #category : 'history revert' }
GsRefactoringUndo >> createdClassesDictionary [
	"The dictionary the refactoring filed the classes it CREATED in -- its anchor's, the revert
	 plan's root -- as the SymbolDictionary the capture pinned, or nil when none was recorded.
	 Every caller today files a created class next to its anchor (none passes a dictionary of its
	 own), so the root's dictionary is the created classes' dictionary."
	| root |
	(revertPlan isNil or: [revertPlan isEmpty]) ifTrue: [^nil].
	root := revertPlan first.
	^root size >= 5 ifTrue: [root at: 5] ifFalse: [nil]
]

{ #category : 'history revert' }
GsRefactoringUndo >> createdClassesDictionaryName [
	"The created classes' dictionary by name, for a plan recorded before the object was pinned."
	(revertPlan isNil or: [revertPlan isEmpty or: [revertPlan first size < 4]]) ifTrue: [^nil].
	^revertPlan first at: 4
]

{ #category : 'history revert' }
GsRefactoringUndo >> revertChangeSet [
	"A synthetic change set describing the reversal, so it previews through the same panel as
	 everything else: one #classDefinitionEdit per class to revert -- a real definition diff, what
	 it is now on the left and what reverting restores on the right -- carrying a warning naming
	 the methods that revert would discard; then one #classRemove per class the refactoring
	 created. Built fresh each time, so the diff and the warnings describe the stone as it is now."
	| env cs |
	env := GsRefactoringEnvironment new.
	cs := GsRefactoringChangeSet new.
	revertPlan do: [:entry | | cls hist target discarded change entryDict |
		entryDict := self dictRefForEntry: entry.
		cls := env classNamed: (entry at: 1) inDictionaryNamed: entryDict.
		cls isNil ifFalse: [
			hist := cls classHistory.
			target := ((entry at: 2) between: 1 and: hist size)
				ifTrue: [hist at: (entry at: 2)]
				ifFalse: [nil].
			change := cs
				addClassDefinitionEditInDictionary: (entry size >= 4 ifTrue: [entry at: 4] ifFalse: [nil])
				className: (entry at: 1)
				oldSource: cls definition
				newSource: (target isNil ifTrue: [entry at: 3] ifFalse: [target definition]).
			discarded := self discardedMethodsFor: (entry at: 1) atIndex: (entry at: 2) inDictionary: entryDict.
			discarded isEmpty ifFalse: [
				change setWarning: 'Returning ', (entry at: 1),
					' to its pre-refactoring state DISCARDS ', discarded size printString,
					' method', (discarded size = 1 ifTrue: [''] ifFalse: ['s']),
					' written since: ', (self commaList: discarded)]]].
	"A created class is unbound from the dictionary the refactoring filed it in, which is the
	 dictionary its anchor lives in -- the revert plan's root. Scoping by that rather than by
	 first-match keeps the unbind off a same-named class elsewhere on the symbol list (#396)."
	self removePlan do: [:name | | cls home |
		home := self createdClassesDictionary.
		cls := home isNil
			ifTrue: [env classNamed: name inDictionaryNamed: self createdClassesDictionaryName]
			ifFalse: [home at: name asSymbol ifAbsent: [nil]].
		(cls isKindOf: Class) ifTrue: [
			cs
				addClassRemoveInDictionary: self createdClassesDictionaryName
				className: name
				oldSource: cls definition]].
	^cs
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> describeClass: aClass [
	"`Shadowed in DictionaryA` -- a class named together with the dictionary it actually lives in,
	 for the text of a decline.

	 A decline that names only the class cannot be checked against what the user meant: when the
	 name is shadowed there are two classes it could be about, and WHICH ONE the reversal resolved
	 is the whole question (#396). Naming it turns 'Shadowed no longer declares abc' -- which reads
	 as a bug in the undo -- into 'Shadowed in DictionaryA no longer declares abc', which says
	 plainly that the reversal is looking at the wrong class and why."
	| dict |
	aClass isNil ifTrue: [^'the class'].
	dict := GsRefactoringEnvironment new dictionaryDefiningClass: aClass.
	^dict isNil
		ifTrue: [aClass name asString, ' (in no dictionary)']
		ifFalse: [aClass name asString, ' in ',
			(dict name isNil ifTrue: ['an unnamed dictionary'] ifFalse: [dict name asString])]
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseOpClassDict [
	"The SymbolDictionary recorded as the home of the reverse operation's class, or nil. An op
	 recorded before #396 has six slots and no dictionary; nil scopes exactly as it did then.
	 An op recorded by an older build of this fix may hold an index or a name instead, so those
	 are still resolved rather than rejected."
	| raw |
	reverseOp isNil ifTrue: [^nil].
	raw := reverseOp size >= 7 ifTrue: [reverseOp at: 7] ifFalse: [nil].
	raw isNil ifTrue: [^nil].
	(raw isKindOf: SymbolDictionary) ifTrue: [^raw].
	^GsRefactoringUndo dictionaryObjectFor: raw
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseOpClassLineage [
	"The class history pinned for the reverse operation's class, or nil when none was recorded."
	reverseOp isNil ifTrue: [^nil].
	^reverseOp size >= 8 ifTrue: [reverseOp at: 8] ifFalse: [nil]
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseOpClass [
	"The class the reversal acts on, resolved through the dictionary pinned at record time.

	 Three things have to still hold, and none of them is checked by resolving a name:
	 1. the recorded dictionary is still on the symbol list -- the user can remove one;
	 2. it still binds a class under the recorded name;
	 3. that class is still the SAME class, by class history -- renaming a class away and
	    creating a fresh one under the old name leaves the name bound and the lineage changed.
	 A miss answers nil, and the caller declines with a reason rather than reshaping whatever
	 the name happens to reach (#396)."
	| dict bound recorded |
	reverseOp isNil ifTrue: [^nil].
	dict := self reverseOpClassDict.
	dict isNil ifTrue: [^GsRefactoringEnvironment new classNamed: (reverseOp at: 2)].
	(System myUserProfile symbolList includesIdentical: dict) ifFalse: [^nil].
	bound := dict at: (reverseOp at: 2) asSymbol ifAbsent: [nil].
	(bound isKindOf: Class) ifFalse: [^nil].
	recorded := self reverseOpClassLineage.
	recorded isNil ifTrue: [^bound].
	^([bound classHistory] on: Error do: [:e | nil]) == recorded
		ifTrue: [bound]
		ifFalse: [nil]
]

{ #category : 'history revert' }
GsRefactoringUndo >> totalDiscardedCount [
	"How many methods the whole reversal would discard, across every class it reverts."
	| n |
	revertPlan isNil ifTrue: [^0].
	n := 0.
	revertPlan do: [:entry |
		n := n + (self
			discardedMethodsFor: (entry at: 1)
			atIndex: (entry at: 2)
			inDictionary: (self dictRefForEntry: entry)) size].
	^n
]

{ #category : 'history revert' }
GsRefactoringUndo >> applyHistoryRevert [
	"Revert every planned class TOP-DOWN, then unbind the classes the refactoring created.

	 Top-down is not a preference: GsClassHistory re-versions each subclass onto its parent's
	 restored version, so a child reverted BEFORE its parent would be re-parented onto a version
	 the parent is about to supersede. The capture recorded that order; replay it as recorded."
	| env applied failures |
	applied := 0.
	failures := OrderedCollection new.
	revertPlan do: [:entry |
		[| answer |
		 "Scoped to the dictionary the capture pinned for THIS class. Reverting by name alone
		  rewrote whichever same-named class the symbol list reached first, and a dictionary
		  NAME reaches the first of two same-named dictionaries (#396)."
		 answer := GsClassHistory
			revertClassNamed: (entry at: 1)
			toIndex: (entry at: 2)
			inDictionary: (self dictRefForEntry: entry).
		 (answer indexOfSubCollection: '"reverted":true') > 0
			ifTrue: [applied := applied + 1]
			ifFalse: [
				"'already current' means that class never moved -- nothing to do, not a failure."
				(answer indexOfSubCollection: 'already current') > 0
					ifFalse: [failures add: (Array with: (entry at: 1) with: (entry at: 1) with: answer)]]]
			on: Error do: [:e |
				failures add: (Array with: (entry at: 1) with: (entry at: 1) with: e messageText)]].
	env := GsRefactoringEnvironment new.
	"Unbind the created class from the ONE dictionary the refactoring filed it in -- the
	 dictionary its anchor lives in, which is the revert plan's root. Sweeping every dictionary
	 that binds the name unbinds unrelated same-named classes too, and so does every dictionary
	 that merely shares the recorded dictionary's NAME (#396)."
	self removePlan do: [:name | | home homeName |
		home := self createdClassesDictionary.
		homeName := self createdClassesDictionaryName.
		[| removed target |
		 removed := false.
		 target := home notNil
			ifTrue: [Array with: home]
			ifFalse: [homeName isNil
				ifTrue: [env dictionariesDefiningClassNamed: name]
				ifFalse: [(env symbolList select: [:d |
					d name notNil and: [d name asSymbol == homeName asSymbol]])]].
		 target do: [:d |
			(d removeKey: name asSymbol ifAbsent: [nil]) isNil ifFalse: [removed := true]].
		 removed ifTrue: [applied := applied + 1]]
			on: Error do: [:e |
				failures add: (Array with: name with: name with: e messageText)]].
	^'{"applied":', applied printString, ',"failed":[',
	  ((failures collect: [:f |
		'{"id":', (GsRefactoringJson jsonQuote: (f at: 1) asString),
		',"label":', (GsRefactoringJson jsonQuote: (f at: 2) asString),
		',"error":', (GsRefactoringJson jsonQuote: ((f at: 3) ifNil: ['unknown error']) asString), '}'])
			inject: '' into: [:acc :s | acc isEmpty ifTrue: [s] ifFalse: [acc, ',', s]]),
	  ']}'
]

{ #category : 'private' }
GsRefactoringUndo >> setLabel: aLabel engine: anEngineName sequence: aSequence revertPlan: aPlan removePlan: aRemoveList [
	label := aLabel isNil ifTrue: [nil] ifFalse: [aLabel asString].
	engineName := anEngineName isNil ifTrue: [nil] ifFalse: [anEngineName asString].
	sequence := aSequence.
	revertPlan := aPlan.
	removePlan := aRemoveList
]

{ #category : 'accessing' }
GsRefactoringUndo >> reverseKind [
	"Which operation is being mirrored, or nil for a change-set entry. The client picks its
	 caveat wording from this -- the honest caveat differs per kind."
	^reverseOp isNil ifTrue: [nil] ifFalse: [reverseOp at: 1]
]

{ #category : 'accessing' }
GsRefactoringUndo >> deselection [
	"See GsRefactoringUndo class>>deselectionFor:. A change-set entry is always #perChange."
	"A #historyRevert is all-or-nothing: the classes are reverted top-down and each child is
	 re-versioned onto its restored parent, so leaving one out would strand the rest."
	revertPlan isNil ifFalse: [^#ignored].
	^reverseOp isNil
		ifTrue: [#perChange]
		ifFalse: [GsRefactoringUndo deselectionFor: (reverseOp at: 1)]
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> mirrorDropCount [
	"How many methods the reversal is predicted to DELETE, for the one kind that can: reversing
	 an instance-variable ADD means REMOVING that variable, and any method written since that
	 uses it cannot be recompiled and is dropped. Answers 0 for every other kind. Surfaced so
	 the client can say the number before the user commits to it."
	| ref |
	self reverseKind == #instVarAdd ifFalse: [^0].
	ref := self reverseRefactoring.
	^(ref notNil and: [ref respondsTo: #willNotRecompileSelectorCount])
		ifTrue: [ref willNotRecompileSelectorCount]
		ifFalse: [0]
]

{ #category : 'accessing' }
GsRefactoringUndo >> reverseOp [
	"(kind, className, fromName, toName, scopeKind, scopeDictName), or nil for a change-set
	 entry."
	^reverseOp
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseRefactoring [
	"The rename refactoring that undoes the recorded one, built ONCE and cached: the preview
	 and the apply must run against the SAME object, or the apply would re-derive a change set
	 from a stone the preview has already described (and the change ids the client deselected
	 would not match). Answers nil when the class can no longer be resolved."
	| cls kind |
	reverseRef isNil ifFalse: [^reverseRef].
	reverseOp isNil ifTrue: [^nil].
	cls := self reverseOpClass.
	cls isNil ifTrue: [^nil].
	kind := reverseOp at: 1.
	kind == #classRename ifTrue: [
		reverseRef := (reverseOp at: 5) == #dictionary
			ifTrue: [GsRenameClassRefactoring
				class: cls renameTo: (reverseOp at: 4) dictionaryScope: (reverseOp at: 6)]
			ifFalse: [GsRenameClassRefactoring
				class: cls renameTo: (reverseOp at: 4)
				scope: ((reverseOp at: 5) ifNil: [#wholeSystem])]].
	kind == #instVarRename ifTrue: [
		reverseRef := GsRenameInstanceVariableRefactoring
			class: cls renameInstVar: (reverseOp at: 3) to: (reverseOp at: 4)].
	kind == #classVarRename ifTrue: [
		reverseRef := GsRenameClassVariableRefactoring
			class: cls renameClassVar: (reverseOp at: 3) to: (reverseOp at: 4)].
	"An add and a remove are each other's opposite, performed by the same engine."
	kind == #instVarAdd ifTrue: [
		reverseRef := GsInstVarRefactoring class: cls removeInstVars: self reverseInstVarNames].
	kind == #instVarRemove ifTrue: [
		reverseRef := GsInstVarRefactoring class: cls addInstVars: self reverseInstVarNames].
	^reverseRef
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseInstVarNames [
	"The instance variables an add or remove acted on. Several are recorded space-separated in the
	 one name slot; an instance-variable name cannot contain a space."
	^((reverseOp at: 3) subStrings: ' ') reject: [:n | n isEmpty]
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseChangeSet [
	"The change set the reversal would apply -- the reverse rename's own -- or an empty one
	 when the reversal cannot be built (the class is gone)."
	^self reverseRefactoring
		ifNil: [GsRefactoringChangeSet new]
		ifNotNil: [:ref | ref changeSet]
]

{ #category : 'reverse rename' }
GsRefactoringUndo >> reverseUnavailableReason [
	"Why the recorded reversal cannot run, or nil when it can. Answered BEFORE a preview so the
	 client refuses with a reason instead of opening a panel over a reversal that would fail.

	 The COLLISION check here is load-bearing, not belt-and-braces. The rename engines
	 deliberately do NOT enforce `newNameCollision` while building a change set -- the forward
	 flow's preview panel surfaces it and the CLIENT refuses (see
	 GsRenameClassRefactoring>>newNameCollision: 'the apply would fail'). A reversal is driven
	 from here, not from that panel, so without this check the guard would simply be absent and
	 the reversal would fail partway through instead of declining. Reachable in practice: rename
	 A to B, then create something new called A, then try to reverse."
	| env cls ref |
	revertPlan isNil ifFalse: [
		env := GsRefactoringEnvironment new.
		"Through dictRefForEntry:, which is what the REVERSAL uses. This asked by dictionary NAME
		 while the revert asks the dictionary the capture pinned, so the gate and the work could
		 disagree about which class they meant -- both ways round. With two dictionaries of one
		 name and the class in the second, the name found the first, saw nothing, and refused an
		 undo that would have worked; with the pinned dictionary gone and a twin still binding
		 that name, the name found the twin's class, let the undo through, and every entry then
		 failed on apply. A gate has to ask the question the work will ask."
		(revertPlan anySatisfy: [:e |
			(env classNamed: (e at: 1)
				inDictionaryNamed: (self dictRefForEntry: e)) notNil]) ifFalse: [
			^'None of the classes this refactoring reshaped still exist, so it cannot be reversed.'].
		^nil].
	reverseOp isNil ifTrue: [^nil].
	env := GsRefactoringEnvironment new.
	cls := self reverseOpClass.
	cls isNil ifTrue: [
		^'Class ', (reverseOp at: 2), ' no longer exists, so the rename cannot be reversed.'].
	"An instance-variable rename has no collision check of its own, so make the one that matters
	 here explicitly: the name we would rename back TO must not already be declared."
	(reverseOp at: 1) == #instVarRename ifTrue: [
		((env ownInstVarNamesOf: cls) includes: (reverseOp at: 4)) ifTrue: [
			^'Cannot rename back: ', (self describeClass: cls), ' already declares an instance variable named ',
			  (reverseOp at: 4), '.']].
	"Reversing an ADD means removing the variable -- pointless, and misleading to offer, if it is
	 no longer there. Reversing a REMOVE means adding it back, which duplicates it if something
	 has re-declared the name (the class-creation primitive rejects that mid-apply, error 2271)."
	(reverseOp at: 1) == #instVarAdd ifTrue: [
		self reverseInstVarNames do: [:n |
			((env ownInstVarNamesOf: cls) includes: n) ifFalse: [
				^(self describeClass: cls), ' no longer declares an instance variable named ', n,
				  ', so there is nothing to take back out.']]].
	(reverseOp at: 1) == #instVarRemove ifTrue: [
		self reverseInstVarNames do: [:n |
			((env ownInstVarNamesOf: cls) includes: n) ifTrue: [
				^(self describeClass: cls), ' already declares an instance variable named ', n,
				  ' again, so it cannot be added back.']]].
	ref := self reverseRefactoring.
	ref isNil ifTrue: [
		^'The reversal of this rename can no longer be built.'].
	((ref respondsTo: #newNameCollision) and: [ref newNameCollision notNil]) ifTrue: [
		^'Cannot rename back: ', ref newNameCollision, '.'].
	self reverseChangeSet isEmpty ifTrue: [
		^'Nothing to reverse: ', (reverseOp at: 3), ' is no longer named that.'].
	^nil
]

{ #category : 'accessing' }
GsRefactoringUndo >> statusJson [
	"`mechanism` lets the client word the offer honestly without a second round trip: a
	 #mirror is a reversal, not a rollback."
	^'{"available":true,"label":', (GsRefactoringJson jsonQuote: self label),
	  ',"engine":', (GsRefactoringJson jsonQuote: self engineName),
	  ',"mechanism":', (GsRefactoringJson jsonQuote: self mechanism asString),
	  ',"reverseKind":', (self reverseKind
		ifNil: ['null']
		ifNotNil: [:k | GsRefactoringJson jsonQuote: k asString]),
	  ',"sequence":', self sequence printString,
	  ',"total":', self size printString, '}'
]

{ #category : 'drift' }
GsRefactoringUndo >> refreshWarnings [
	"Re-read the stone and warn, per change, where undoing is not a clean reversal:
	 the method was edited after the refactoring (undoing discards those edits), or it is
	 already in the state the undo would put it in (undoing it changes nothing). Warnings
	 render on the existing per-change preview rows, so the user deselects what to keep."
	| env |
	"A #mirror has no per-change drift to report: its change set is derived from the stone
	 as it is RIGHT NOW, by the same engine that would apply it, so every row is current by
	 construction. Its one caveat is not per-change (it is 'this renames again rather than
	 rolling back') and the client states it once, above the list."
	"A #historyRevert builds its warnings as it builds its synthetic change set, from the stone as
	 it is now, so there is nothing to refresh here either."
	revertPlan isNil ifFalse: [^self].
	reverseOp isNil ifFalse: [^self].
	env := GsRefactoringEnvironment new.
	changeSet changes do: [:change |
		change setWarning: (self warningFor: change in: env)]
]

{ #category : 'drift' }
GsRefactoringUndo >> warningFor: aChange in: env [
	"The drift warning for one inverse change, or nil when undoing it is clean."
	| cls target live |
	cls := env classForChange: aChange.
	cls isNil ifTrue: [^'Class ', aChange className asString, ' no longer exists; this cannot be undone.'].
	target := aChange isMeta == true ifTrue: [cls class] ifFalse: [cls].
	live := target compiledMethodAt: aChange selector asSymbol environmentId: 0 otherwise: nil.
	aChange kind == #methodAdd ifTrue: [
		live isNil ifTrue: [^nil].
		^(GsRefactoringUndo source: live sourceString matches: aChange newSource)
			ifTrue: ['Already back to its pre-refactoring source; undoing it changes nothing.']
			ifFalse: ['A method of this name exists again; undoing REPLACES it with the pre-refactoring source.']].
	aChange kind == #methodRemove ifTrue: [
		live isNil ifTrue: [^'Already gone; undoing it changes nothing.'].
		^(GsRefactoringUndo source: live sourceString matches: aChange oldSource)
			ifTrue: [nil]
			ifFalse: ['Edited since the refactoring; undoing DELETES the method, edits and all.']].
	"#methodRecompile"
	live isNil ifTrue: [^'Removed since the refactoring; undoing it compiles the method back.'].
	(GsRefactoringUndo source: live sourceString matches: aChange oldSource) ifTrue: [^nil].
	^(GsRefactoringUndo source: live sourceString matches: aChange newSource)
		ifTrue: ['Already back to its pre-refactoring source; undoing it changes nothing.']
		ifFalse: ['Edited since the refactoring; undoing DISCARDS those edits.']
]

{ #category : 'drift' }
GsRefactoringUndo >> driftedCount [
	"How many changes currently carry a warning. Summarised at the top of the preview so
	 the user is told BEFORE scrolling that the undo is not a clean reversal."
	"A #historyRevert's per-row warnings are exactly the 'this discards N methods' notices, which
	 the user most needs counted -- so they are reported, unlike a #mirror's (which has none)."
	revertPlan isNil ifFalse: [
		^(self revertChangeSet changes select: [:c | c warning notNil]) size].
	reverseOp isNil ifFalse: [^0].
	^(changeSet changes select: [:c | c warning notNil]) size
]

{ #category : 'paginated preview' }
GsRefactoringUndo >> pageJsonFrom: startIndex maxBytes: maxBytes [
	"One page of the changes the reversal would apply, byte-bounded exactly as the forward
	 previews are, so a large undo still fits the non-blocking GCI fetch cap. For a
	 #mirror those are the mirrored operation's OWN changes, which is why the client's
	 preview has to accept class-shape kinds as well as method ones."
	| all ws i |
	all := (revertPlan notNil
		ifTrue: [self revertChangeSet]
		ifFalse: [reverseOp isNil ifTrue: [changeSet] ifFalse: [self reverseChangeSet]]) changes.
	ws := WriteStream on: String new.
	ws nextPut: $[.
	i := startIndex.
	[i <= all size and: [i = startIndex or: [ws position < maxBytes]]] whileTrue: [
		i > startIndex ifTrue: [ws nextPut: $,].
		(all at: i) jsonOn: ws.
		i := i + 1].
	ws nextPut: $].
	^'{"changes":', ws contents,
	  ',"nextOffset":', i printString,
	  ',"done":', (i > all size) printString, '}'
]

{ #category : 'applying' }
GsRefactoringUndo >> applyChange: aChange [
	"Reverse one slot in the stone WITHOUT committing: compile the restored source, or
	 remove a method the refactoring created. Compiling goes through the environment,
	 which RAISES on a compile failure -- so a failure is recorded in `failed` rather
	 than counted as a successful undo."
	| env cls target |
	env := GsRefactoringEnvironment new.
	cls := env classForChange: aChange.
	cls isNil ifTrue: [^self error: 'Class not found: ', aChange className asString].
	target := aChange isMeta == true ifTrue: [cls class] ifFalse: [cls].
	aChange kind == #methodRemove ifTrue: [
		"Idempotent: a method already gone (undone twice, or removed by hand) is not an
		 error -- the slot is in the state the undo wants it in."
		(target compiledMethodAt: aChange selector asSymbol environmentId: 0 otherwise: nil)
			ifNotNil: [:m | target removeSelector: aChange selector asSymbol].
		^self].
	env
		compile: aChange newSource
		into: target
		category: (aChange category ifNil: ['as yet unclassified'])
]

{ #category : 'applying' }
GsRefactoringUndo >> applyDeselected: deselectedIds [
	"Apply every inverse change EXCEPT those whose id is in deselectedIds, in the stone,
	 WITHOUT committing (the user commits explicitly -- undoing a committed refactoring
	 needs its own commit, exactly like the refactoring did). Answers the same
	 {applied, failed} envelope every forward apply answers.

	 A CLEAN undo (nothing deselected, nothing failed) drops the entry: it has been used
	 up. A partial or failed one keeps it, so the user can look at what went wrong and
	 try again -- re-applying the same inverse set is idempotent."
	| ids applied failures |
	"A #mirror is applied by the mirrored engine itself -- the same code path the forward operation
	 uses, so the reversal cannot drift from the operation it reverses. A clean one is used up,
	 exactly as below."
	revertPlan isNil ifFalse: [
		| result |
		result := self applyHistoryRevert.
		(deselectedIds isEmpty and: [(result indexOfSubCollection: '"failed":[]') > 0])
			ifTrue: [GsRefactoringUndo clear].
		^result].
	reverseOp isNil ifFalse: [
		| ref result kind |
		ref := self reverseRefactoring.
		ref isNil ifTrue: [
			^'{"applied":0,"failed":[],"error":"the class this operation applied to no longer exists"}'].
		kind := reverseOp at: 1.
		"The instance-variable engine takes a wider apply signature and has no plain
		 applyDeselected:. migrate and deleteHistory are hardcoded FALSE and must stay that way:
		 both COMMIT, and both are the two genuinely irreversible options in the whole family --
		 a migration moves user data and deleting history destroys what any later reversal would
		 need. A reversal must never be the thing that makes the stone unrecoverable. nil options
		 keeps the class's current compile options."
		result := (kind == #instVarAdd or: [kind == #instVarRemove])
			ifTrue: [ref applyDeselected: #() options: nil migrate: false deleteHistory: false]
			ifFalse: [ref applyDeselected: deselectedIds].
		(deselectedIds isEmpty and: [(result indexOfSubCollection: '"failed":[]') > 0])
			ifTrue: [GsRefactoringUndo clear].
		^result].
	ids := (deselectedIds collect: [:e | e asSymbol]) asIdentitySet.
	applied := 0.
	failures := OrderedCollection new.
	changeSet changes do: [:change |
		(ids includes: change id asSymbol) ifFalse: [
			[self applyChange: change. applied := applied + 1]
			on: Error do: [:e |
				failures add: (Array with: change id with: change failureLabel with: e messageText)]]].
	(failures isEmpty and: [ids isEmpty])
		ifTrue: [GsRefactoringUndo clear].
	^'{"applied":', applied printString, ',"failed":[',
	  ((failures collect: [:f |
		'{"id":', (GsRefactoringJson jsonQuote: (f at: 1) asString),
		',"label":', (GsRefactoringJson jsonQuote: (f at: 2) asString),
		',"error":', (GsRefactoringJson jsonQuote: ((f at: 3) ifNil: ['unknown error']) asString), '}'])
			inject: '' into: [:acc :s | acc isEmpty ifTrue: [s] ifFalse: [acc, ',', s]]),
	  ']}'
]

{ #category : 'private' }
GsRefactoringUndo >> setLabel: aLabel engine: anEngineName sequence: aSequence reverseOp: anArray [
	label := aLabel isNil ifTrue: [nil] ifFalse: [aLabel asString].
	engineName := anEngineName isNil ifTrue: [nil] ifFalse: [anEngineName asString].
	sequence := aSequence.
	reverseOp := anArray
]

{ #category : 'private' }
GsRefactoringUndo >> setLabel: aLabel engine: anEngineName sequence: aSequence changeSet: aChangeSet [
	label := aLabel isNil ifTrue: [nil] ifFalse: [aLabel asString].
	engineName := anEngineName isNil ifTrue: [nil] ifFalse: [anEngineName asString].
	sequence := aSequence.
	changeSet := aChangeSet
]
