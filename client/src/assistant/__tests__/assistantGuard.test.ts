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

describe('quote characters inside strings and character literals', () => {
  const csv = [
    '"Build the CSV"',
    '| name ws |',
    `name := 'say "hi"'.`,
    'ws := WriteStream on: String new.',
    `ws nextPutAll: (name copyReplaceAll: '"' with: '""').`,
    'System commitTransaction.',
    '"Answer its size"',
    'ws contents size',
  ].join('\n');

  it.each([
    ['a " inside a string, before a later comment', csv],
    ['a $" character, before a later comment', 'c := $". System commitTransaction. "done" c'],
    ["a $' character", "c := $'. System commitTransaction. c = $' ifTrue: [1]"],
    ["a '' inside a string", `s := 'it''s "x'. System commitTransaction. "done" s`],
  ])('do not hide a commit after %s', (_, code) => {
    expect(commitSentBy(code)).toBe('commitTransaction');
  });

  it.each([
    ["a $' character", "s := String with: $'. Object subclass: 'Note'", 'subclass:'],
    ['a $" character', 'c := $". Order removeSelector: #total. "done" c', 'removeSelector:'],
    ["a '' inside a string", "s := 'it''s'. Order removeSelector: #total", 'removeSelector:'],
  ])('do not hide a code change after %s', (_, code, selector) => {
    expect(codeChangeSentBy(code)).toBe(selector);
  });

  it('do not turn a comment into code that commits', () => {
    expect(commitSentBy(`s := '"'. "System commitTransaction" s size`)).toBeUndefined();
  });

  it('do not turn a string into code that changes code', () => {
    expect(
      codeChangeSentBy("c = $' ifTrue: [Transcript show: 'then removeSelector: it']"),
    ).toBeUndefined();
  });

  it('do not let a quote that is never closed hide what follows it', () => {
    expect(codeChangeSentBy("Order.removeSelector_('total')  # it's gone")).toBe('removeSelector_');
    expect(codeChangeSentBy("x = 1  # it's\nOrder.removeSelector_(sel)")).toBe('removeSelector_');
  });

  it('still see a commit whose selector is written as a string', () => {
    expect(commitSentBy("System perform: 'commitTransaction' asSymbol")).toBe('commitTransaction');
  });
});

describe('Python the Assistant runs', () => {
  const python = (source: string) => approvalNeededFor('eval_python', { source })?.summary;

  it('needs approval for a commit after an apostrophe in a comment and a quote in a string', () => {
    const source = [
      "# it's the nightly total",
      'label = "don\'t"',
      'System.commitTransaction()',
      'print("done")',
    ].join('\n');

    expect(python(source)).toBe('Run code that commits or aborts (it sends commitTransaction)');
  });

  it('needs approval for a commit named in a string', () => {
    expect(python('getattr(System, "commitTransaction")()')).toBe(
      'Run code that commits or aborts (it sends commitTransaction)',
    );
  });

  it('needs approval for a code change after an apostrophe in a comment', () => {
    const source = ["# it's", 'x = "don\'t"', 'Order.removeSelector_(sel)', 'print("done")'].join(
      '\n',
    );

    expect(python(source)).toBe(
      'Run code that compiles or deletes code (it sends removeSelector_)',
    );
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
