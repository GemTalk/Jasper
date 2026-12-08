import { describe, it, expect } from 'vitest';
import { parseRedefinition, redefineClass } from '../redefineClass';

describe('saving a class definition', () => {
  const sentCode = (): string => {
    let sent = '';
    redefineClass(
      (code) => {
        sent = code;
        return 'JfpAccount\n';
      },
      "Object subclass: 'JfpAccount' instVarNames: #(a) inDictionary: UserGlobals",
      'JfpAccount',
      'UserGlobals',
    );
    return sent;
  };

  it('builds the class index once for a whole subclass tree, however deep', () => {
    expect(sentCode().match(/ClassOrganizer new/g)).toHaveLength(1);
  });

  it('never asks a class for its subclasses, which builds a whole-image index each time', () => {
    expect(sentCode()).not.toMatch(/\bsubclasses\b/);
  });
});

describe('reading what a class definition save did', () => {
  it('answers a plain save, with no new version, as having changed nothing else', () => {
    expect(parseRedefinition('JfpAccount\n')).toEqual({
      className: 'JfpAccount',
      newVersion: false,
      oldDefinition: '',
      newDefinition: '',
      reversionedSubclasses: [],
      notCopied: [],
      notReversioned: [],
    });
  });

  it('reads both definitions, with their line breaks', () => {
    const r = parseRedefinition(
      'JfpAccount\nnewVersion\ndefinitions\tObject subclass: a\\u000Ab\tObject subclass: c\n',
    );
    expect(r.newVersion).toBe(true);
    expect(r.oldDefinition).toBe('Object subclass: a\nb');
    expect(r.newDefinition).toBe('Object subclass: c');
  });

  it("reads a re-versioned subclass's slot, stash key and earlier state", () => {
    const r = parseRedefinition(
      'JfpAccount\nnewVersion\nreversioned\tJfpSavings\t3\tJasperUndoStash_1_s1\t1\t5123\trate class>>floor\n',
    );
    expect(r.reversionedSubclasses).toEqual([
      {
        slot: { dict: 3, className: 'JfpSavings' },
        before: { bound: true, oop: '5123', selectors: ['rate', 'class>>floor'] },
        stashKey: 'JasperUndoStash_1_s1',
      },
    ]);
  });

  it('reads a re-versioned subclass with no methods and no stash key', () => {
    const r = parseRedefinition('JfpAccount\nnewVersion\nreversioned\tJfpIsa\t3\t\t1\t77\t\n');
    expect(r.reversionedSubclasses).toEqual([
      {
        slot: { dict: 3, className: 'JfpIsa' },
        before: { bound: true, oop: '77', selectors: [] },
        stashKey: null,
      },
    ]);
  });

  it('keeps tabs and line breaks inside a reason or a source intact', () => {
    const r = parseRedefinition(
      'JfpAccount\nnewVersion\n' +
        'notCopied\tJfpAccount\t1\topen\t12\tundefined symbol:\\u0009balance\topen\\u000A\\u0009^ balance\n' +
        'notReversioned\tJfpSavings\tcannot\\u0009define\n',
    );
    expect(r.notCopied).toEqual([
      {
        className: 'JfpAccount',
        isMeta: true,
        selector: 'open',
        offset: 12,
        reason: 'undefined symbol:\tbalance',
        source: 'open\n\t^ balance',
      },
    ]);
    expect(r.notReversioned).toEqual([{ className: 'JfpSavings', reason: 'cannot\tdefine' }]);
  });

  it('reads a missing error offset as 0, meaning the compiler did not say where', () => {
    const r = parseRedefinition('JfpAccount\nnewVersion\nnotCopied\tJfpAccount\t0\tx\t\tbad\tx\n');
    expect(r.notCopied[0].offset).toBe(0);
  });
});
