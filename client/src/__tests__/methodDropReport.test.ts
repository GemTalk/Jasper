import { describe, it, expect } from 'vitest';
import { methodDropReport, readableStoneReason } from '../methodDropReport';

/**
 * The notice after dropping several methods, when some of them did not go through. It has to
 * say, in one line VS Code will show, which methods went and which did not and why.
 */

const method = (selector: string, isMeta = false) => ({ selector, isMeta });

describe('the notice after a drop that partly failed', () => {
  it('says how many went, names them, then names the rest under their reason', () => {
    expect(
      methodDropReport({
        verb: 'copy',
        from: 'AutoCommitProbe',
        to: 'DemoProduct',
        done: [method('name')],
        failed: [
          { ...method('bump'), reason: 'undefined symbol count' },
          { ...method('count'), reason: 'undefined symbol count' },
          { ...method('setName:'), reason: 'undefined symbol count' },
        ],
      }),
    ).toBe(
      'Copied 1 of 4 methods from AutoCommitProbe to DemoProduct: #name. ' +
        'Not copied: #bump, #count, #setName: (undefined symbol count).',
    );
  });

  it('groups the methods that failed for the same reason, and keeps each reason once', () => {
    const text = methodDropReport({
      verb: 'copy',
      from: 'Source',
      to: 'Target',
      done: [],
      failed: [
        { ...method('a'), reason: 'undefined symbol x' },
        { ...method('b'), reason: 'Method not found: b' },
        { ...method('c'), reason: 'undefined symbol x' },
      ],
    });

    expect(text).toContain('Not copied: #a, #c (undefined symbol x); #b (Method not found: b).');
  });

  it('says none went when every one failed', () => {
    expect(
      methodDropReport({
        verb: 'copy',
        from: 'AutoCommitProbe',
        to: 'DemoClient',
        done: [],
        failed: [{ ...method('bump'), reason: 'undefined symbol count' }],
      }),
    ).toBe(
      'Copied 0 of 1 method from AutoCommitProbe to DemoClient. ' +
        'Not copied: #bump (undefined symbol count).',
    );
  });

  it('marks a class-side method', () => {
    const text = methodDropReport({
      verb: 'copy',
      from: 'Source',
      to: 'Target',
      done: [method('new', true)],
      failed: [{ ...method('make', true), reason: 'boom' }],
    });

    expect(text).toContain(': class #new.');
    expect(text).toContain('Not copied: class #make (boom).');
  });

  it('words a move to a method category the same way', () => {
    expect(
      methodDropReport({
        verb: 'move',
        from: 'Account',
        to: "'accessing'",
        done: [method('one'), method('three')],
        failed: [{ ...method('two'), reason: 'cannot move two' }],
      }),
    ).toBe(
      "Moved 2 of 3 methods from Account to 'accessing': #one, #three. " +
        'Not moved: #two (cannot move two).',
    );
  });
});

describe('a GemStone error as the notice shows it', () => {
  it("drops GemStone's own class-and-number preamble and the doubled spaces", () => {
    expect(
      readableStoneReason('a CompileError occurred (error 1001), undefined symbol  count'),
    ).toBe('undefined symbol count');
  });

  it('drops the preamble when the class name leads the message too', () => {
    expect(
      readableStoneReason(
        "MessageNotUnderstood: a MessageNotUnderstood occurred (error 2010), a SmallInteger does not understand  #'foo'",
      ),
    ).toBe("a SmallInteger does not understand #'foo'");
  });

  it('leaves any other message as it is, without a trailing full stop', () => {
    expect(readableStoneReason('Method not found: two.')).toBe('Method not found: two');
  });
});
