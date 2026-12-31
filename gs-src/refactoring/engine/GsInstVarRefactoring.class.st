"
Add or remove an INSTANCE VARIABLE on a class (catalog item V1), without committing -- except for
the two explicitly opt-in, explicitly committing steps below.

GemStone has no addInstVarName:/removeInstVarName:, so changing a class's own instance-variable
list means creating a NEW class VERSION (exactly as a class rename, R3, does): a new version
starts with an empty method dictionary and does NOT re-parent existing subclasses. So the apply
must, for every affected class top-down, create a new version in the same class history with the
edited own-instVar list and its preserved class options, COPY its methods forward,
and re-parent it under the freshly created parent version. This reuses R3's newVersionOf: machinery.

Two operations (instVar `operation`):

  - #add    -- append varNames to definingClass's own instance-variable list.
  - #remove -- drop varNames from definingClass's own instance-variable list.

Either operation takes one name or several. Several are one reshape: one preview, one new version
per affected class, one undo entry -- never a reshape per name.

Affected set = definingClass's subtree (the class + all descendants), toposorted so a superclass is
always versioned before its subclasses. Each affected class becomes a new version: an edited class
(#classDefinitionEdit, shown as a definition diff) when its own-ivar list changes, else a
re-parented class (#classReparent, recompiled only to re-point at the new parent chain).

Two things the family did not surface before, both required here:

  - CLASS OPTIONS. Every new version preserves its own class's options (`_optionsArray`); the
    earlier engines passed options: #() and silently dropped them. optionsForApply: answers the
    option list a given class's new version is built with. (The panel does not surface options
    for editing; editedOptions is plumbing for a future options editor and is left nil.)

  - METHODS THAT WILL NOT RECOMPILE, predicted (without compiling) for BOTH operations, surfaced in
    the preview as willNotRecompile, and reported (dropped) after apply. Two distinct causes:
      * #remove -- the method references the removed variable, so the name no longer resolves.
        Found by bytecode-level instance-variable access (GsNMethod>>instVarsAccessed).
      * #add    -- the method declares a method-level TEMPORARY or an ARGUMENT of the name the new
        variable is about to occupy. GemStone refuses that shadowing declaration (verified on 3.6.2
        and 3.7.5), and compileMethod: answers an error Array rather than raising, so the method is
        simply not installed. Found by parsing each method's source, since a compiled method keeps
        no temporary/argument names. Block arguments and block temporaries may shadow freely and are
        deliberately NOT reported.

IMPORTANT commit semantics (surfaced in the preview):
  - The structural change (new versions + method copy-forward + reparents) NEVER commits on its own.
  - MIGRATE INSTANCES and DELETE HISTORY are opt-in and DO commit: migrateInstancesTo: requires a
    clean transaction, so the apply commits the structural change first, then migrates and commits,
    then (if asked) deletes prior versions and commits. Nothing else in the family commits.

The refactoring is all-or-nothing (like rename-class-variable): the class-shape edits and the
descendant reparents must all apply together, so the client offers no per-change deselection and
applyDeselected: ignores any deselection.
"
Class {
	#name : 'GsInstVarRefactoring',
	#superclass : 'Object',
	#instVars : [
		'environment',
		'operation',
		'definingClass',
		'varNames',
		'newIvarLists',
		'affected',
		'willNotRecompile',
		'editedOptions',
		'changeSet',
		'analysisDone',
		'decline',
		'oldToNew',
		'dropped',
		'committed',
		'partiallyApplied',
		'applied'
	],
	#category : 'Refactoring-Core'
}

{ #category : 'instance creation' }
GsInstVarRefactoring class >> class: aClass addInstVar: aName [
	"V1 add: append the instance variable aName to aClass's own definition."
	^self class: aClass addInstVars: (Array with: aName)
]

{ #category : 'instance creation' }
GsInstVarRefactoring class >> class: aClass addInstVars: aCollection [
	^self new
		setEnvironment: GsRefactoringEnvironment new
		operation: #add
		class: aClass
		varNames: aCollection
]

{ #category : 'instance creation' }
GsInstVarRefactoring class >> class: aClass removeInstVar: aName [
	"V1 remove: drop the instance variable aName from aClass's own definition."
	^self class: aClass removeInstVars: (Array with: aName)
]

{ #category : 'instance creation' }
GsInstVarRefactoring class >> class: aClass removeInstVars: aCollection [
	^self new
		setEnvironment: GsRefactoringEnvironment new
		operation: #remove
		class: aClass
		varNames: aCollection
]

{ #category : 'preconditions' }
GsInstVarRefactoring class >> analyzeClass: aClass addInstVar: aName [
	^(self class: aClass addInstVar: aName) analysisJsonString
]

{ #category : 'preconditions' }
GsInstVarRefactoring class >> analyzeClass: aClass removeInstVar: aName [
	^(self class: aClass removeInstVar: aName) analysisJsonString
]

{ #category : 'paginated preview' }
GsInstVarRefactoring class >> pageForToken: token from: startIndex maxBytes: maxBytes [
	^(SessionTemps current at: token asSymbol ifAbsent: [nil])
		ifNil: ['{"error":"preview session expired","changes":[],"nextOffset":0,"done":true}']
		ifNotNil: [:ref | ref pageJsonFrom: startIndex maxBytes: maxBytes]
]

{ #category : 'paginated preview' }
GsInstVarRefactoring class >> applyForToken: token deselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool [
	^self applyForToken: token deselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool accessors: #()
]

{ #category : 'paginated preview' }
GsInstVarRefactoring class >> applyForToken: token deselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool accessors: accessorPairs [
	"accessorPairs is an Array of #(selector source) pairs: getter/setter methods to compile
	 onto the acted-on class IN THE SAME transaction as the structural change, so an
	 add-with-accessors commits (or aborts) as one unit. Empty when the user declined accessors."
	^(SessionTemps current at: token asSymbol ifAbsent: [nil])
		ifNil: ['{"applied":0,"failed":[],"dropped":[],"committed":false,"error":"preview session expired"}']
		ifNotNil: [:ref | ref applyDeselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool accessors: accessorPairs]
]

{ #category : 'paginated preview' }
GsInstVarRefactoring class >> clearToken: token [
	SessionTemps current removeKey: token asSymbol ifAbsent: [].
	^'ok'
]

{ #category : 'private' }
GsInstVarRefactoring >> setEnvironment: anEnvironment operation: anOp class: aClass varName: aName [
	^self setEnvironment: anEnvironment operation: anOp class: aClass varNames: (Array with: aName)
]

{ #category : 'private' }
GsInstVarRefactoring >> setEnvironment: anEnvironment operation: anOp class: aClass varNames: aCollection [
	environment := anEnvironment.
	operation := anOp.
	definingClass := aClass.
	varNames := (aCollection collect: [:n | n asString]) asArray.
	analysisDone := false
]

{ #category : 'accessing' }
GsInstVarRefactoring >> environment [
	^environment
]

{ #category : 'accessing' }
GsInstVarRefactoring >> operation [
	^operation
]

{ #category : 'accessing' }
GsInstVarRefactoring >> varNames [
	^varNames
]

{ #category : 'private' }
GsInstVarRefactoring >> optionsOf: aClass [
	"aClass's own class-creation options, as an Array of Strings (e.g. #('selfCanBeSpecial'))."
	^(aClass _optionsArray ifNil: [#()]) collect: [:e | e asString]
]

{ #category : 'private' }
GsInstVarRefactoring >> isValidIvarName: aString [
	"A syntactically valid Smalltalk instance-variable name: a LOWERCASE letter or an underscore,
	 followed by letters, digits, or underscores.

	 The first character must not be uppercase. A capitalised identifier in a method body reads as a
	 global (or a class/class-variable name), so an uppercase instance variable is confusing and
	 shadow-prone -- `Tally` used to pass. The client's fast-fail regex in instVarRefactorCommand.ts
	 enforces the same rule; this predicate is the authority."
	| first |
	aString isEmpty ifTrue: [^false].
	first := aString at: 1.
	((first isLetter and: [first isLowercase]) or: [first == $_]) ifFalse: [^false].
	^aString allSatisfy: [:ch | ch isLetter or: [ch isDigit or: [ch == $_]]]
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> ensureAnalysis [
	analysisDone ifFalse: [
		analysisDone := true.
		[self computeAnalysis] on: Error do: [:e |
			decline := 'The change could not be analysed: ', e messageText]]
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> computeAnalysis [
	"Set decline (nil when viable), newIvarLists (class -> new own-ivar Array for each edited
	 class), affected (classes to version, top-down), and willNotRecompile (className -> selectors
	 of methods that will lose the variable). Dispatches on the operation."
	decline := nil.
	"Keyed by the class ITSELF, never its name: a subclass in another dictionary can carry the
	 same name, and a name key would hand it the other class's ivar list (#396)."
	newIvarLists := IdentityDictionary new.
	willNotRecompile := OrderedCollection new.
	operation == #add ifTrue: [^self analyzeAdd].
	operation == #remove ifTrue: [^self analyzeRemove].
	decline := 'Unknown operation: ', operation printString
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> analyzeAdd [
	"V1 add: every name must pass declineForAdding:, and no name may appear twice."
	| own |
	(self declineForNameList) ifNotNil: [:r | ^decline := r].
	varNames do: [:n | (self declineForAdding: n) ifNotNil: [:r | ^decline := r]].
	own := environment ownInstVarNamesOf: definingClass.
	newIvarLists at: definingClass put: (varNames inject: own into: [:list :n | list copyWith: n]).
	self computeAffectedFrom: (Array with: definingClass).
	varNames do: [:n | self recordWillNotRecompileShadowing: n by: definingClass]
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> declineForNameList [
	"Why the name list itself cannot be acted on, or nil. Duplicates are refused rather than folded
	 together: a caller naming a variable twice has lost track of what it asked for."
	| seen |
	varNames isEmpty ifTrue: [^'No instance variable was named.'].
	seen := Set new.
	varNames do: [:n |
		(seen includes: n) ifTrue: [^n, ' is named more than once.'].
		seen add: n].
	^nil
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> declineForAdding: aName [
	"Why aName cannot be added, or nil: it must be a valid identifier not already visible as an
	 instance variable of definingClass, not shadowing a class variable in the hierarchy, and not
	 already declared as an own instance variable by any subclass -- once inherited from
	 definingClass it would collide with the subclass's own copy, which the class-creation
	 primitive rejects."
	| conflicts names |
	(self isValidIvarName: aName) ifFalse: [
		^'Cannot add ', aName printString, ': an instance-variable name must start with a lowercase letter or an underscore, followed by letters, digits, or underscores.'].
	((environment allInstVarNamesOf: definingClass) includes: aName) ifTrue: [
		^'Cannot add ', aName, ': ', definingClass name asString, ' already has an instance variable of that name.'].
	((environment classVarNamesVisibleTo: definingClass) includes: aName) ifTrue: [
		^'Cannot add ', aName, ': a class variable of that name is visible to ', definingClass name asString, ', which it would shadow.'].
	"A subclass that already declares aName as its OWN instance variable would end up with two of
	 that name once the new one is inherited. That fails mid-apply (error 2271), so decline up front
	 and name the offenders rather than let the reshape strand a half-versioned subtree."
	conflicts := environment descendantsOf: definingClass declaringInstVar: aName.
	conflicts notEmpty ifTrue: [
		names := (conflicts collect: [:c | c name asString])
			inject: '' into: [:acc :s | acc isEmpty ifTrue: [s] ifFalse: [acc, ', ', s]].
		^'Cannot add ', aName, ': ',
			(conflicts size = 1 ifTrue: ['subclass '] ifFalse: ['subclasses ']), names,
			(conflicts size = 1 ifTrue: [' already declares'] ifFalse: [' already declare']),
			' an instance variable of that name; adding it to ', definingClass name asString,
			' would duplicate that variable.'].
	^nil
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> analyzeRemove [
	"V1 remove: every name must be an OWN instance variable of definingClass. Every method (defining
	 class and descendants) that accesses any of them will lose it -- those are the willNotRecompile
	 set."
	| own |
	(self declineForNameList) ifNotNil: [:r | ^decline := r].
	own := environment ownInstVarNamesOf: definingClass.
	varNames do: [:n |
		(own includes: n) ifFalse: [
			^decline := 'Cannot remove ', n, ': it is not an instance variable declared in ', definingClass name asString, '.']].
	newIvarLists at: definingClass put: (own reject: [:n | varNames includes: n]).
	self computeAffectedFrom: (Array with: definingClass).
	varNames do: [:n | self recordWillNotRecompileLosing: n from: definingClass]
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> computeAffectedFrom: rootClasses [
	"affected = the union of each root's subtree (root + all descendants), toposorted so a
	 superclass is always ordered before any of its subclasses (the apply versions parents first
	 so each child re-points at the freshly created parent version)."
	| set |
	set := IdentitySet new.
	rootClasses do: [:root |
		set add: root.
		(environment descendantsOf: root) do: [:d | set add: d]].
	affected := self orderTopDown: set
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> orderTopDown: anIdentitySet [
	"anIdentitySet ordered so every class follows its superclass (when that superclass is in the
	 set). A simple stable topological sort by the superclass relation."
	| remaining ordered |
	remaining := IdentitySet withAll: anIdentitySet.
	ordered := OrderedCollection new.
	[remaining isEmpty] whileFalse: [
		| ready |
		ready := (remaining reject: [:cls | remaining includes: cls superclass]) asArray
			asSortedCollection: [:a :b | a name asString <= b name asString].
		ready isEmpty ifTrue: [
			"defensive: a cycle cannot occur in a class hierarchy; take the rest as-is."
			ordered addAll: remaining. ^ordered].
		ready do: [:cls | ordered add: cls. remaining remove: cls]].
	^ordered
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> recordWillNotRecompileLosing: aName from: aScopeClass [
	"Record class -> sorted selectors of the instance methods that access aName in aScopeClass's
	 hierarchy; after the remove none of them will still see the variable."
	self addWillNotRecompile: (environment classesAndSelectorsAccessing: aName inHierarchyOf: aScopeClass)
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> recordWillNotRecompileShadowing: aName by: aScopeClass [
	"Record class -> sorted selectors of the instance methods in aScopeClass's hierarchy that already
	 declare a method-level TEMPORARY or an ARGUMENT named aName. Once the new instance variable
	 becomes visible to the subtree, GemStone refuses that shadowing declaration, so those methods do
	 not recompile onto the new class version and are dropped -- exactly like the methods that lose a
	 removed variable. Predicting them here is what stops the preview claiming '0 will not recompile'
	 and then silently dropping them."
	self addWillNotRecompile: (environment classesAndSelectorsShadowing: aName inHierarchyOf: aScopeClass)
]

{ #category : 'private - analysis' }
GsInstVarRefactoring >> addWillNotRecompile: someAssociations [
	"Merge class -> selectors associations into willNotRecompile, one entry per class (by identity)
	 and each selector once: a method using two of the named variables is still one dropped method,
	 and the preview's count must say so."
	someAssociations do: [:assoc | | existing |
		existing := willNotRecompile detect: [:a | a key == assoc key] ifNone: [nil].
		existing isNil
			ifTrue: [willNotRecompile add: assoc key -> assoc value asArray]
			ifFalse: [
				existing value: ((existing value asSet addAll: assoc value; yourself)
					asSortedCollection: [:a :b | a <= b]) asArray]]
]

{ #category : 'private' }
GsInstVarRefactoring >> actedOnClassName [
	"The class the user acted on (identifies the acted-on class to the panel)."
	^definingClass name asString
]

{ #category : 'private' }
GsInstVarRefactoring >> isEditedClass: aClass [
	"Whether aClass ITSELF is one this refactoring reshapes. By identity -- a same-named
	 class in another dictionary is a different class and is not edited (#396)."
	^newIvarLists includesKey: aClass
]

{ #category : 'private' }
GsInstVarRefactoring >> dictForClass: aClass [
	"The dictionary that binds aClass ITSELF -- by identity, never by name, and the OBJECT
	 rather than its name, which two dictionaries can share and a nameless one has not got.
	 See GsRefactoringEnvironment>>dictionaryPinnedForClass:, which is where the rule and
	 its reasons live."
	^environment dictionaryPinnedForClass: aClass
]

{ #category : 'preconditions' }
GsInstVarRefactoring >> decline [
	self ensureAnalysis.
	^decline
]

{ #category : 'building' }
GsInstVarRefactoring >> changeSet [
	changeSet isNil ifTrue: [changeSet := self buildChangeSet].
	^changeSet
]

{ #category : 'building' }
GsInstVarRefactoring >> buildChangeSet [
	"Stage, top-down, a #classDefinitionEdit for each edited class and a #classReparent for every
	 other affected class. Compiles nothing, commits nothing."
	| cs |
	cs := GsRefactoringChangeSet new.
	self ensureAnalysis.
	decline notNil ifTrue: [^cs].
	affected do: [:cls | self stageClassChange: cls into: cs].
	^cs
]

{ #category : 'building' }
GsInstVarRefactoring >> stageClassChange: aClass into: cs [
	| dn oldDef |
	dn := self dictForClass: aClass.
	oldDef := aClass definition.
	(self isEditedClass: aClass)
		ifTrue: [cs
			addClassDefinitionEditInDictionary: dn
			className: aClass name asString
			oldSource: oldDef
			newSource: (self previewDefinitionFor: aClass oldDef: oldDef)]
		ifFalse: [cs
			addClassReparentInDictionary: dn
			className: aClass name asString
			oldSource: oldDef
			newSource: oldDef]
]

{ #category : 'building' }
GsInstVarRefactoring >> previewDefinitionFor: aClass oldDef: defString [
	"The before/after 'after' text for an edited class: its definition with the instVarNames: list
	 replaced by the class's new own-ivar list. Class options are preserved onto the new version but
	 are not surfaced for editing in the panel."
	^self replaceListClause: 'instVarNames:'
		in: defString
		with: (newIvarLists at: aClass ifAbsent: [environment ownInstVarNamesOf: aClass])
]

{ #category : 'building' }
GsInstVarRefactoring >> replaceListClause: marker in: defString with: aList [
	"defString with the parenthesised list after marker replaced by aList (each element quoted).
	 Used for the preview definition diff only."
	| start openParen closeParen ws |
	start := defString indexOfSubCollection: marker.
	start = 0 ifTrue: [^defString].
	openParen := defString indexOf: $( startingAt: start.
	openParen = 0 ifTrue: [^defString].
	closeParen := defString indexOf: $) startingAt: openParen.
	closeParen = 0 ifTrue: [^defString].
	ws := WriteStream on: String new.
	ws nextPutAll: (defString copyFrom: 1 to: openParen).
	aList keysAndValuesDo: [:i :n |
		i = 1 ifFalse: [ws nextPut: $ ].
		ws nextPutAll: ''''; nextPutAll: n asString; nextPutAll: ''''].
	ws nextPutAll: (defString copyFrom: closeParen to: defString size).
	^ws contents
]

{ #category : 'serializing' }
GsInstVarRefactoring >> analysisJsonString [
	"The pre-flight payload: the decline reason (nil when viable), the source class, the number of
	 classes that will be recompiled, and how many methods will not recompile."
	self ensureAnalysis.
	^'{"decline":', (decline ifNil: ['null'] ifNotNil: [:r | self jsonQuote: r]),
	  ',"operation":', (self jsonQuote: operation asString),
	  ',"sourceClass":', (self jsonQuote: definingClass name asString),
	  ',"affectedCount":', (decline notNil ifTrue: ['0'] ifFalse: [affected size printString]),
	  ',"willNotRecompileCount":', (decline notNil ifTrue: ['0'] ifFalse: [(self willNotRecompileSelectorCount) printString]),
	  '}'
]

{ #category : 'serializing' }
GsInstVarRefactoring >> willNotRecompileSelectorCount [
	self ensureAnalysis.
	^willNotRecompile inject: 0 into: [:acc :assoc | acc + assoc value size]
]

{ #category : 'serializing' }
GsInstVarRefactoring >> previewJsonString [
	^self changeSet jsonString
]

{ #category : 'serializing' }
GsInstVarRefactoring >> willNotRecompileJsonString [
	"[{class,selector}] for every method that will not recompile after the change."
	| ws first |
	self ensureAnalysis.
	ws := WriteStream on: String new.
	ws nextPut: $[.
	first := true.
	willNotRecompile do: [:assoc |
		assoc value do: [:sel |
			first ifFalse: [ws nextPut: $,].
			first := false.
			ws nextPutAll: '{"class":'; nextPutAll: (self jsonQuote: assoc key name asString);
			   nextPutAll: ',"selector":'; nextPutAll: (self jsonQuote: sel asString);
			   nextPut: $}]].
	ws nextPut: $].
	^ws contents
]

{ #category : 'serializing' }
GsInstVarRefactoring >> outOfScopeJsonString [
	"The precondition / warning payload for the preview panel, in the family's shape. A hard
	 decline (which blocks Apply) rides in `decline`; willNotRecompile lists the methods that will
	 be dropped; note warns about the commit semantics of migrate/delete-history.

	 sessionHasUncommittedChanges reports `System needsCommit` as the preview is built. The
	 committing options (migrate instances / delete history) call `System commitTransaction`, which
	 commits the WHOLE session transaction -- not just the change we staged -- so when this is true
	 the client warns that the user's other uncommitted work will be committed along with it."
	self ensureAnalysis.
	^'{"references":0,"skipped":0,"scope":"hierarchy","collision":null,"decline":',
	  (decline ifNil: ['null'] ifNotNil: [:r | self jsonQuote: r]),
	  ',"willNotRecompile":', self willNotRecompileJsonString,
	  ',"actedOnClass":', (self jsonQuote: self actedOnClassName),
	  ',"sessionHasUncommittedChanges":', (System needsCommit ifTrue: ['true'] ifFalse: ['false']),
	  ',"note":', (self jsonQuote: 'The structural change does not commit. Migrating instances and deleting history DO commit the transaction; nothing else does.'),
	  '}'
]

{ #category : 'serializing' }
GsInstVarRefactoring >> startPreviewToken: token maxBytes: maxBytes [
	self changeSet.
	SessionTemps current at: token asSymbol put: self.
	^'{"token":', (self jsonQuote: token),
	  ',"total":', self changeSet size printString,
	  ',"sourceClass":', (self jsonQuote: definingClass name asString),
	  ',"outOfScope":', self outOfScopeJsonString,
	  ',"page":', (self pageJsonFrom: 1 maxBytes: maxBytes), '}'
]

{ #category : 'paginated preview' }
GsInstVarRefactoring >> pageJsonFrom: startIndex maxBytes: maxBytes [
	| all ws i |
	all := self changeSet changes.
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
GsInstVarRefactoring >> applyDeselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool [
	"Backward-compatible apply with no accessors (the pre-accessors signature)."
	^self applyDeselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool accessors: #()
]

{ #category : 'applying' }
GsInstVarRefactoring >> applyDeselected: deselectedIds options: optsArray migrate: aBool deleteHistory: dBool accessors: accessorPairs [
	"Apply EVERY staged change in the stone. An instance-variable add/remove is ALL-OR-NOTHING
	 (the class-shape edits and the descendant reparents must move together), so a deselection is
	 ignored. optsArray (nil or an Array of Strings) replaces the acted-on class's options; nil
	 keeps them. If migrate or deleteHistory is true the structural change is COMMITTED first (the
	 substrate requires a clean transaction to migrate), then the committing step(s) run and commit.
	 Answers {applied, failed:[..], dropped:[..], committed:bool}."
	"`applied` is an instance variable (not a temp) so applyClassChange: can bump it the moment a
	 version is staged; reset it here per apply."
	| failures changes index |
	self ensureAnalysis.
	"nil optsArray keeps the acted-on class's current options; an Array (even empty) sets them."
	editedOptions := optsArray isNil ifTrue: [nil] ifFalse: [optsArray collect: [:e | e asString]].
	oldToNew := IdentityDictionary new.
	dropped := OrderedCollection new.
	committed := false.
	partiallyApplied := false.
	failures := OrderedCollection new.
	applied := 0.
	"STOP at the first failure. The change set is all-or-nothing and each class is re-parented onto
	 the new version of its parent, so carrying on past a failure would version later classes onto a
	 stale oldToNew entry and leave a half-reshaped subtree behind."
	changes := self changeSet changes.
	index := 1.
	[failures isEmpty and: [index <= changes size]] whileTrue: [
		| change |
		change := changes at: index.
		"applied is bumped inside applyClassChange: the instant makeNewVersionOf: stages a version,
		 NOT here after applyChange: returns -- copyMethodsFrom: runs after the version already
		 exists, so a raise there would otherwise leave a staged (method-less) version behind while
		 applied stayed 0, making partiallyApplied read false and the client say 'Nothing was
		 applied.' over a stranded reshape."
		[self applyChange: change]
			on: Error do: [:e |
				failures add: (Array with: change id with: change failureLabel with: e messageText)].
		index := index + 1].
	"Accessors ride the SAME transaction as the structural change: compile them now, before
	 any commit. A compile error is recorded in `failures`, which holds the commit back -- so
	 an add-with-accessors either commits with its accessors or commits nothing at all."
	failures isEmpty ifTrue: [
		self compileAccessors: accessorPairs onFailures: failures.
		(failures isEmpty and: [aBool or: [dBool]]) ifTrue: [
			self commitStructuralThenMigrate: aBool deleteHistory: dBool on: failures]].
	"partiallyApplied means a failure left work behind -- classes already versioned in the
	 transaction, or already committed if the failure struck AFTER the commit (a migrate /
	 delete-history step that raised). Compute it once here, from what actually applied, regardless
	 of WHICH stage failed: setting it only on the structural-failure branch let a commit/migrate
	 failure answer partiallyApplied:false, so the client wrongly reported 'Nothing was applied.'
	 when whole classes had in fact been versioned (and possibly committed).

	 The engine still does NOT abort -- that would discard any work the user had in flight before
	 this refactoring started, which is not ours to throw away -- so the client keys its abort
	 recommendation off this and says what an abort would cost."
	partiallyApplied := failures notEmpty and: [applied > 0].
	^'{"applied":', applied printString,
	  ',"failed":[',
	  ((failures collect: [:f |
		'{"id":', (self jsonQuote: (f at: 1) asString),
		',"label":', (self jsonQuote: (f at: 2) asString),
		',"error":', (self jsonQuote: (f at: 3) asString), '}'])
			inject: '' into: [:acc :s | acc isEmpty ifTrue: [s] ifFalse: [acc, ',', s]]),
	  '],"dropped":[',
	  ((dropped collect: [:d |
		'{"class":', (self jsonQuote: (d at: 1) asString),
		',"selector":', (self jsonQuote: (d at: 2) asString),
		',"reason":', (self jsonQuote: (d at: 3) asString), '}'])
			inject: '' into: [:acc :s | acc isEmpty ifTrue: [s] ifFalse: [acc, ',', s]]),
	  '],"committed":', (committed ifTrue: ['true'] ifFalse: ['false']),
	  ',"partiallyApplied":', (partiallyApplied ifTrue: ['true'] ifFalse: ['false']), '}'
]

{ #category : 'applying' }
GsInstVarRefactoring >> commitStructuralThenMigrate: aBool deleteHistory: dBool on: failures [
	"With the structural change applied in the transaction, commit it (migrateInstancesTo: needs a
	 clean transaction), then -- if asked -- migrate instances of each old version to its new one and
	 delete every prior version from each versioned class's history.

	 migrateInstancesTo: reports instances it could NOT migrate in its RETURN VALUE (five sets: set 1
	 migrated, sets 2..5 failures) and does not raise on a partial failure, so migrateAllInstances
	 inspects those reports and answers a failure count; a nonzero count is folded into failures
	 rather than silently swallowed as a clean success. Prior versions are pruned only when nothing
	 was left stranded -- deleting the version whose instances did not migrate would orphan them."
	[System commitTransaction.
	 committed := true.
	 aBool ifTrue: [ | failed |
		failed := self migrateAllInstances.
		failed > 0 ifTrue: [
			failures add: (Array with: 'migrate' with: 'migrate'
				with: failed printString,
					(failed = 1
						ifTrue: [' instance could not be migrated to the new class version']
						ifFalse: [' instances could not be migrated to the new class version']))]].
	 (dBool and: [failures isEmpty]) ifTrue: [
		oldToNew valuesDo: [:new | self deletePriorVersionsOf: new].
		System commitTransaction]]
	on: Error do: [:e |
		failures add: (Array with: 'commit' with: 'commit' with: e messageText)]
]

{ #category : 'applying' }
GsInstVarRefactoring >> migrateAllInstances [
	"Migrate every instance of each superseded version (the keys of oldToNew) to its new version.
	 Answers the number of instances that FAILED to migrate. migrateInstancesTo: answers five sets
	 (set 1 = migrated, sets 2..5 = failures) and does NOT raise on a partial failure, so its report
	 must be summed; a migrateInstancesTo: that DOES raise is counted as at least one failure and is
	 never propagated. Mirrors GsInstVarStructureRefactoring>>migrateAllInstances.

	 MOST-DERIVED FIRST: a subclass instance is also an instance of its old superclass version, so
	 migrating an ancestor before the subclass would report that not-yet-moved instance as a failure.
	 Deepest-first means each instance is migrated by its own class. migrateInstancesTo: also needs a
	 CLEAN transaction, so commit after each class, not once at the end. The caller has already
	 committed the structural change."
	| failed |
	failed := 0.
	(oldToNew keys asSortedCollection: [:a :b | a allSuperclasses size >= b allSuperclasses size])
		do: [:old | | new |
			new := oldToNew at: old.
			[| report |
			 report := old migrateInstancesTo: new.
			 2 to: report size do: [:i | failed := failed + (report at: i) size].
			 System commitTransaction]
			on: Error do: [:e | failed := failed + 1]].
	^failed
]

{ #category : 'applying' }
GsInstVarRefactoring >> deletePriorVersionsOf: aNewClass [
	"Remove every version other than aNewClass (the current one) from its class history."
	| history victims |
	history := aNewClass classHistory.
	victims := (1 to: history size) inject: OrderedCollection new into: [:acc :i |
		| v | v := history at: i.
		v == aNewClass ifFalse: [acc add: v]. acc].
	victims do: [:v | history removeVersion: v]
]

{ #category : 'applying' }
GsInstVarRefactoring >> applyChange: aChange [
	(aChange kind == #classDefinitionEdit or: [aChange kind == #classReparent])
		ifTrue: [^self applyClassChange: aChange].
	^self error: 'Unexpected change kind for instVar refactoring: ', aChange kind printString
]

{ #category : 'applying' }
GsInstVarRefactoring >> applyClassChange: aChange [
	"Create a new version of the named class -- under the freshly created parent version, with its
	 computed own-instVar list and its preserved-or-edited options -- copy its methods forward, and
	 record the old->new mapping so its own descendants re-parent onto it. No commit here."
	| old parentNew list new |
	old := environment classForChange: aChange.
	old isNil ifTrue: [^self error: 'Class not found: ', aChange className].
	parentNew := oldToNew at: old superclass ifAbsent: [old superclass].
	list := newIvarLists at: old ifAbsent: [environment ownInstVarNamesOf: old].
	new := self makeNewVersionOf: old superclass: parentNew instVarNames: list options: (self optionsForApply: old).
	"Count it as applied HERE, the moment the version is staged -- before copyMethodsFrom:, which
	 could raise. If it does, this class's new version is already a real staged mutation, so the
	 apply is genuinely partial and partiallyApplied must reflect that."
	applied := applied + 1.
	self copyMethodsFrom: old to: new.
	oldToNew at: old put: new
]

{ #category : 'applying' }
GsInstVarRefactoring >> optionsForApply: aClass [
	"The class-creation option list aClass's new version is built with: the user-edited set for the
	 acted-on class (when they changed it), otherwise the class's own preserved options. The
	 acted-on class is matched by identity -- by name, a same-named class in another dictionary
	 would be rebuilt with options the user chose for a class they never touched (#396)."
	(editedOptions notNil and: [aClass == definingClass])
		ifTrue: [^editedOptions].
	^self optionsOf: aClass
]

{ #category : 'applying' }
GsInstVarRefactoring >> makeNewVersionOf: old superclass: sup instVarNames: ivars options: opts [
	"Create a new version in old's class history, under sup, with own-instVar list ivars, the given
	 options, and all of old's other shape (format, class vars, class-instance vars, pools, comment).
	 Same primitive R3 uses for a rename/reparent -- but options are preserved/edited (not dropped)."
	^sup
		_subclass: old name asString
		instVarNames: (ivars collect: [:e | e asString])
		format: old format
		classVars: (old classVarNames collect: [:e | e asString])
		classInstVars: (old class instVarNames collect: [:e | e asString])
		poolDictionaries: old sharedPools
		inDictionary: (environment dictionaryForNewVersionOf: old)
		inClassHistory: old classHistory
		description: ([old commentForFileout] on: Error do: [:e | ''])
		options: (opts collect: [:e | e asSymbol])
]

{ #category : 'applying' }
GsInstVarRefactoring >> copyMethodsFrom: old to: new [
	"Copy every method of old (both sides) verbatim onto new -- a new class version starts with an
	 empty method dictionary. A method that references a removed instance variable will not
	 compile; it is recorded as dropped (its class, selector and the compiler's reason) rather
	 than silently vanishing."
	old selectors do: [:sel | self copyMethod: sel from: old to: new meta: false].
	old class selectors do: [:sel | self copyMethod: sel from: old class to: new class meta: true]
]

{ #category : 'applying' }
GsInstVarRefactoring >> copyMethod: sel from: srcCls to: dstCls meta: isMeta [
	| m cat |
	m := srcCls compiledMethodAt: sel environmentId: 0 otherwise: nil.
	m isNil ifTrue: [^self].
	cat := (srcCls categoryOfSelector: sel environmentId: 0) ifNil: ['as yet unclassified'].
	"A failed method is not installed (e.g. it references the just-removed instance variable),
	 so record it as dropped rather than let it vanish silently. This reports through `dropped`
	 rather than the shared copyMethod:...into: helper because a dropped method here is surfaced
	 to the user as its own category, separate from the apply's `failed` list. The compiler's
	 text rides along: the dropped list is what the user opens to go restore the method, and
	 which variable it no longer resolves is the whole of what they need to know."
	(environment compileFailureFor: m sourceString into: dstCls category: cat asString)
		ifNotNil: [:text | dropped add: (Array
			with: (isMeta ifTrue: [dstCls thisClass name asString, ' class'] ifFalse: [dstCls name asString])
			with: sel asString
			with: text asString)]
]

{ #category : 'applying' }
GsInstVarRefactoring >> compileAccessors: accessorPairs onFailures: failures [
	"Compile each getter/setter for the just-added instance variable onto the NEW version of the
	 acted-on class (oldToNew maps the old defining class to its new version), in the current
	 transaction so they share its commit. accessorPairs is an Array of #(selector source); a
	 selector already present is skipped, so re-adding a variable whose accessors exist is a no-op.
	 A compile that fails is recorded in `failures`, which makes the caller skip the commit, so the
	 accessors and the instance-variable change are committed together or not at all."
	| target |
	(accessorPairs isNil or: [accessorPairs isEmpty]) ifTrue: [^self].
	target := oldToNew at: definingClass ifAbsent: [definingClass].
	accessorPairs do: [:pair | | sel |
		sel := (pair at: 1) asString.
		(target includesSelector: sel asSymbol) ifFalse: [
			(environment compileFailureFor: (pair at: 2) asString into: target category: 'accessing')
				ifNotNil: [:text | failures add: (Array
					with: 'accessor:', sel
					with: target name asString
					with: 'accessor ', sel, ' could not be compiled onto the new class version: ', text)]]]
]

{ #category : 'serializing' }
GsInstVarRefactoring >> jsonQuote: aString [
	^GsRefactoringJson jsonQuote: aString
]

{ #category : 'serializing' }
GsInstVarRefactoring >> jsonEscape: aString [
	^GsRefactoringJson jsonEscape: aString
]

{ #category : 'serializing' }
GsInstVarRefactoring >> hex2: anInteger [
	^GsRefactoringJson hex2: anInteger
]
