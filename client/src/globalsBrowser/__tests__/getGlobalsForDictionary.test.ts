import { describe, it, expect, vi } from 'vitest';
import type { NbQueryExecutor } from '../../queries/types';
import { getGlobalsForDictionary, globalLookup } from '../queries/getGlobalsForDictionary';

/**
 * The Smalltalk the Globals tab sends, and how it reads the answer. What the stone
 * makes of that Smalltalk is covered in globals.integration.test.ts.
 */

const answering = (raw: string) => vi.fn<NbQueryExecutor>(async () => raw);

describe("reading a dictionary's globals", () => {
  it('reads each global’s name, class, OOP and value', async () => {
    const rows = await getGlobalsForDictionary(
      answering(
        '_remoteNil\tUndefinedObject\t20\tremoteNil\nAllUsers\tUserProfileSet\t110593\tanUserProfileSet(...)\n',
      ),
      1,
      'Globals',
    );

    expect(rows).toEqual([
      { name: '_remoteNil', className: 'UndefinedObject', oop: '20', value: 'remoteNil' },
      {
        name: 'AllUsers',
        className: 'UserProfileSet',
        oop: '110593',
        value: 'anUserProfileSet(...)',
      },
    ]);
  });

  it('keeps an OOP past 2^53 exact, as text', async () => {
    const rows = await getGlobalsForDictionary(
      answering('F\tSmallDouble\t9223372036854775806\t1.5\n'),
      1,
      'X',
    );

    expect(rows[0].oop).toBe('9223372036854775806');
  });

  it('answers no globals for an empty answer', async () => {
    expect(await getGlobalsForDictionary(answering(''), 1, 'Globals')).toEqual([]);
  });

  it('skips lines without all four fields', async () => {
    const rows = await getGlobalsForDictionary(
      answering('noTabs\noneTab\tonly\ntwo\tTabs\tonly\nok\tArray\t42\tvalue\n'),
      1,
      'Globals',
    );

    expect(rows.map((r) => r.name)).toEqual(['ok']);
  });

  it('keeps tabs inside the value, which comes last', async () => {
    const rows = await getGlobalsForDictionary(
      answering('X\tArray\t42\tvalue\twith\ttabs\n'),
      1,
      'Globals',
    );

    expect(rows[0].value).toBe('value\twith\ttabs');
  });

  it('finds the dictionary the same way Inspect does, by index checked against its name', async () => {
    const execute = answering('');

    await getGlobalsForDictionary(execute, 3, 'UserGlobals');

    expect(execute.mock.calls[0][0]).toContain(
      "(3 <= list size and: [(list at: 3) name = #'UserGlobals'])",
    );
  });

  it('flattens line breaks and tabs in a printString so it stays on its own row', async () => {
    const execute = answering('');

    await getGlobalsForDictionary(execute, 1, 'Globals');

    expect(execute.mock.calls[0][0]).toContain('c isSeparator ifTrue: [$ ]');
  });
});

describe('looking up a global in one dictionary', () => {
  it('uses the index only while that slot still holds the named dictionary, else finds it by name', () => {
    const code = globalLookup('UserGlobals', 3, 'Foo');

    expect(code).toContain("(3 <= list size and: [(list at: 3) name = #'UserGlobals'])");
    expect(code).toContain("list detect: [:each | each name = #'UserGlobals']");
    expect(code).toContain('ifNone: [Error signal:');
    expect(code).toMatch(/at: #'Foo'$/);
  });

  it('doubles quotes in dictionary and global names', () => {
    const code = globalLookup("Joe's", 1, "it's");

    expect(code).toContain("#'Joe''s'");
    expect(code).toContain("#'it''s'");
  });
});
