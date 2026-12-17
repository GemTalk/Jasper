import { describe, it, expect } from 'vitest';
import {
  approvalNeededFor,
  Approvals,
  callKey,
  codeChangeSentBy,
  commitSentBy,
} from '../assistantGuard';

describe('code that commits or aborts', () => {
  it.each([
    ['System commitTransaction', 'commitTransaction'],
    ['System commit', 'commit'],
    ['System abortTransaction', 'abortTransaction'],
    ['System beginTransaction', 'beginTransaction'],
    ['System commitAndReleaseLocks', 'commitAndReleaseLocks'],
    ['System disableCommitsUntilAbortWithReason: nil', 'disableCommitsUntilAbortWithReason'],
    ['System perform: #commitTransaction', 'commitTransaction'],
    ['System _localCommit: 0', '_localCommit'],
    ['(System respondsTo: #commit) ifTrue: [System commit]', 'commit'],
    ['(System class compiledMethodAt: #commit) _executeInContext: System', 'commit'],
    ['System.commit_transaction()', 'commit_transaction'],
  ])('is seen in %s', (code, selector) => {
    expect(commitSentBy(code)).toBe(selector);
  });

  it.each([
    'UserGlobals at: #x put: 42',
    '"commit this later" 3 + 4',
    'System needsCommit',
    'System commitsDisabled',
    "Transcript show: 'Transaction committed'",
    'System class canUnderstand: #commitTransaction',
    "System respondsTo: #'abortTransaction'",
    'ClassOrganizer new sendersOf: #commitTransaction',
  ])('is not seen in %s', (code) => {
    expect(commitSentBy(code)).toBeUndefined();
  });
});

describe('code that compiles or deletes code', () => {
  it.each([
    ["Order compileMethod: 'total ^0' category: 'x'", 'compileMethod:'],
    ["Order compile: 'total ^0'", 'compile:'],
    ['Order compileAccessingMethodsFor: #(qty)', 'compileAccessingMethodsFor:'],
    ["Object subclass: 'Order' instVarNames: #() classVars: #()", 'subclass:'],
    ["Object byteSubclass: 'Blob' classVars: #()", 'byteSubclass:'],
    ['Order removeSelector: #total', 'removeSelector:'],
    ['Order class removeAllMethods', 'removeAllMethods'],
    ["Order removeCategory: 'old'", 'removeCategory:'],
    ['UserGlobals removeKey: #Order', 'removeKey:'],
    ['Order perform: #compile: with: src', 'compile:'],
    ["(Object class canUnderstand: #subclass:) ifTrue: [Object subclass: 'Order']", 'subclass:'],
    ['Order.removeSelector_(#total)', 'removeSelector_'],
    ['Order class compileMissingAccessingMethods', 'compileMissingAccessingMethods'],
  ])('is seen in %s', (code, selector) => {
    expect(codeChangeSentBy(code)).toBe(selector);
  });

  it.each([
    'Order compiledMethodAt: #total',
    'Order subclasses size',
    'Order selectors',
    'Order sourceCodeAt: #total',
    'Order isSubclassOf: Object',
    'Object class canUnderstand: #subclass:instVarNames:classVars:classInstVars:poolDictionaries:inDictionary:',
    "Object class canUnderstand: #'subclass:instVarNames:'",
    'Order class includesSelector: #removeSelector:',
    'Behavior sourceCodeAt: #compileMethod:dictionaries:category:',
    'myDictionary removeKey: #total',
    "Transcript show: 'compile it, then removeSelector: it'",
    '"Order removeSelector: #total" 3 + 4',
  ])('is not seen in %s', (code) => {
    expect(codeChangeSentBy(code)).toBeUndefined();
  });
});

describe('what the Jasper Assistant needs approval for', () => {
  it('names each commit, abort and dictionary removal in plain words', () => {
    expect(
      [
        approvalNeededFor('commit', {}),
        approvalNeededFor('abort', {}),
        approvalNeededFor('remove_dictionary', { dictionaryName: 'Scratch' }),
      ].map((item) => item?.summary),
    ).toEqual([
      'Commit the transaction',
      'Abort the transaction, discarding every uncommitted change',
      'Remove dictionary Scratch',
    ]);
  });

  it('shows the code of a tool that would run a commit or abort', () => {
    for (const [tool, args] of [
      ['execute_code', { code: 'System commitTransaction' }],
      ['show_table_in_jasper', { title: 't', code: 'System commit. #()' }],
      ['eval_python', { source: 'System.commit_transaction()' }],
    ] as const) {
      const item = approvalNeededFor(tool, args);

      expect(item?.summary, tool).toMatch(/^Run code that commits or aborts \(it sends /);
      expect(item?.code, tool).toBe('code' in args ? args.code : args.source);
    }
  });

  it('shows the code of a tool that would compile or delete code', () => {
    const code = 'Order removeSelector: #total';

    const item = approvalNeededFor('execute_code', { code });

    expect(item).toEqual({
      summary: 'Run code that compiles or deletes code (it sends removeSelector:)',
      code,
    });
  });

  it('needs none for code that neither commits nor changes code', () => {
    expect(approvalNeededFor('execute_code', { code: 'Order selectors size' })).toBeUndefined();
  });
});

describe('approvals given ahead', () => {
  it('match a call whatever order its arguments are written in', () => {
    expect(callKey('remove_dictionary', { dictionaryName: 'D', force: true })).toBe(
      callKey('remove_dictionary', { force: true, dictionaryName: 'D' }),
    );
  });

  it('each allow one call only', () => {
    const approvals = new Approvals();
    const key = callKey('commit', {});

    approvals.grant(key);

    expect(approvals.take(key)).toBe(true);
    expect(approvals.take(key)).toBe(false);
  });
});
