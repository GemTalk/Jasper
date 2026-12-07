import { describe, it, expect } from 'vitest';
import { describeRedefinition } from '../classRedefinitionNotice';
import { ClassRedefinition, parseRedefinition } from '../queries/redefineClass';

const result = (changes: Partial<ClassRedefinition> = {}): ClassRedefinition => ({
  className: 'Account',
  newVersion: true,
  oldDefinition: '',
  newDefinition: '',
  reversionedSubclasses: [],
  notCopied: [],
  notReversioned: [],
  ...changes,
});

const notCopied = (selector: string, isMeta = false) => ({
  className: 'Account',
  isMeta,
  selector,
  offset: 0,
  reason: 'undefined symbol: balance',
  source: `${selector}\n  ^ balance`,
});

describe('the notice after a class definition save', () => {
  it('adds nothing when the save made no new version', () => {
    expect(describeRedefinition(result({ newVersion: false }))).toEqual({
      detail: '',
      warn: false,
    });
  });

  it('says the methods were copied, as information, when everything came across', () => {
    const notice = describeRedefinition(result());
    expect(notice.warn).toBe(false);
    expect(notice.detail).toContain('its methods were copied to it');
  });

  it('names the subclasses that were given new versions, in singular or plural', () => {
    expect(describeRedefinition(result({ reversionedSubclasses: ['Savings'] })).detail).toContain(
      'Its subclass Savings was given a new version too, with its methods.',
    );
    expect(
      describeRedefinition(result({ reversionedSubclasses: ['Savings', 'Isa'] })).detail,
    ).toContain('Its subclasses Savings, Isa were given new versions too, with their methods.');
  });

  it('warns, naming each method left on the earlier version with its compiler error', () => {
    const notice = describeRedefinition(
      result({ notCopied: [notCopied('balance'), notCopied('open', true)] }),
    );
    expect(notice.warn).toBe(true);
    expect(notice.detail).toContain(
      '2 methods do not compile on the new version and stay only on the earlier one: ' +
        'Account>>balance (undefined symbol: balance), ' +
        'Account class>>open (undefined symbol: balance).',
    );
  });

  it('lists the first few methods and counts the rest, so the notice stays readable', () => {
    const many = Array.from({ length: 5 }, (_v, i) => notCopied(`m${i}`));
    expect(describeRedefinition(result({ notCopied: many })).detail).toContain(
      'Account>>m2 (undefined symbol: balance) and 2 more.',
    );
  });

  it('warns that a subclass which could not be given a new version still inherits from the old class', () => {
    const notice = describeRedefinition(
      result({ notReversioned: [{ className: 'Savings', reason: 'no write permission' }] }),
    );
    expect(notice.warn).toBe(true);
    expect(notice.detail).toContain(
      'Savings could not be given a new version (no write permission), so it still inherits from the earlier Account.',
    );
  });
});

describe("reading the definition save's answer", () => {
  it('reads every kind of line the save writes', () => {
    const raw = [
      'Account',
      'newVersion',
      "definitions\tObject subclass: 'Account'\\u000A  instVarNames: #( x)\tObject subclass: 'Account'",
      'reversioned\tSavings',
      'notCopied\tAccount\t1\topen\t9\tundefined symbol: x\topen\\u000A  ^ x \\\\\\\\ 2',
      'notReversioned\tIsa\tno write permission',
      '',
    ].join('\n');
    expect(parseRedefinition(raw)).toEqual({
      className: 'Account',
      newVersion: true,
      oldDefinition: "Object subclass: 'Account'\n  instVarNames: #( x)",
      newDefinition: "Object subclass: 'Account'",
      reversionedSubclasses: ['Savings'],
      notCopied: [
        {
          className: 'Account',
          isMeta: true,
          selector: 'open',
          offset: 9,
          reason: 'undefined symbol: x',
          source: 'open\n  ^ x \\\\ 2',
        },
      ],
      notReversioned: [{ className: 'Isa', reason: 'no write permission' }],
    });
  });

  it('reads a save that made no new version as the class name alone', () => {
    expect(parseRedefinition('Account\n')).toEqual(result({ newVersion: false }));
  });
});
