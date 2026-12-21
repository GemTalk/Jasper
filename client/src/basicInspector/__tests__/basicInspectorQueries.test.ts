import { describe, it, expect, vi } from 'vitest';
import * as bi from '../queries/basicInspectorQueries';

/**
 * The basic inspector's wire format, both halves.
 *
 * The parsers are exported separately from the fetchers so the payload shape can
 * be pinned without a stone; the fetchers are checked here only for the
 * properties that must hold whatever the stone answers — the guards that keep a
 * bad page request off the wire, and that an error inside the object degrades a
 * tab to empty while a refused read is passed on, to be reported as a failure. That the doits actually run on
 * an old stone is proven live, in enhancedInspectorRouting.integration.test.ts.
 */

/** A QueryExecutor that answers one canned payload and records what it was sent. */
function executorAnswering(payload: string) {
  return vi.fn((_code: string) => payload);
}

const HEADER = [
  'Account',
  'Object',
  '3',
  '0',
  '0',
  'false',
  '0',
  'false',
  'an Account',
  '',
  'true',
  '',
  '',
].join('\t');

describe('object header', () => {
  it('reads the class, slot counts and format flags of an object', () => {
    const header = bi.parseObjectHeader(HEADER);

    expect(header).toEqual({
      className: 'Account',
      superclassName: 'Object',
      namedSize: 3,
      itemCount: 0,
      entryCount: 0,
      isBytes: false,
      byteSize: 0,
      isDictionary: false,
      printString: 'an Account',
      sizeUnit: '',
      writable: true,
      addKind: '',
      removeKind: '',
      committed: false,
      dynamicCount: 0,
    });
  });

  it('reads which changes the user may make to an object', () => {
    const header = bi.parseObjectHeader(
      [
        'Set',
        'Collection',
        '0',
        '2',
        '0',
        'false',
        '0',
        'false',
        'aSet',
        '',
        'true',
        'element',
        'element',
      ].join('\t'),
    );

    expect(header).toMatchObject({ writable: true, addKind: 'element', removeKind: 'element' });
  });

  it('takes an object as read-only when the stone does not say it may be written', () => {
    const header = bi.parseObjectHeader(
      ['Set', 'Collection', '0', '2', '0', 'false', '0', 'false', 'aSet', ''].join('\t'),
    );

    expect(header).toMatchObject({ writable: false, addKind: '', removeKind: '' });
  });

  it('reads a dictionary as a dictionary, with its entry count', () => {
    const header = bi.parseObjectHeader(
      [
        'SymbolDictionary',
        'AbstractDictionary',
        '2',
        '0',
        '412',
        'false',
        '0',
        'true',
        'a Sym',
        '',
      ].join('\t'),
    );

    expect(header!.isDictionary).toBe(true);
    expect(header!.entryCount).toBe(412);
  });

  it('reports no object when the stone answers nothing usable', () => {
    expect(bi.parseObjectHeader('')).toBeNull();
    expect(bi.parseObjectHeader('Account\tObject')).toBeNull();
  });

  it('treats an unreadable count as zero rather than a broken tab', () => {
    const header = bi.parseObjectHeader(
      ['Account', 'Object', 'nope', '-4', '', 'false', 'nope', 'false', 'an Account', ''].join(
        '\t',
      ),
    );

    expect(header!.namedSize).toBe(0);
    expect(header!.itemCount).toBe(0);
    expect(header!.entryCount).toBe(0);
    expect(header!.byteSize).toBe(0);
  });

  it('restores a printString that contained tabs and newlines', () => {
    const header = bi.parseObjectHeader(
      ['Account', 'Object', '0', '0', '0', 'false', '0', 'false', 'a\\tb\\nc\\\\d', ''].join('\t'),
    );

    expect(header!.printString).toBe('a\tb\nc\\d');
  });

  it('records what a size counts, for the classes where the count is the point', () => {
    const str = [
      'String',
      'CharacterCollection',
      '0',
      '17',
      '0',
      'true',
      '17',
      'false',
      "'hi'",
      'characters',
    ];
    const bytes = [
      'ByteArray',
      'Object',
      '0',
      '32',
      '0',
      'true',
      '32',
      'false',
      'a ByteArray',
      'bytes',
    ];

    expect(bi.parseObjectHeader(str.join('\t'))!.sizeUnit).toBe('characters');
    expect(bi.parseObjectHeader(bytes.join('\t'))!.sizeUnit).toBe('bytes');
    expect(bi.parseObjectHeader(HEADER)!.sizeUnit).toBe('');
  });

  it('carries the physical byte count apart from the element count', () => {
    // A wide CharacterCollection stores each character in more than one byte, so
    // its `size` and its `_basicSize` are different numbers. The Bytes tab pages
    // by `_basicSize`, so it has to be told that one and not the other.
    const wide = [
      'QuadByteString',
      'CharacterCollection',
      '0',
      '300',
      '0',
      'true',
      '1200',
      'false',
      "'…'",
      'characters',
    ];

    const header = bi.parseObjectHeader(wide.join('\t'));

    expect(header!.itemCount).toBe(300);
    expect(header!.byteSize).toBe(1200);
  });

  it('asks the stone for the byte count with the send the Bytes tab pages by', () => {
    const execute = executorAnswering(HEADER);

    bi.fetchObjectHeader(execute, 42n);

    // `_basicSize` guarded by the same `isBytes` test that decides whether the
    // Bytes tab exists at all — anything else and the total could not agree with
    // what fetchBytes can read.
    expect(execute.mock.calls[0][0]).toContain(
      'bsize := bytes ifTrue: [[obj _basicSize] on: Error do: [:e | 0]] ifFalse: [0]',
    );
  });

  it('ignores a size unit it does not know', () => {
    const odd = [
      'Account',
      'Object',
      '0',
      '0',
      '0',
      'false',
      '0',
      'false',
      'an Account',
      'furlongs',
    ];

    expect(bi.parseObjectHeader(odd.join('\t'))!.sizeUnit).toBe('');
  });

  it('passes on a refused read, so the column can say it failed', () => {
    const failing = vi.fn(() => {
      throw new Error('session busy');
    });

    expect(() => bi.fetchObjectHeader(failing, 100n)).toThrow('session busy');
  });

  it('degrades to no header when the object itself cannot answer', () => {
    expect(bi.fetchObjectHeader(executorAnswering('BIError:nope'), 100n)).toBeNull();
  });
});

describe('row payloads', () => {
  it('reads a slot row with the class that declares it', () => {
    const rows = bi.parseSlotRows('balance\t42\t1234\tSmallInteger\t2\tAccount\n');

    expect(rows).toEqual([
      {
        label: 'balance',
        value: '42',
        oop: '1234',
        className: 'SmallInteger',
        index: 2,
        definingClass: 'Account',
      },
    ]);
  });

  it('keeps an inherited slot pointing at the superclass that declares it', () => {
    const rows = bi.parseSlotRows(
      ['name\tx\t1\tString\t1\tObject', 'balance\t42\t2\tSmallInteger\t2\tAccount', ''].join('\n'),
    );

    expect(rows.map((r) => r.definingClass)).toEqual(['Object', 'Account']);
  });

  it('restores a slot name and declaring class that contained the separators', () => {
    const rows = bi.parseSlotRows('a\\tb\t42\t1\tSmallInteger\t0\tMy\\nClass\tdynamic\n');

    expect([rows[0].label, rows[0].definingClass]).toEqual(['a\tb', 'My\nClass']);
  });

  it('reads a slot row as label, value, oop, class and write index', () => {
    const rows = bi.parseRows('balance\t42\t1234\tSmallInteger\t2\n');

    expect(rows).toEqual([
      { label: 'balance', value: '42', oop: '1234', className: 'SmallInteger', index: 2 },
    ]);
  });

  it('skips a malformed record instead of losing the whole page', () => {
    const rows = bi.parseRows(
      'good\t1\t10\tSmallInteger\t1\ntruncated\trecord\ngood2\t2\t20\tX\t2\n',
    );

    expect(rows.map((r) => r.label)).toEqual(['good', 'good2']);
  });

  it('restores values that contained the field and record separators', () => {
    const rows = bi.parseRows("name\t'a\\tb\\nc'\t99\tString\t1\n");

    expect(rows[0].value).toBe("'a\tb\nc'");
  });

  it('restores a class name that contained the separators', () => {
    const rows = bi.parseRows('[1]\t1\t10\tOdd\\tClass\t1\n');

    expect(rows[0].className).toBe('Odd\tClass');
  });

  it("skips a record cut off before a tab's own fields", () => {
    const cut = 'x\t1\t10\tSmallInteger\n';

    expect(bi.parseRows(cut)).toEqual([]);
    expect(bi.parseEntries(cut)).toEqual([]);
    expect(bi.parseSlotRows(cut)).toEqual([]);
    expect(bi.parseSlotRows('x\t1\t10\tSmallInteger\t1\n')).toEqual([]);
  });

  it('marks a row unwritable when the stone reports no index for it', () => {
    const rows = bi.parseRows('[1]\t42\t10\tSmallInteger\tnot-a-number\n');

    expect(rows[0].index).toBe(0);
  });

  it('carries a dictionary key oop so an entry can be written back', () => {
    const rows = bi.parseEntries('#Array\tArray\t900\tMetaclass3\t800\n');

    expect(rows[0]).toEqual({
      label: '#Array',
      value: 'Array',
      oop: '900',
      className: 'Metaclass3',
      index: 0,
      keyOop: '800',
    });
  });
});

describe('dynamic instance variables', () => {
  it('counts the dynamic instance variables an object holds', () => {
    const header = bi.parseObjectHeader([HEADER, 'false', '2'].join('\t'));

    expect(header!.dynamicCount).toBe(2);
  });

  it('marks a dynamic row, and gives it no slot number to write by', () => {
    const rows = bi.parseSlotRows('color\t#red\t77\tSymbol\t0\t\tdynamic\n');

    expect(rows).toEqual([
      {
        label: 'color',
        value: '#red',
        oop: '77',
        className: 'Symbol',
        index: 0,
        definingClass: '',
        dynamic: true,
        readExpression: '(self dynamicInstVarAt: #color)',
      },
    ]);
  });

  it('gives a dynamic row the Smalltalk that reads it, in a form every supported compiler accepts', () => {
    const read = (name: string) =>
      bi.parseSlotRows(`${name}\tnil\t20\tUndefinedObject\t0\t\tdynamic\n`)[0].readExpression;

    expect(read('color')).toBe('(self dynamicInstVarAt: #color)');
    expect(read('_x2')).toBe('(self dynamicInstVarAt: #_x2)');
    expect(read('odd name')).toBe("(self dynamicInstVarAt: #'odd name')");
    expect(read("it's")).toBe("(self dynamicInstVarAt: #'it''s')");
    expect(read('2nd')).toBe("(self dynamicInstVarAt: #'2nd')");
    expect(read('caf\u00e9')).toBe(
      '(self dynamicInstVarAt: ((String withAll: (#(99 97 102 233) collect: [:c | Character codePoint: c])) asSymbol))',
    );
  });

  it('gives a declared slot no read expression, since it is in scope by name', () => {
    const rows = bi.parseSlotRows('balance\t5\t42\tSmallInteger\t1\tAccount\t\n');

    expect(rows[0]).not.toHaveProperty('readExpression');
  });

  it('keeps a dynamic variable apart from a declared slot of the same name', () => {
    const rows = bi.parseSlotRows(
      ['key\t#a\t1\tSymbol\t1\tAssociation\t', 'key\t3\t2\tSmallInteger\t0\t\tdynamic', ''].join(
        '\n',
      ),
    );

    expect(rows.map((r) => [r.label, r.index, !!r.dynamic])).toEqual([
      ['key', 1, false],
      ['key', 0, true],
    ]);
  });

  it('asks the stone for dynamic instance variables as well as the declared ones, marking their rows', () => {
    const execute = executorAnswering('');
    bi.fetchSlots(execute, 100n);
    const code = execute.mock.calls[0][0];

    expect(code).toMatch(/dynamicInstanceVariables\][^]*with: 'dynamic'\)\]/);
    expect(code.match(/with: ''\)\]/g)).toHaveLength(1);
  });

  it("asks for the dynamic count as the header's last field, guarded like the rest", () => {
    const execute = executorAnswering('');
    bi.fetchObjectHeader(execute, 100n);
    const code = execute.mock.calls[0][0];

    expect(code).toContain(
      'dynamic := [obj dynamicInstanceVariables size] on: Error do: [:e | 0].',
    );
    expect(code).toMatch(/nextPutAll: tab;\s+nextPutAll: dynamic printString\.\s+out contents/);
  });
});

describe('paged fetches', () => {
  it('never asks the stone for a page that starts before the first row', () => {
    const execute = executorAnswering('');

    expect(bi.fetchItems(execute, 100n, 0, 10)).toEqual([]);
    expect(bi.fetchEntries(execute, 100n, -1, 10)).toEqual([]);
    expect(bi.fetchBytes(execute, 100n, 0, 10)).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('never asks the stone for an empty or fractional page', () => {
    const execute = executorAnswering('');

    expect(bi.fetchItems(execute, 100n, 1, 0)).toEqual([]);
    expect(bi.fetchEntries(execute, 100n, 1, 1.5)).toEqual([]);
    expect(bi.fetchBytes(execute, 100n, 1, -3)).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reads bytes as numbers, one per line', () => {
    expect(bi.fetchBytes(executorAnswering('104\n101\n108\n'), 100n, 1, 16)).toEqual([
      104, 101, 108,
    ]);
  });

  it('passes on a refused read, so the tab can say it failed instead of showing as empty', () => {
    const failing = vi.fn(() => {
      throw new Error('session busy');
    });

    expect(() => bi.fetchItems(failing, 100n, 1, 10)).toThrow('session busy');
    expect(() => bi.fetchEntries(failing, 100n, 1, 10)).toThrow('session busy');
    expect(() => bi.fetchSlots(failing, 100n)).toThrow('session busy');
    expect(() => bi.fetchBytes(failing, 100n, 1, 10)).toThrow('session busy');
  });

  it('shows an empty tab, not an error, when the object itself cannot answer', () => {
    const objectError = executorAnswering('BIError:a printOn: failed');

    expect(bi.fetchItems(objectError, 100n, 1, 10)).toEqual([]);
    expect(bi.fetchEntries(objectError, 100n, 1, 10)).toEqual([]);
    expect(bi.fetchSlots(objectError, 100n)).toEqual([]);
    expect(bi.fetchBytes(objectError, 100n, 1, 10)).toEqual([]);
  });
});

describe('class metadata', () => {
  const META = [
    'cls\tAccount',
    'sup\tObject',
    'cat\tBanking',
    'cmt\tHolds a balance.\\nSecond line.',
    'def\tObject subclass: #Account',
    'inst\tbalance',
    'inst\tdeposit:',
    'meta\tnew',
    '',
  ].join('\n');

  it('reads the class metadata for an object in one round trip', () => {
    const execute = executorAnswering(META);

    const meta = bi.fetchObjectMeta(execute, 100n);

    expect(meta).toMatchObject({
      className: 'Account',
      instanceSelectors: ['balance', 'deposit:'],
    });
    // One doit, naming the object it is about.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toContain('Object _objectForOop: 100');
  });

  it('passes on a refused read, so the Meta tab can say it failed', () => {
    const failing = vi.fn(() => {
      throw new Error('session busy');
    });

    expect(() => bi.fetchObjectMeta(failing, 100n)).toThrow('session busy');
  });

  it('degrades to no metadata when the object itself cannot answer', () => {
    expect(bi.fetchObjectMeta(executorAnswering('BIError:no class'), 100n)).toBeNull();
  });

  it('collects the class facts and both selector lists', () => {
    const meta = bi.parseObjectMeta(META);

    expect(meta).toEqual({
      className: 'Account',
      superclassName: 'Object',
      category: 'Banking',
      comment: 'Holds a balance.\nSecond line.',
      definition: 'Object subclass: #Account',
      instanceSelectors: ['balance', 'deposit:'],
      classSelectors: ['new'],
    });
  });

  it('ignores a record kind it does not recognise', () => {
    const meta = bi.parseObjectMeta('cls\tAccount\nnovel\tsomething\n');

    expect(meta.className).toBe('Account');
    expect(meta.instanceSelectors).toEqual([]);
  });

  it('reports empty metadata rather than nothing when a class has no comment', () => {
    const meta = bi.parseObjectMeta('cls\tAccount\ncmt\t\n');

    expect(meta.comment).toBe('');
  });
});

describe('method source', () => {
  it('passes on a refused read, so it is not shown as source that is missing', () => {
    const failing = vi.fn(() => {
      throw new Error('session busy');
    });

    expect(() => bi.fetchMethodSource(failing, 100n, 'balance', false)).toThrow('session busy');
  });

  it('answers no source when the class has none for the selector', () => {
    expect(
      bi.fetchMethodSource(executorAnswering('BIError:not found'), 100n, 'balance', false),
    ).toBeNull();
  });

  it('refuses a selector that is not one, without reaching the stone', () => {
    const execute = executorAnswering('irrelevant');

    expect(bi.fetchMethodSource(execute, 100n, "foo'; System exit", false)).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['\\\\', "sourceCodeAt: #'\\\\'"],
    ['==>', "sourceCodeAt: #'==>'"],
    ['!=', "sourceCodeAt: #'!='"],
  ])('fetches the source of the binary selector %s', (selector, sent) => {
    const execute = executorAnswering('the source');

    expect(bi.fetchMethodSource(execute, 100n, selector, false)).toBe('the source');
    expect(execute.mock.calls[0][0]).toContain(sent);
  });

  it('asks the class side for a class-side selector', () => {
    const execute = executorAnswering('new ^super new init');

    bi.fetchMethodSource(execute, 100n, 'new', true);

    expect(execute.mock.calls[0][0]).toContain('theNonMetaClass class');
  });
});

describe('browse location', () => {
  it('reads the dictionary and class a value can be browsed in', () => {
    const location = bi.fetchBrowseLocation(executorAnswering('UserGlobals\tAccount'), 100n);

    expect(location).toEqual({ dictName: 'UserGlobals', className: 'Account' });
  });

  it('reports nowhere to browse when the class cannot be named', () => {
    expect(bi.fetchBrowseLocation(executorAnswering('\t'), 100n)).toBeNull();
    expect(bi.fetchBrowseLocation(executorAnswering(''), 100n)).toBeNull();
  });

  /**
   * The dictionary a class is browsed in has one rule, shared with the debugger's
   * Browse and the Enhanced Inspector's — the symbol-list slot that binds the
   * class object under its own name. `dictionariesAndSymbolsOf:` answers alias
   * bindings too, so its first pair can name a dictionary that merely references
   * the class.
   */
  it('resolves the owning dictionary through the shared symbol-list rule', () => {
    const execute = executorAnswering('UserGlobals\tAccount');

    bi.fetchBrowseLocation(execute, 100n);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('cls name asSymbol ifAbsent: [nil]) == cls');
    expect(code).not.toContain('dictionariesAndSymbolsOf:');
  });
});

describe('paging by a memoized snapshot', () => {
  /**
   * A Set has no `at:`, and a dictionary's sorted key order has to be built —
   * both were rebuilt from scratch for every page, fifty times over for one
   * "Load all".
   */
  it('pages an unordered collection through a snapshot of its do: order', () => {
    const execute = executorAnswering('');

    bi.fetchItems(execute, 100n, 101, 100);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('SessionTemps current at: key ifAbsent: [nil]');
    expect(code).toContain("value: #'JasperInspectorItems'");
    expect(code).toContain('obj asArray');
  });

  it('sorts a dictionary’s keys into a snapshot rather than once per page', () => {
    const execute = executorAnswering('');

    bi.fetchEntries(execute, 100n, 101, 100);

    const code = execute.mock.calls[0][0];
    expect(code).toContain("value: #'JasperInspectorKeys'");
    expect(code).toContain('obj keys asSortedCollection asArray');
  });

  /** A snapshot must never outlive the state it was taken from. */
  it('discards a snapshot taken for a different object, or a changed size', () => {
    const execute = executorAnswering('');

    bi.fetchEntries(execute, 100n, 101, 100);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('(memo at: 1) == obj2');
    expect(code).toContain('(memo at: 2) = sz');
  });

  /**
   * The memo holds one read's ordering still while its later pages arrive; it is
   * not a cache of the object between reads, so re-opening a tab reads the
   * object as it is now.
   */
  it('rebuilds the ordering whenever a read starts at the first page', () => {
    const execute = executorAnswering('');

    bi.fetchEntries(execute, 100n, 1, 100);
    bi.fetchEntries(execute, 100n, 101, 100);

    expect(execute.mock.calls[0][0]).toContain('value: true\n  value: [[obj keys');
    expect(execute.mock.calls[1][0]).toContain('value: false\n  value: [[obj keys');
  });

  it('leaves a sequenceable collection reading straight through at:', () => {
    const execute = executorAnswering('');

    bi.fetchItems(execute, 100n, 1, 100);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('(obj isKindOf: SequenceableCollection)');
    expect(code).toContain('[obj at: i]');
  });
});
