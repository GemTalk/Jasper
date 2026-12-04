import { describe, it, expect } from 'vitest';
import { approvalNeededFor, Approvals, callKey, commitSentBy } from '../assistantGuard';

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
  ])('is not seen in %s', (code) => {
    expect(commitSentBy(code)).toBeUndefined();
  });
});

describe('what the Jasper Assistant needs approval for', () => {
  it('names each commit, abort and delete in plain words', () => {
    expect(
      [
        approvalNeededFor('commit', {}),
        approvalNeededFor('abort', {}),
        approvalNeededFor('delete_class', { className: 'Order', dictionaryName: 'UserGlobals' }),
        approvalNeededFor('delete_method', { className: 'Order', isMeta: true, selector: 'new' }),
        approvalNeededFor('remove_dictionary', { dictionaryName: 'Scratch' }),
      ].map((item) => item?.summary),
    ).toEqual([
      'Commit the transaction',
      'Abort the transaction, discarding every uncommitted change',
      'Delete class Order from UserGlobals',
      'Delete method Order class>>new',
      'Remove dictionary Scratch',
    ]);
  });

  it('shows the code of a tool that would run a commit or abort', () => {
    for (const [tool, args] of [
      ['execute_code', { code: 'System commitTransaction' }],
      ['show_table_in_jasper', { title: 't', code: 'System commit. #()' }],
      ['compile_class_definition', { source: "Object subclass: 'A'. System commitTransaction" }],
      ['eval_python', { source: 'System.commit_transaction()' }],
    ] as const) {
      const item = approvalNeededFor(tool, args);

      expect(item?.summary, tool).toMatch(/^Run code that commits or aborts \(it sends /);
      expect(item?.code, tool).toBe('code' in args ? args.code : args.source);
    }
  });

  it('needs none for code that does not commit, or for compiling a method that does', () => {
    expect(approvalNeededFor('execute_code', { code: '3 + 4' })).toBeUndefined();
    expect(
      approvalNeededFor('compile_method', { source: 'save\n  System commitTransaction' }),
    ).toBeUndefined();
  });
});

describe('approvals given ahead', () => {
  it('match a call whatever order its arguments are written in', () => {
    expect(callKey('delete_class', { className: 'A', dictionaryName: 'D' })).toBe(
      callKey('delete_class', { dictionaryName: 'D', className: 'A' }),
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
