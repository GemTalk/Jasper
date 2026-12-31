"
Correctness of the add / remove instance-variable refactoring (catalog V1):

  - #add appends the variable to the class definition, versions the whole subtree, and declines a
    duplicate/inherited name, an invalid name (including an UPPERCASE first letter), or a name that
    would shadow a class variable;
  - #add also PREDICTS the methods it will break: a method whose own temporary or argument has the
    new variable's name stops compiling once the variable is visible, while a block argument or
    block temporary of that name is fine;
  - #remove drops the variable and reports every method (defining class and descendants) that will
    no longer recompile because it accessed the variable;
  - class options, class variables, class-instance variables, and class-side methods are all
    preserved across the new version (earlier engines dropped options), and the options can be
    replaced with a user-edited set for the acted-on class;
  - applying (with neither migrate nor delete-history) never commits, and a method that references a
    removed variable is dropped and reported;
  - applying stops at the FIRST failure, so no later class is ever versioned onto a stale parent.
    The engine does NOT abort -- that would discard whatever the user had in flight before the
    refactoring started -- it reports `partiallyApplied`, and the client RECOMMENDS an abort (and
    says what one would cost) when changes were already staged.

setUp builds a throwaway hierarchy (GsIVBase -> GsIVSub -> GsIVLeaf) in UserGlobals, with a class
variable, a class-instance variable, and class-side methods on the base so the meta-side of the
new-version machinery is covered; tearDown removes it. Applying an operation creates new, uncommitted class versions; nothing here commits. The
delete-history STEP (deletePriorVersionsOf:) is exercised no-commit against a just-applied version;
the full committing migrate / delete-history round trip (which needs a clean committed transaction)
is exercised via the GCI e2e (gciInstVar.e2e.test.ts).

The `tests - shadowed class name` category covers #396: a class name bound in more than one
dictionary must not send an add or remove at the class the symbol list reaches first. Each test
plants a decoy class of the same name in a dictionary ahead of the fixture's own and asserts the
reshape lands on the acted-on class, the decoy is untouched, and the apply reports `"failed":[]`.
One test is the boundary control -- the decoy appended rather than inserted first -- which passed
even before the fix, and says the outcome turned purely on symbol-list order.
"
Class {
	#name : 'GsInstVarRefactoringTest',
	#superclass : 'TestCase',
	#category : 'Refactoring-Tests-Core'
}

{ #category : 'asserting' }
GsInstVarRefactoringTest >> assert: aString includesSubstring: aSubstring [
	self assert: (aString indexOfSubCollection: aSubstring) > 0
]

{ #category : 'asserting' }
GsInstVarRefactoringTest >> deny: aString includesSubstring: aSubstring [
	self assert: (aString indexOfSubCollection: aSubstring) = 0
]

{ #category : 'asserting' }
GsInstVarRefactoringTest >> assert: aCollection includesItem: anObject [
	self assert: (aCollection includes: anObject)
]

{ #category : 'asserting' }
GsInstVarRefactoringTest >> deny: aCollection includesItem: anObject [
	self deny: (aCollection includes: anObject)
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> base [
	^UserGlobals at: #GsIVBase
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> sub [
	^UserGlobals at: #GsIVSub
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> leaf [
	^UserGlobals at: #GsIVLeaf
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> compile: aSource in: aClass [
	aClass
		compileMethod: aSource
		dictionaries: System myUserProfile symbolList
		category: 'fixture'
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> classDefinitionEditFor: aName in: aChangeSet [
	^aChangeSet changes
		detect: [:c | c kind = #classDefinitionEdit and: [c className asString = aName]]
		ifNone: [nil]
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> add: aName [
	^GsInstVarRefactoring class: self base addInstVar: aName
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> remove: aName [
	^GsInstVarRefactoring class: self base removeInstVar: aName
]

{ #category : 'running' }
GsInstVarRefactoringTest >> setUp [
	| base sub leaf |
	super setUp.
	"The base carries a class variable AND a class-instance variable, and both sides carry methods,
	 so a new version has to preserve the meta-side shape and copy the class-side methods forward --
	 the parts of makeNewVersionOf: / copyMethodsFrom: an instance-side-only fixture never touched."
	base := Object
		subclass: 'GsIVBase'
		instVarNames: #('count' 'other')
		classVars: #('BaseTag')
		classInstVars: #('registry')
		poolDictionaries: #()
		inDictionary: UserGlobals.
	sub := base
		subclass: 'GsIVSub'
		instVarNames: #('subOwn')
		classVars: #()
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals.
	leaf := sub
		subclass: 'GsIVLeaf'
		instVarNames: #()
		classVars: #()
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals.
	self compile: 'combine ^count + other' in: base.
	self compile: 'getOther ^other' in: base.
	self compile: 'readTag ^BaseTag' in: base.
	self compile: 'doubleCount ^count * 2' in: sub.
	self compile: 'readSubOwn ^subOwn' in: sub.
	self compile: 'leafCount ^count negated' in: leaf.
	"Class side: a plain method, one reading the class variable, and one reading the
	 class-INSTANCE variable -- all three must survive onto the new class version."
	self compile: 'describe ^''base''' in: base class.
	self compile: 'tag ^BaseTag' in: base class.
	self compile: 'registry ^registry' in: base class.
	"Seed the class variable and the class-instance variable with VALUES, so the meta-side tests can
	 assert the values -- not merely the slots -- survive the reshape. isNil alone would pass even if
	 makeNewVersionOf: recreated empty slots instead of carrying the existing ones over."
	self compile: 'seedClassState BaseTag := ''tagged''. registry := ''reg''' in: base class.
	base seedClassState
]

{ #category : 'running' }
GsInstVarRefactoringTest >> tearDown [
	#('GsIVLeaf' 'GsIVSub' 'GsIVBase')
		do: [:nm | UserGlobals removeKey: nm asSymbol ifAbsent: []]
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddStagesClassDefinitionEditWithNewIvar [
	| change |
	change := self classDefinitionEditFor: 'GsIVBase' in: (self add: 'tally') changeSet.
	self assert: change notNil.
	self assert: change newSource includesSubstring: 'tally'.
	self assert: change newSource includesSubstring: 'count'.
	self assert: change oldSource includesSubstring: 'count'.
	self deny: change oldSource includesSubstring: 'tally'
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddVersionsTheWholeSubtree [
	"base's shape changes, so base + sub + leaf are all recompiled and nothing else is."
	| cs names |
	cs := (self add: 'tally') changeSet.
	names := cs changes collect: [:c | c className asString].
	self assert: names includesItem: 'GsIVBase'.
	self assert: names includesItem: 'GsIVSub'.
	self assert: names includesItem: 'GsIVLeaf'.
	self assert: cs size equals: 3
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddDeclinesDuplicateOwnName [
	self assert: (self add: 'count') decline notNil
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddDeclinesInheritedName [
	"count is inherited by the subclass, so adding it there is also a duplicate."
	self assert: (GsInstVarRefactoring class: self sub addInstVar: 'count') decline notNil
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddDeclinesSubclassOwnName [
	"A subclass (GsIVSub) already declares 'subOwn' as its own instance variable. Adding 'subOwn'
	 to the base would, once inherited, duplicate it on the subclass -- which fails at apply. The
	 analysis must catch it up front and decline, naming the offending subclass, so the user never
	 reaches a preview that could only strand a half-versioned subtree."
	| ref |
	ref := self add: 'subOwn'.
	self assert: ref decline notNil.
	self assert: ref decline includesSubstring: 'GsIVSub'
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddAllowsANameNoSubclassDeclares [
	"The mirror of the decline: a name no descendant owns analyzes cleanly and reaches a change set."
	self assert: (self add: 'freshVar') decline isNil
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddDeclinesInvalidName [
	self assert: (self add: '9bad') decline notNil.
	self assert: (self add: 'has space') decline notNil.
	self assert: (self add: '') decline notNil
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddDeclinesClassVariableShadow [
	| withCvar |
	withCvar := Object
		subclass: 'GsIVCv'
		instVarNames: #()
		classVars: #('Shared')
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals.
	[self assert: (GsInstVarRefactoring class: withCvar addInstVar: 'Shared') decline notNil]
		ensure: [UserGlobals removeKey: #GsIVCv ifAbsent: []]
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddDeclinesInheritedClassVariableShadow [
	"A class variable declared on a SUPERCLASS is still visible to the subclass, so adding an
	 instance variable of that name on the subclass would shadow it and is declined."
	| sup sub |
	sup := Object
		subclass: 'GsIVCvSup'
		instVarNames: #()
		classVars: #('Shared')
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals.
	sub := sup
		subclass: 'GsIVCvSub'
		instVarNames: #()
		classVars: #()
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals.
	[self assert: (GsInstVarRefactoring class: sub addInstVar: 'Shared') decline notNil]
		ensure: [#('GsIVCvSub' 'GsIVCvSup') do: [:n | UserGlobals removeKey: n asSymbol ifAbsent: []]]
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testAddHasNoWillNotRecompile [
	"Nothing in the fixture declares a temporary or argument named tally, so adding it breaks
	 nothing. (See the shadowing tests below for the case where something does.)"
	self assert: (self add: 'tally') willNotRecompileSelectorCount equals: 0
]

{ #category : 'tests - add name rules' }
GsInstVarRefactoringTest >> testAddDeclinesUppercaseFirstLetter [
	"A capitalised identifier in a method body reads as a global, so an uppercase instance
	 variable is confusing and shadow-prone. `Tally` used to be accepted."
	| ref |
	ref := self add: 'Tally'.
	self assert: ref decline notNil.
	self assert: ref decline includesSubstring: 'lowercase'
]

{ #category : 'tests - add name rules' }
GsInstVarRefactoringTest >> testAddAcceptsLowercaseFirstLetter [
	self assert: (self add: 'tally') decline isNil
]

{ #category : 'tests - add name rules' }
GsInstVarRefactoringTest >> testAddAcceptsUnderscoreFirstLetter [
	self assert: (self add: '_tally') decline isNil
]

{ #category : 'tests - add name rules' }
GsInstVarRefactoringTest >> testAddAcceptsInteriorUppercaseAndDigits [
	"Only the FIRST character is restricted; camelCase and digits stay legal."
	self assert: (self add: 'tallyForQ2') decline isNil
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddPredictsMethodTemporaryShadowing [
	"Adding an instance variable makes it visible to the whole subtree. GemStone REFUSES a method
	 whose own temporary has that name (verified on live 3.6.2 and 3.7.5 stones), so such a method
	 will not recompile onto the new version -- the preview has to say so."
	| ref |
	self compile: 'shadowTemp | tally | tally := 1. ^tally' in: self sub.
	ref := self add: 'tally'.
	self assert: ref decline isNil.
	self assert: ref willNotRecompileSelectorCount equals: 1.
	self assert: ref willNotRecompileJsonString includesSubstring: 'shadowTemp'.
	self assert: ref willNotRecompileJsonString includesSubstring: 'GsIVSub'
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddPredictsMethodArgumentShadowing [
	| ref |
	self compile: 'shadowArg: tally ^tally' in: self leaf.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 1.
	self assert: ref willNotRecompileJsonString includesSubstring: 'shadowArg:'
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddPredictsShadowingOnTheActedOnClassItself [
	"Not just descendants: the acted-on class's own methods see the new variable too."
	| ref |
	self compile: 'shadowHere | tally | tally := 2. ^tally' in: self base.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 1.
	self assert: ref willNotRecompileJsonString includesSubstring: 'GsIVBase'
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddIgnoresBlockArgumentShadowing [
	"GemStone ALLOWS a block argument to shadow an instance variable, so it must not be predicted
	 as broken -- a false positive would scare the user off a change that is fine."
	| ref |
	self compile: 'blockArg ^(#(1 2) collect: [:tally | tally * 2]) last' in: self sub.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 0
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddIgnoresBlockTemporaryShadowing [
	"Same for a temporary declared INSIDE a block, at any nesting."
	| ref |
	self compile: 'blockTemp ^[ | tally | tally := 3. tally ] value' in: self sub.
	self compile: 'nestedBlockTemp ^[ [ | tally | tally := 4. tally ] value ] value' in: self leaf.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 0
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddIgnoresClassSideShadowing [
	"Instance variables are invisible to class-side methods, so a class-side temporary of the same
	 name is not a collision."
	| ref |
	self compile: 'classSideTemp | tally | tally := 5. ^tally' in: self base class.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 0
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testAddShadowingPredictionMatchesWhatIsActuallyDropped [
	"The point of the prediction: what the preview warns about is exactly what apply drops. Without
	 it the preview promised '0 will not recompile' and then dropped the method anyway."
	| ref result |
	self compile: 'shadowTemp | tally | tally := 1. ^tally' in: self sub.
	self compile: 'keeper ^subOwn' in: self sub.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 1.
	result := ref applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: 'shadowTemp'.
	self deny: result includesSubstring: 'keeper'.
	"...and the method really is gone from the new version, while its untouched sibling survives."
	self deny: ((UserGlobals at: #GsIVSub) includesSelector: #shadowTemp).
	self assert: ((UserGlobals at: #GsIVSub) includesSelector: #keeper)
]

{ #category : 'tests - class side' }
GsInstVarRefactoringTest >> testNewVersionPreservesClassVariables [
	"An earlier engine dropped class OPTIONS across the new version; class variables are the same
	 class of bug, and were untested because the fixture had none."
	self add: 'tally'.
	self assert: ((UserGlobals at: #GsIVBase) classVarNames collect: [:n | n asString])
		includesItem: 'BaseTag'.
	"the VALUE carried over, not just an empty recreated slot"
	self assert: (UserGlobals at: #GsIVBase) tag equals: 'tagged'
]

{ #category : 'tests - class side' }
GsInstVarRefactoringTest >> testNewVersionPreservesClassInstanceVariables [
	self add: 'tally'.
	self assert: ((UserGlobals at: #GsIVBase) class instVarNames collect: [:n | n asString])
		includesItem: 'registry'.
	"the VALUE carried over, not just an empty recreated slot"
	self assert: (UserGlobals at: #GsIVBase) registry equals: 'reg'
]

{ #category : 'tests - class side' }
GsInstVarRefactoringTest >> testNewVersionCopiesClassSideMethodsForward [
	"copyMethodsFrom:to: copies BOTH sides; the meta-side half had no coverage."
	| newBase |
	self add: 'tally'.
	newBase := UserGlobals at: #GsIVBase.
	self assert: (newBase class includesSelector: #describe).
	self assert: (newBase class includesSelector: #tag).
	self assert: (newBase class includesSelector: #registry)
]

{ #category : 'tests - class side' }
GsInstVarRefactoringTest >> testClassSideMethodsStillRunOnTheNewVersion [
	"Copied forward AND still functional -- the class variable and class-instance variable they
	 read have to have come across with them."
	| newBase |
	self add: 'tally'.
	newBase := UserGlobals at: #GsIVBase.
	self assert: newBase describe equals: 'base'.
	self assert: newBase tag equals: 'tagged'.
	self assert: newBase registry equals: 'reg'
]

{ #category : 'tests - class side' }
GsInstVarRefactoringTest >> testClassSideMethodsAreNotReportedAsDropped [
	| result |
	result := (self add: 'tally') applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: '"dropped":[]'.
	self deny: result includesSubstring: 'describe'
]

{ #category : 'tests - add' }
GsInstVarRefactoringTest >> testUnknownOperationDeclines [
	"A refactoring built with an operation other than #add / #remove declines rather than acting."
	| ref |
	ref := GsInstVarRefactoring new
		setEnvironment: GsRefactoringEnvironment new
		operation: #frobnicate
		class: self base
		varName: 'x'.
	self assert: ref decline notNil.
	self assert: ref decline includesSubstring: 'Unknown operation'
]

{ #category : 'tests - remove' }
GsInstVarRefactoringTest >> testRemoveStagesClassDefinitionEditDroppingIvar [
	| change |
	change := self classDefinitionEditFor: 'GsIVBase' in: (self remove: 'count') changeSet.
	self assert: change notNil.
	self assert: change newSource includesSubstring: 'other'.
	self deny: change newSource includesSubstring: 'count'
]

{ #category : 'tests - remove' }
GsInstVarRefactoringTest >> testRemoveDeclinesNonOwnIvar [
	"'count' is inherited by the subclass, not owned; only its declaring class can remove it."
	self assert: (GsInstVarRefactoring class: self sub removeInstVar: 'count') decline notNil.
	self assert: (self remove: 'missing') decline notNil
]

{ #category : 'tests - remove' }
GsInstVarRefactoringTest >> testRemoveListsEveryMethodThatWillNotRecompile [
	"combine (base), doubleCount (sub), leafCount (leaf) all read count and will lose it; getOther
	 reads only other and survives."
	| refactoring |
	refactoring := self remove: 'count'.
	refactoring decline.
	self assert: refactoring willNotRecompileSelectorCount equals: 3.
	self assert: refactoring willNotRecompileJsonString includesSubstring: 'combine'.
	self assert: refactoring willNotRecompileJsonString includesSubstring: 'doubleCount'.
	self assert: refactoring willNotRecompileJsonString includesSubstring: 'leafCount'.
	self deny: refactoring willNotRecompileJsonString includesSubstring: 'getOther'
]

{ #category : 'tests - remove' }
GsInstVarRefactoringTest >> testRemoveCleanIvarDropsNothing [
	"Removing an instance variable that no method references reports nothing will-not-recompile and
	 drops no method; the still-referenced sibling ivar and its accessor survive."
	| cls ref result |
	cls := Object
		subclass: 'GsIVClean'
		instVarNames: #('used' 'unused')
		classVars: #()
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals.
	self compile: 'readUsed ^used' in: cls.
	[ref := GsInstVarRefactoring class: cls removeInstVar: 'unused'.
	 self assert: ref willNotRecompileSelectorCount equals: 0.
	 result := ref applyDeselected: #() options: nil migrate: false deleteHistory: false.
	 self assert: result includesSubstring: '"dropped":[]'.
	 self deny: ((UserGlobals at: #GsIVClean) instVarNames includes: #unused).
	 self assert: ((UserGlobals at: #GsIVClean) includesSelector: #readUsed)]
		ensure: [UserGlobals removeKey: #GsIVClean ifAbsent: []]
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testAnalysisJsonStringShape [
	| json |
	json := GsInstVarRefactoring analyzeClass: self base addInstVar: 'tally'.
	self assert: json includesSubstring: '"decline":null'.
	self assert: json includesSubstring: '"operation":"add"'.
	self assert: json includesSubstring: '"sourceClass":"GsIVBase"'.
	self assert: json includesSubstring: '"affectedCount":3'
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testAnalysisJsonStringReportsDecline [
	| json |
	json := GsInstVarRefactoring analyzeClass: self base addInstVar: 'count'.
	self deny: json includesSubstring: '"decline":null'
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testOutOfScopeJsonCarriesWarningsAndCommitNote [
	| refactoring json |
	refactoring := self remove: 'count'.
	json := refactoring outOfScopeJsonString.
	self assert: json includesSubstring: '"willNotRecompile":'.
	self assert: json includesSubstring: 'commit'.
	self assert: json includesSubstring: '"actedOnClass":"GsIVBase"'
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testPreviewJsonSerializesChangeSet [
	| json |
	json := (self add: 'tally') previewJsonString.
	self assert: (json isKindOf: String).
	self assert: json includesSubstring: 'classDefinitionEdit'.
	self assert: json includesSubstring: 'classReparent'
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testStartPreviewTokenStoresSelfAndPaginates [
	| refactoring start page |
	refactoring := self add: 'tally'.
	start := refactoring startPreviewToken: 'gsivtok1' maxBytes: 100000.
	self assert: start includesSubstring: '"token":"gsivtok1"'.
	self assert: start includesSubstring: '"total":3'.
	page := GsInstVarRefactoring pageForToken: 'gsivtok1' from: 1 maxBytes: 100000.
	self assert: page includesSubstring: 'classDefinitionEdit'.
	GsInstVarRefactoring clearToken: 'gsivtok1'.
	self assert: (GsInstVarRefactoring pageForToken: 'gsivtok1' from: 1 maxBytes: 100) includesSubstring: 'expired'
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testPaginatedPreviewReturnsBoundedPages [
	"A tiny byte budget yields one change per page: the first page is not done and points at the
	 next offset; fetching from the last change reports done."
	| ref total first last |
	ref := self add: 'tally'.
	total := ref changeSet size.
	self assert: total > 1.

	first := ref pageJsonFrom: 1 maxBytes: 1.
	self assert: first includesSubstring: '"nextOffset":2'.
	self assert: first includesSubstring: '"done":false'.

	last := ref pageJsonFrom: total maxBytes: 1000000.
	self assert: last includesSubstring: '"done":true'
]

{ #category : 'tests - no commit' }
GsInstVarRefactoringTest >> testBuildingChangeSetDoesNotCommit [
	| before |
	before := System needsCommit.
	self add: 'tally'.
	self remove: 'count'.
	self assert: System needsCommit equals: before
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyAddInstallsNewVersionWithIvar [
	| refactoring result |
	refactoring := self add: 'tally'.
	result := refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: '"committed":false'.
	self assert: (self base instVarNames includes: #tally).
	self assert: ((self sub new) class allInstVarNames includes: #tally)
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyCompilesAccessorsInTheSameApply [
	"Accessors requested with an add are compiled onto the NEW class version inside the same
	 apply, so they ride the structural change's transaction (committed or aborted together with
	 it) rather than a separate post-apply step that could strand them."
	| refactoring accessors current |
	refactoring := self add: 'tally'.
	accessors := Array
		with: (Array with: 'tally' with: 'tally
^tally')
		with: (Array with: 'tally:' with: 'tally: aValue
tally := aValue').
	refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false accessors: accessors.
	current := UserGlobals at: #GsIVBase.
	self assert: (current instVarNames includes: #tally).
	self assert: (current includesSelector: #tally).
	self assert: (current includesSelector: #'tally:')
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyReportsAnAccessorThatCannotCompileAndInstallsNothing [
	"A getter/setter that will not compile is surfaced in `failed` -- which holds the commit back --
	 and is not installed: the mechanism that makes an add-with-accessors all-or-nothing."
	| refactoring result |
	refactoring := self add: 'tally'.
	result := refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false
		accessors: (Array with: (Array with: 'tally' with: 'tally
^ )( not parseable')).
	"failed non-empty -> the empty-array marker is absent"
	self deny: result includesSubstring: '"failed":[]'.
	self deny: ((UserGlobals at: #GsIVBase) includesSelector: #tally)
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyPreservesClassOptions [
	"The acted-on class's options must survive the new version (the bug the earlier engines had:
	 they passed options: #() and dropped them)."
	| optioned refactoring |
	optioned := Object
		_subclass: 'GsIVOpt'
		instVarNames: #('a')
		format: Object format
		classVars: #()
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals
		inClassHistory: nil
		description: ''
		options: #(#disallowGciStore).
	[refactoring := GsInstVarRefactoring class: optioned addInstVar: 'b'.
	 refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false.
	 self assert: ((UserGlobals at: #GsIVOpt) _optionsArray includes: #disallowGciStore)]
		ensure: [UserGlobals removeKey: #GsIVOpt ifAbsent: []]
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyEditsClassOptions [
	| optioned refactoring |
	optioned := Object
		_subclass: 'GsIVOpt2'
		instVarNames: #('a')
		format: Object format
		classVars: #()
		classInstVars: #()
		poolDictionaries: #()
		inDictionary: UserGlobals
		inClassHistory: nil
		description: ''
		options: #().
	[refactoring := GsInstVarRefactoring class: optioned addInstVar: 'b'.
	 refactoring applyDeselected: #() options: #('disallowGciStore') migrate: false deleteHistory: false.
	 self assert: ((UserGlobals at: #GsIVOpt2) _optionsArray includes: #disallowGciStore)]
		ensure: [UserGlobals removeKey: #GsIVOpt2 ifAbsent: []]
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyReparentsSubclassesKeepingOwnMethods [
	"Reshaping the base versions the whole subtree: every descendant is re-parented onto the new
	 version of its superclass and keeps its own methods."
	| ref |
	ref := self add: 'tally'.
	ref applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: self sub superclass == self base.
	self assert: (self sub includesSelector: #readSubOwn).
	self assert: (self sub includesSelector: #doubleCount).
	self assert: self leaf superclass == self sub.
	self assert: (self leaf includesSelector: #leafCount)
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyIgnoresDeselectionApplyingAllChanges [
	"An instance-variable add/remove is all-or-nothing: the shape edit and the descendant reparents
	 must move together, so a deselection is ignored and every staged change is still applied."
	| ref result |
	ref := self add: 'tally'.
	result := ref
		applyDeselected: #('bogus-id-1' 'bogus-id-2')
		options: nil
		migrate: false
		deleteHistory: false.
	self assert: result includesSubstring: '"applied":3'.
	self assert: (self base instVarNames includes: #tally).
	self assert: self sub superclass == self base
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testDeleteHistoryTrimsPriorVersionsToCurrent [
	"Applying versions the acted-on class, so its history gains the prior version;
	 deletePriorVersionsOf: (the delete-history step) then trims that history down to just the
	 current version. Exercised WITHOUT committing (setUp's fixture is abort-restored); the full
	 committing migrate / delete-history round trip is exercised via the GCI e2e, since it needs a
	 clean, committed transaction and so cannot run in a no-commit SUnit test."
	| refactoring current |
	refactoring := self add: 'tally'.
	refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false.
	current := self base.
	self assert: current classHistory size >= 2.

	refactoring deletePriorVersionsOf: current.
	self assert: current classHistory size equals: 1.
	self assert: (current classHistory at: 1) == current
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testMigrateAllInstancesNeverRaisesWithoutACommit [
	"migrateAllInstances must answer an Integer failure count and never propagate an exception --
	 that is what stops a partial migration failure (migrateInstancesTo: reports it in the RETURN
	 VALUE, not by raising) or a raise from being silently swallowed as a clean success. Here the
	 structural change is uncommitted, so migrateInstancesTo: raises (it needs a clean transaction)
	 and the method must CATCH and count it. The real apply commits before migrating; the full
	 migrate+commit round trip is exercised via GCI, which cannot run in a no-commit SUnit test."
	| ref result |
	ref := self add: 'tally'.
	ref applyDeselected: #() options: nil migrate: false deleteHistory: false.
	result := ref migrateAllInstances.

	self assert: (result isKindOf: Integer).
	self assert: result >= 0
]

{ #category : 'tests - apply' }
GsInstVarRefactoringTest >> testApplyRemoveDropsBrokenMethodsAndReportsThem [
	| refactoring result |
	refactoring := self remove: 'count'.
	result := refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false.
	"combine, doubleCount, leafCount reference count -> dropped; getOther survives."
	self assert: result includesSubstring: '"dropped":'.
	self assert: result includesSubstring: 'combine'.
	self assert: (self base compiledMethodAt: #combine environmentId: 0 otherwise: nil) isNil.
	self assert: (self base compiledMethodAt: #getOther environmentId: 0 otherwise: nil) notNil.
	self deny: (self base instVarNames includes: #count)
]

{ #category : 'tests - apply rollback' }
GsInstVarRefactoringTest >> testApplyStopsAtTheFirstFailure [
	"An add/remove is ALL-OR-NOTHING: each class is re-versioned under the NEW version of its
	 parent, so carrying on past a failure would version later classes onto a stale oldToNew entry
	 and leave a half-reshaped subtree. The apply must stop dead at the first failure.

	 The failure is provoked the only way a caller could hit it: the change set is staged (base,
	 sub, leaf, top-down), then the middle class disappears from the symbol list before apply, so
	 applyClassChange: raises 'Class not found' on it."
	| refactoring result |
	refactoring := self add: 'tally'.
	refactoring changeSet.  "stage while the whole hierarchy still exists"
	UserGlobals removeKey: #GsIVSub ifAbsent: [].
	result := refactoring applyDeselected: #() options: nil migrate: false deleteHistory: false.

	"The base (staged first) applied, the sub failed, and the leaf was never attempted -- before the
	 fix the loop ran on and versioned the leaf onto a stale parent."
	self assert: result includesSubstring: '"applied":1'.
	self assert: result includesSubstring: 'GsIVSub'.
	self deny: result includesSubstring: 'GsIVLeaf'.
	"...and the engine does NOT abort: it reports the partial state and leaves the transaction (and
	 therefore the fixture, which is uncommitted work of this session) exactly where it was."
	self assert: result includesSubstring: '"partiallyApplied":true'.
	self assert: (UserGlobals includesKey: #GsIVBase)
]

{ #category : 'tests - apply rollback' }
GsInstVarRefactoringTest >> testSuccessfulApplyReportsNoPartialApply [
	| result |
	result := (self add: 'tally') applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: '"partiallyApplied":false'.
	self assert: result includesSubstring: '"failed":[]'
]

{ #category : 'tests - json' }
GsInstVarRefactoringTest >> testOutOfScopeReportsWhetherTheSessionHasUncommittedChanges [
	"The committing options commit the WHOLE session transaction, so the client warns when the
	 session already holds other uncommitted work. setUp's fixture is uncommitted, so it does."
	| json |
	json := (self add: 'tally') outOfScopeJsonString.
	self assert: json includesSubstring: '"sessionHasUncommittedChanges":true'
]

{ #category : 'tests - apply rollback' }
GsInstVarRefactoringTest >> testSucceedingApplyStillReportsItsDroppedMethods [
	"A clean apply reports its dropped methods as usual and flags no partial apply."
	| result |
	result := (self remove: 'count') applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: 'combine'.
	self assert: result includesSubstring: '"partiallyApplied":false'
]

{ #category : 'tests - add shadowing' }
GsInstVarRefactoringTest >> testShadowScanIgnoresMethodsThatMerelyMentionTheName [
	"The scan pre-filters on the name appearing in the source before parsing. A method that only
	 SENDS a same-named message (or names it in a comment) declares nothing and must not be
	 reported -- the pre-filter must not turn into the answer."
	| ref |
	self compile: 'mentionsOnly "tally here" ^self class name' in: self sub.
	self compile: 'sendsIt ^self respondsTo: #tally' in: self sub.
	ref := self add: 'tally'.
	self assert: ref willNotRecompileSelectorCount equals: 0
]

{ #category : 'tests - shadowed class name' }
GsInstVarRefactoringTest >> testAddBindsTheNewVersionInTheActedOnClassOwnDictionary [
	"A dictionary EARLIER in the symbol list that binds the same class NAME must not receive the
	 reshaped class. `dictionaryForNewVersionOf:` used to resolve the target dictionary from the class's NAME and take
	 the first match, discarding the class object it was handed, so the new version was bound into
	 the decoy: the class the user acted on never gained the variable, and the decoy's own
	 same-named class was replaced by a copy of the acted-on one. It resolves by identity now (#396)."
	| decoy decoyClass json |
	decoy := SymbolDictionary new name: #GsIVShadowDict; yourself.
	System myUserProfile insertDictionary: decoy at: 1.
	[decoyClass := Object
		subclass: 'GsIVBase'
		instVarNames: #('decoyOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 json := (self add: 'tally') applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 "the whole change set applied -- nothing left half-done"
	 self assert: json includesSubstring: '"failed":[]'.
	 self deny: json includesSubstring: '"partiallyApplied":true'.
	 "the class the user acted on is the one that gains the variable"
	 self assert: ((UserGlobals at: #GsIVBase) instVarNames includes: #tally).
	 "and the same-named class in the shadowing dictionary is untouched"
	 self assert: (decoy at: #GsIVBase) == decoyClass]
		ensure: [System myUserProfile removeDictionaryAt: 1]
]

{ #category : 'tests - shadowed class name' }
GsInstVarRefactoringTest >> testAddIsCorrectWhenTheShadowingDictionaryComesAfterTheOwnOne [
	"The ordering control. Same two dictionaries, but the decoy is APPENDED after UserGlobals rather
	 than inserted before it, so name-first-match happens to be the acted-on class's own dictionary
	 and the reshape lands correctly. This passed even before the fix, which is what makes the
	 companion tests a statement about symbol-list ORDER rather than about a second dictionary
	 merely existing."
	| decoy decoyClass json |
	decoy := SymbolDictionary new name: #GsIVShadowDictAfter; yourself.
	System myUserProfile symbolList add: decoy.
	[decoyClass := Object
		subclass: 'GsIVBase'
		instVarNames: #('decoyOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 json := (self add: 'tally') applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 self assert: json includesSubstring: '"failed":[]'.
	 self assert: ((UserGlobals at: #GsIVBase) instVarNames includes: #tally).
	 self assert: (decoy at: #GsIVBase) == decoyClass]
		ensure: [System myUserProfile symbolList remove: decoy ifAbsent: []]
]

{ #category : 'tests - shadowed class name' }
GsInstVarRefactoringTest >> testAddBindsAReversionedSubclassInItsOwnDictionary [
	"The blast radius is not limited to the class the user picked. Adding an instance variable to the
	 base re-versions every subclass as well, and each of those new versions is bound through the
	 same `dictionaryForNewVersionOf:`. Here only the SUBCLASS name is shadowed and the acted-on base is not:
	 the base used to reshape correctly while GsIVSub's new version went into the decoy. See #396."
	| decoy decoyClass json |
	decoy := SymbolDictionary new name: #GsIVShadowSubDict; yourself.
	System myUserProfile insertDictionary: decoy at: 1.
	[decoyClass := Object
		subclass: 'GsIVSub'
		instVarNames: #('decoyOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 json := (self add: 'tally') applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 self assert: json includesSubstring: '"failed":[]'.
	 "`tally` is declared on the base, so the subclass INHERITS it -- instVarNames is own-only."
	 self assert: ((UserGlobals at: #GsIVSub) allInstVarNames includes: #tally).
	 "the observable of the re-version: the subclass is parented onto the base's NEW version"
	 self assert: (UserGlobals at: #GsIVSub) superclass == (UserGlobals at: #GsIVBase).
	 self assert: (decoy at: #GsIVSub) == decoyClass]
		ensure: [System myUserProfile removeDictionaryAt: 1]
]

{ #category : 'tests - shadowed class name' }
GsInstVarRefactoringTest >> testRemoveBindsTheNewVersionInTheActedOnClassOwnDictionary [
	"The remove half of the same defect -- both operations reshape through makeNewVersionOf:, so
	 both bind the result through dictionaryForNewVersionOf:."
	| decoy decoyClass json |
	decoy := SymbolDictionary new name: #GsIVShadowRemoveDict; yourself.
	System myUserProfile insertDictionary: decoy at: 1.
	[decoyClass := Object
		subclass: 'GsIVBase'
		instVarNames: #('decoyOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 json := (self remove: 'other') applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 self assert: json includesSubstring: '"failed":[]'.
	 self deny: ((UserGlobals at: #GsIVBase) instVarNames includes: #other).
	 self assert: (decoy at: #GsIVBase) == decoyClass]
		ensure: [System myUserProfile removeDictionaryAt: 1]
]

{ #category : 'tests - shadowed class name' }
GsInstVarRefactoringTest >> testAddWithAccessorsCompilesThemOntoTheActedOnClassNewVersion [
	"Accessors are compiled onto the new version via `oldToNew at: definingClass`, where
	 `definingClass` is the class the caller passed BY IDENTITY and `oldToNew` is keyed by whatever
	 the apply resolved from the change. While that resolution went by name and answered a
	 same-named class from another dictionary, the two never matched: the lookup missed, fell back
	 to the caller's class -- still the OLD version, without the new variable -- and every accessor
	 failed to compile with `undefined symbol`, leaving the refactoring PARTIALLY applied with its
	 reshape landed on the wrong class (#396).

	 This is the accessor path specifically; the other add tests here pass no accessors and so
	 never reached it."
	| decoy decoyClass accessors json |
	decoy := SymbolDictionary new name: #GsIVShadowAccessorDict; yourself.
	System myUserProfile insertDictionary: decoy at: 1.
	[decoyClass := Object
		subclass: 'GsIVBase'
		instVarNames: #('decoyOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 accessors := ((OrderedCollection new)
		add: (Array with: 'tally' with: 'tally
	^tally');
		add: (Array with: 'tally:' with: 'tally: aValue
	tally := aValue'); yourself) asArray.
	 json := (self add: 'tally')
		applyDeselected: #() options: nil migrate: false deleteHistory: false accessors: accessors.

	 "the accessors compiled -- nothing left half-applied"
	 self assert: json includesSubstring: '"failed":[]'.
	 self deny: json includesSubstring: '"partiallyApplied":true'.
	 self assert: ((UserGlobals at: #GsIVBase) instVarNames includes: #tally).
	 self assert: ((UserGlobals at: #GsIVBase) includesSelector: #tally).
	 self assert: ((UserGlobals at: #GsIVBase) includesSelector: #'tally:').
	 "and the shadowing dictionary's class gained neither the variable nor the accessors"
	 self assert: (decoy at: #GsIVBase) == decoyClass.
	 self deny: (decoyClass includesSelector: #tally)]
		ensure: [System myUserProfile removeDictionaryAt: 1]
]

{ #category : 'tests - unnamed dictionary' }
GsInstVarRefactoringTest >> withUnnamedDictionaryDo: aBlock [
	"A SymbolDictionary with NO name -- which is simply what `SymbolDictionary new` answers,
	 since a name only exists if someone sets one -- sitting AFTER UserGlobals on the symbol
	 list, each holding its own GsIVNoName. Evaluates aBlock with the UserGlobals class, the
	 unnamed dictionary's class, and the dictionary, then cleans up."
	| sl at decoy mine theirs |
	sl := System myUserProfile symbolList.
	at := sl size + 1.
	decoy := SymbolDictionary new.
	System myUserProfile insertDictionary: decoy at: at.
	[mine := Object
		subclass: 'GsIVNoName'
		instVarNames: #('own')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: UserGlobals.
	 theirs := Object
		subclass: 'GsIVNoName'
		instVarNames: #('own')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 aBlock value: mine value: theirs value: decoy]
		ensure: [
			UserGlobals removeKey: #GsIVNoName ifAbsent: [].
			System myUserProfile removeDictionaryAt: at]
]

{ #category : 'tests - unnamed dictionary' }
GsInstVarRefactoringTest >> testAddReachesTheClassInAnUnnamedDictionary [
	"A change recorded only the dictionary's NAME, so a class in a nameless dictionary recorded
	 nil -- and nil is the compatibility path, first-match across the symbol list. That is the
	 same-named class in UserGlobals. The targeted class was left untouched and an unrelated one
	 was re-versioned, silently. A name cannot identify a dictionary that has none. See #396."
	self withUnnamedDictionaryDo: [:mine :theirs :decoy | | json |
		json := (GsInstVarRefactoring class: theirs addInstVar: 'newOne')
			applyDeselected: #() options: nil migrate: false deleteHistory: false.
		self assert: json includesSubstring: '"failed":[]'.
		"the class in the unnamed dictionary is the one that gained the variable"
		self assert: ((decoy at: #GsIVNoName) instVarNames collect: [:e | e asString])
			includesItem: 'newOne'.
		"and UserGlobals' same-named class was not touched at all"
		self deny: ((UserGlobals at: #GsIVNoName) instVarNames collect: [:e | e asString])
			includesItem: 'newOne'.
		self assert: (UserGlobals at: #GsIVNoName) == mine]
]

{ #category : 'tests - shadowed lineage' }
GsInstVarRefactoringTest >> withShadowedLineageDo: aBlock [
	"A lineage shadow: UserGlobals holds GsIVTwin, and a dictionary AHEAD of it in the symbol
	 list holds a DIFFERENT GsIVTwin that is a subclass of the first. Legal in GemStone, and the
	 shape that broke the ivar refactorings -- the bookkeeping was keyed by class name, so the
	 subclass was handed its parent''s ivar list. Evaluates aBlock with the two classes and
	 cleans the dictionary up."
	| decoy parent child |
	decoy := SymbolDictionary new name: #GsIVShadowDict; yourself.
	System myUserProfile insertDictionary: decoy at: 1.
	[parent := Object
		subclass: 'GsIVTwin'
		instVarNames: #('parentOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: UserGlobals.
	 child := parent
		subclass: 'GsIVTwin'
		instVarNames: #('childOwn')
		classVars: #() classInstVars: #() poolDictionaries: #()
		inDictionary: decoy.
	 self compile: 'parentSees ^parentOwn' in: parent.
	 self compile: 'childSees ^childOwn' in: child.
	 aBlock value: parent value: child]
		ensure: [
			UserGlobals removeKey: #GsIVTwin ifAbsent: [].
			System myUserProfile removeDictionaryAt: 1]
]

{ #category : 'tests - shadowed lineage' }
GsInstVarRefactoringTest >> testAddKeepsAShadowedSubclassOwnInstVars [
	"Adding an ivar to the parent must not push the parent''s list onto the same-named child.
	 It used to: newIvarLists was keyed by class NAME, both classes answer 'GsIVTwin', and the
	 child was rebuilt with #('parentOwn' 'newOne') -- which duplicates the inherited parentOwn
	 and raises error 2271, leaving the parent re-versioned and the child stranded on the
	 parent''s OLD version. See #396."
	self withShadowedLineageDo: [:parent :child | | json newParent newChild |
		json := (GsInstVarRefactoring class: parent addInstVar: 'newOne')
			applyDeselected: #() options: nil migrate: false deleteHistory: false.
		self assert: json includesSubstring: '"failed":[]'.
		newParent := UserGlobals at: #GsIVTwin.
		newChild := (System myUserProfile symbolList at: 1) at: #GsIVTwin.
		"the parent got the new variable"
		self assert: (newParent instVarNames collect: [:e | e asString]) includesItem: 'newOne'.
		"the child kept its OWN list, and did not inherit a duplicate"
		self assert: (newChild instVarNames collect: [:e | e asString]) = #('childOwn').
		self assert: (newChild allInstVarNames collect: [:e | e asString]) includesItem: 'newOne'.
		self assert: (newChild allInstVarNames select: [:e | e asString = 'parentOwn']) size = 1.
		"and it hangs off the parent''s NEW version, not the superseded one"
		self assert: newChild superclass == newParent.
		self deny: newChild superclass == parent]
]

{ #category : 'tests - shadowed lineage' }
GsInstVarRefactoringTest >> testAddStagesAnEditForTheParentAndAReparentForTheShadowedChild [
	"The preview must show what will actually happen: the parent''s definition is edited, the
	 same-named child is only re-parented. Keyed by name, isEditedClassNamed: answered true for
	 both and the child got a second classDefinitionEdit -- two rows the user cannot tell apart."
	self withShadowedLineageDo: [:parent :child | | cs edits reparents |
		cs := (GsInstVarRefactoring class: parent addInstVar: 'newOne') changeSet.
		edits := cs changes select: [:c | c kind = #classDefinitionEdit].
		reparents := cs changes select: [:c | c kind = #classReparent].
		self assert: edits size = 1.
		self assert: reparents size = 1.
		self assert: (edits first className asString) = 'GsIVTwin'.
		self assert: (reparents first className asString) = 'GsIVTwin'.
		"the two rows are told apart by their dictionary, which is the only thing that differs"
		self assert: (edits first dictName asString) = 'UserGlobals'.
		self assert: (reparents first dictName asString) = 'GsIVShadowDict']
]

{ #category : 'tests - shadowed lineage' }
GsInstVarRefactoringTest >> testAddGivesAShadowedChildItsOwnOptionsNotTheEditedOnes [
	"Options the user edits belong to the class they acted on. optionsForApply: matched the
	 acted-on class by NAME, so a same-named child was rebuilt with options the user chose for a
	 class they never touched."
	self withShadowedLineageDo: [:parent :child | | json newChild |
		json := (GsInstVarRefactoring class: parent addInstVar: 'newOne')
			applyDeselected: #() options: #('selfCanBeSpecial') migrate: false deleteHistory: false.
		self assert: json includesSubstring: '"failed":[]'.
		newChild := (System myUserProfile symbolList at: 1) at: #GsIVTwin.
		self deny: ((newChild _optionsArray ifNil: [#()]) collect: [:e | e asString])
			includesItem: 'selfCanBeSpecial'.
		"and the class the user DID act on got them"
		self assert: (((UserGlobals at: #GsIVTwin) _optionsArray ifNil: [#()]) collect: [:e | e asString])
			includesItem: 'selfCanBeSpecial']
]

{ #category : 'tests - shadowed lineage' }
GsInstVarRefactoringTest >> testRemoveKeepsAShadowedSubclassOwnInstVars [
	"The remove path shares the same bookkeeping as add, and broke the same way."
	self withShadowedLineageDo: [:parent :child | | json newParent newChild |
		json := (GsInstVarRefactoring class: parent removeInstVar: 'parentOwn')
			applyDeselected: #() options: nil migrate: false deleteHistory: false.
		newParent := UserGlobals at: #GsIVTwin.
		newChild := (System myUserProfile symbolList at: 1) at: #GsIVTwin.
		self assert: (newParent instVarNames collect: [:e | e asString]) = #().
		self assert: (newChild instVarNames collect: [:e | e asString]) = #('childOwn').
		self assert: newChild superclass == newParent]
]

{ #category : 'tests - two dictionaries of one name' }
GsInstVarRefactoringTest >> sameNamedDictionaries [
	"Two dictionaries sharing a NAME, appended to the symbol list in order, each binding its own
	 GsIVDup. A name can only ever reach the first of them; the second is addressable by the
	 dictionary object, or by its SymbolList index, and by nothing else. Callers remove them with
	 #removeSameNamedDictionaries: in an ensure:."
	| first second |
	first := SymbolDictionary new name: #GsIVDupDict; yourself.
	second := SymbolDictionary new name: #GsIVDupDict; yourself.
	System myUserProfile symbolList add: first; add: second.
	(Array with: first with: second) do: [:d |
		Object
			subclass: 'GsIVDup'
			instVarNames: #('dupOwn')
			classVars: #() classInstVars: #() poolDictionaries: #()
			inDictionary: d].
	^Array with: first with: second
]

{ #category : 'tests - two dictionaries of one name' }
GsInstVarRefactoringTest >> removeSameNamedDictionaries: dicts [
	"By identity: two empty dictionaries of one name can compare equal."
	| sl |
	sl := System myUserProfile symbolList.
	dicts do: [:d | | idx |
		idx := 0.
		1 to: sl size do: [:i | (sl at: i) == d ifTrue: [idx := i]].
		idx > 0 ifTrue: [System myUserProfile removeDictionaryAt: idx]]
]

{ #category : 'tests - two dictionaries of one name' }
GsInstVarRefactoringTest >> testAddReshapesTheClassInTheSecondOfTwoSameNamedDictionaries [
	"Two dictionaries can share a name, and each can bind its own class of one name. A change
	 staged against the SECOND one's class has to be applied there.

	 A change records the dictionary it was computed in. Recorded as a NAME, the symbol list could
	 only resolve it to the FIRST of the two, and the apply would reshape a class the user never
	 chose while reporting success. GsRefactoringChange >> dict pins the dictionary OBJECT, so this
	 holds today; it guards that pinning, since nothing on screen would show it breaking."
	| dicts second acted json |
	dicts := self sameNamedDictionaries.
	second := dicts last.
	[acted := second at: #GsIVDup.
	 json := (GsInstVarRefactoring class: acted addInstVar: 'tally')
		applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 self assert: json includesSubstring: '"failed":[]'.
	 self deny: json includesSubstring: '"partiallyApplied":true'.
	 self assert: ((second at: #GsIVDup) instVarNames collect: [:e | e asString])
		includesItem: 'tally']
		ensure: [self removeSameNamedDictionaries: dicts]
]

{ #category : 'tests - two dictionaries of one name' }
GsInstVarRefactoringTest >> testAddLeavesTheFirstOfTwoSameNamedDictionariesAlone [
	"The other half of the same apply, and the one that reads as damage rather than as a no-op:
	 a class nobody asked about must not gain an instance variable."
	| dicts first second untouched |
	dicts := self sameNamedDictionaries.
	first := dicts first.
	second := dicts last.
	[untouched := first at: #GsIVDup.
	 (GsInstVarRefactoring class: (second at: #GsIVDup) addInstVar: 'tally')
		applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 self assert: (first at: #GsIVDup) == untouched.
	 self deny: ((first at: #GsIVDup) instVarNames collect: [:e | e asString])
		includesItem: 'tally']
		ensure: [self removeSameNamedDictionaries: dicts]
]

{ #category : 'tests - two dictionaries of one name' }
GsInstVarRefactoringTest >> testRemoveReshapesTheClassInTheSecondOfTwoSameNamedDictionaries [
	"The remove half. Both operations reshape through the same staging, so both record the
	 dictionary the same way -- and a regression in it would reach the same wrong one."
	| dicts first second untouched |
	dicts := self sameNamedDictionaries.
	first := dicts first.
	second := dicts last.
	[untouched := first at: #GsIVDup.
	 (GsInstVarRefactoring class: (second at: #GsIVDup) removeInstVar: 'dupOwn')
		applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 self assert: ((second at: #GsIVDup) instVarNames collect: [:e | e asString]) = #().
	 self assert: ((first at: #GsIVDup) instVarNames collect: [:e | e asString]) = #('dupOwn').
	 self assert: (first at: #GsIVDup) == untouched]
		ensure: [self removeSameNamedDictionaries: dicts]
]

{ #category : 'tests - two dictionaries of one name' }
GsInstVarRefactoringTest >> testTheReshapedClassStaysBoundInItsOwnDictionary [
	"Reshaping makes a NEW class version and binds it. Bound by name, it would land in the first
	 dictionary of that name -- replacing that dictionary's own class and leaving the acted-on
	 dictionary still binding the old version, so the refactoring would appear to have done
	 nothing where it was asked and something unasked-for elsewhere."
	| dicts second before |
	dicts := self sameNamedDictionaries.
	second := dicts last.
	[before := second at: #GsIVDup.
	 (GsInstVarRefactoring class: before addInstVar: 'tally')
		applyDeselected: #() options: nil migrate: false deleteHistory: false.

	 "a new version, bound where the class it came from was bound"
	 self deny: (second at: #GsIVDup) == before.
	 self assert: ((second at: #GsIVDup) classHistory includes: before)]
		ensure: [self removeSameNamedDictionaries: dicts]
]

{ #category : 'fixture' }
GsInstVarRefactoringTest >> removeAll: someNames [
	^GsInstVarRefactoring class: self base removeInstVars: someNames
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testRemoveSeveralStagesOneDefinitionEditWithoutAnyOfThem [
	| changes edits |
	changes := (self removeAll: #('count' 'other')) changeSet changes.
	edits := changes select: [:c | c kind = #classDefinitionEdit].
	self assert: edits size equals: 1.
	self deny: edits first newSource includesSubstring: 'count'.
	self deny: edits first newSource includesSubstring: 'other'
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testRemoveSeveralVersionsEachClassOnce [
	"Two names are one reshape: the subtree is versioned once, exactly as for one name."
	self
		assert: (self removeAll: #('count' 'other')) changeSet size
		equals: (self remove: 'count') changeSet size
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testRemoveSeveralCountsAMethodUsingTwoOfThemOnce [
	"combine reads both count and other; it is one method that will not recompile, not two.
	 The others: getOther (other), doubleCount and leafCount (count)."
	| refactoring json |
	refactoring := self removeAll: #('count' 'other').
	self assert: refactoring decline isNil.
	self assert: refactoring willNotRecompileSelectorCount equals: 4.
	json := refactoring willNotRecompileJsonString.
	self assert: (json indexOfSubCollection: 'combine') > 0.
	self assert: (json indexOfSubCollection: 'combine' startingAt: (json indexOfSubCollection: 'combine') + 1) equals: 0.
	self assert: json includesSubstring: 'getOther'
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testRemoveSeveralDeclinesNamingTheOneTheClassDoesNotDeclare [
	"subOwn belongs to the subclass, so the base cannot remove it; nothing is removed."
	| refactoring |
	refactoring := self removeAll: #('count' 'subOwn').
	self assert: refactoring decline notNil.
	self assert: refactoring decline includesSubstring: 'subOwn'.
	self assert: refactoring changeSet isEmpty
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testRemoveDeclinesANameGivenTwice [
	self assert: (self removeAll: #('count' 'count')) decline includesSubstring: 'more than once'
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testRemoveDeclinesWhenNoNameIsGiven [
	self assert: (self removeAll: #()) decline notNil
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testApplyRemoveSeveralMakesOneNewVersion [
	| historyBefore result |
	historyBefore := self base classHistory size.
	result := (self removeAll: #('count' 'other'))
		applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: '"failed":[]'.
	self assert: self base classHistory size equals: historyBefore + 1.
	self deny: (self base instVarNames includes: #count).
	self deny: (self base instVarNames includes: #other).
	"The subclass keeps its own variable, re-parented under the one new version."
	self assert: (self sub instVarNames includes: #subOwn).
	self assert: self sub superclass == self base
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testAddSeveralAppendsThemAllInOrder [
	| result names |
	result := (GsInstVarRefactoring class: self base addInstVars: #('tally' 'limit'))
		applyDeselected: #() options: nil migrate: false deleteHistory: false.
	self assert: result includesSubstring: '"failed":[]'.
	names := (self base instVarNames collect: [:e | e asString]) asArray.
	self assert: names equals: #('count' 'other' 'tally' 'limit')
]

{ #category : 'tests - several variables' }
GsInstVarRefactoringTest >> testAddSeveralDeclinesWhenAnyNameIsTaken [
	| refactoring |
	refactoring := GsInstVarRefactoring class: self base addInstVars: #('tally' 'count').
	self assert: refactoring decline includesSubstring: 'count'.
	self assert: refactoring changeSet isEmpty
]
