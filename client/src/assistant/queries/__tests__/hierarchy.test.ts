import { describe, expect, it, vi } from 'vitest';
import { hierarchyTree, parseChains, superclassChains } from '../hierarchy';

const c = (className: string) => ({ dictIndex: 2, dictName: 'Globals', className });
const chain = (...names: string[]) => names.map(c);

describe("a class's superclasses, read from the stone", () => {
  it('reads each class with its superclasses, from Object down', () => {
    const raw = '2\tGlobals\tObject\t2\tGlobals\tCollection\t2\tGlobals\tSet\n';

    const chains = parseChains(raw);

    expect(chains).toEqual([chain('Object', 'Collection', 'Set')]);
  });

  it('looks each class up in its own dictionary', async () => {
    const execute = vi.fn(async (_code: string) => '');

    await superclassChains(execute, [
      { dictIndex: 3, dictName: 'UserGlobals', className: 'Library' },
    ]);

    expect(execute.mock.calls[0][0]).toContain('symbolList at: 3');
  });
});

describe('the classes of an answer as a tree', () => {
  const tree = (...chains: string[][]) =>
    hierarchyTree(chains.map((names) => chain(...names))).map(
      (n) => `${'  '.repeat(n.depth)}${n.entry.className}${n.listed ? '' : ' (superclass)'}`,
    );

  it('starts at the most specific class all of them share, each subclass by name under it', () => {
    const rows = tree(
      ['Object', 'Collection', 'SequenceableCollection', 'OrderedCollection', 'SortedCollection'],
      ['Object', 'Collection', 'UnorderedCollection', 'Set'],
      ['Object', 'Collection', 'SequenceableCollection', 'Array'],
    );

    expect(rows).toEqual([
      'Collection (superclass)',
      '  SequenceableCollection (superclass)',
      '    Array',
      '    OrderedCollection (superclass)',
      '      SortedCollection',
      '  UnorderedCollection (superclass)',
      '    Set',
    ]);
  });

  it('starts at a class of the answer when the others are under it', () => {
    const rows = tree(
      ['Object', 'Collection'],
      ['Object', 'Collection', 'UnorderedCollection', 'Set'],
    );

    expect(rows).toEqual(['Collection', '  UnorderedCollection (superclass)', '    Set']);
  });

  it('starts at Object, when asked to, even for classes that share more', () => {
    const rows = hierarchyTree([chain('Object', 'Collection', 'Set')], false).map(
      (n) => n.entry.className,
    );

    expect(rows).toEqual(['Object', 'Collection', 'Set']);
  });

  it('starts at Object for classes that share nothing else', () => {
    const rows = tree(['Object', 'Number', 'Integer'], ['Object', 'Collection', 'Set']);

    expect(rows[0]).toBe('Object (superclass)');
  });
});
