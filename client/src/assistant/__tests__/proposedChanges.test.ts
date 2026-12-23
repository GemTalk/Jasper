import { describe, expect, it, vi } from 'vitest';
import {
  ApplyDeps,
  Proposal,
  ProposedChange,
  applyChanges,
  applyOrder,
  joinPart,
  missingParts,
  outcomeText,
  proposalCards,
  stillApplied,
  selectorOfSource,
} from '../proposedChanges';

const method = (selector: string, oldSource: string, newSource: string): ProposedChange => ({
  kind: 'method',
  className: 'Order',
  isMeta: false,
  dictName: 'UserGlobals',
  selector,
  category: 'accessing',
  oldSource,
  newSource,
});
const definition: ProposedChange = {
  kind: 'classDefinition',
  className: 'Order',
  dictName: 'UserGlobals',
  oldSource: "Object subclass: 'Order' instVarNames: #(lines)",
  newSource: "Object subclass: 'Order' instVarNames: #(lines tax)",
  why: 'holds the tax',
};
const deletion: ProposedChange = {
  kind: 'deleteMethod',
  className: 'Order',
  isMeta: true,
  dictName: 'UserGlobals',
  selector: 'old',
  category: 'deprecated',
  oldSource: 'old\n\t^nil',
};
const classDeletion: ProposedChange = {
  kind: 'deleteClass',
  className: 'OldOrder',
  dictName: 'UserGlobals',
  oldSource: "Object subclass: 'OldOrder'",
};
const move: ProposedChange = {
  kind: 'moveClass',
  className: 'Order',
  dictName: 'UserGlobals',
  toDictName: 'Sales',
  oldSource: "Object subclass: 'Order' inDictionary: UserGlobals",
  newSource: "Object subclass: 'Order' inDictionary: Sales",
};
const proposal: Proposal = {
  title: 'Add tax to orders',
  changes: [
    method('total', 'total\n\t^1', 'total\n\t^1 + tax'),
    deletion,
    definition,
    method('tax', '', 'tax\n\t^tax'),
  ],
};

/** A stone that holds each change's old source, and records what was applied. */
function stone(now = (c: ProposedChange) => c.oldSource): ApplyDeps & { applied: string[] } {
  const applied: string[] = [];
  return {
    applied,
    currentSource: async (c) => now(c),
    apply: vi.fn(async (c: ProposedChange, text: string) => {
      applied.push(`${'selector' in c ? c.selector : c.className}: ${text}`);
    }),
  };
}

describe("reading a method's selector from its source", () => {
  it('reads a unary, a binary and a keyword selector', () => {
    expect(selectorOfSource('total\n\t^lines sum')).toBe('total');
    expect(selectorOfSource('  + other\n\t^self add: other')).toBe('+');
    expect(selectorOfSource('at: index put: value\n\t^value')).toBe('at:put:');
  });

  it('finds none in source that does not start with a selector', () => {
    expect(selectorOfSource('^3')).toBeUndefined();
    expect(selectorOfSource('')).toBeUndefined();
  });
});

describe('the order proposed changes are applied in', () => {
  it('puts class definitions first and deletions last, keeping the order within each', () => {
    expect(applyOrder(proposal.changes)).toEqual([2, 0, 3, 1]);
  });

  const define = (name: string, superclass: string): ProposedChange => ({
    kind: 'classDefinition',
    className: name,
    dictName: 'UserGlobals',
    oldSource: '',
    newSource: `${superclass} subclass: '${name}' instVarNames: #() inDictionary: UserGlobals`,
  });

  it('defines a superclass before its subclasses, whatever order they are listed in', () => {
    const changes = [
      define('C', 'B'),
      define('B', 'A'),
      define('Z', 'Object'),
      define('A', 'Object'),
    ];

    expect(applyOrder(changes)).toEqual([3, 1, 0, 2]);
  });

  it('still applies every definition when they name each other as superclass', () => {
    expect(applyOrder([define('A', 'B'), define('B', 'A')])).toHaveLength(2);
  });
});

describe('joining the parts of a proposal', () => {
  const part = (number: number, source: string, selector: string, earlier?: Proposal) =>
    joinPart(
      earlier,
      { title: 'Model', changes: [method(selector, '', source)] },
      { number, of: 3 },
    );
  const sources = (p: Proposal) => p.changes.map((c) => ('newSource' in c ? c.newSource : ''));

  it('adds each part to those before it, and knows which have not come', () => {
    const one = part(1, 'a ^1', 'a');
    const oneAndThree = part(3, 'c ^1', 'c', one);

    expect(sources(oneAndThree)).toEqual(['a ^1', 'c ^1']);
    expect(missingParts(one)).toEqual([2, 3]);
    expect(missingParts(oneAndThree)).toEqual([2]);
  });

  it('replaces a part that is sent again, and a change a later part makes to the same method', () => {
    const two = part(2, 'b ^1', 'b', part(1, 'a ^1', 'a'));

    const revised = part(2, 'b ^2', 'b', two);
    const overlapping = part(3, 'a ^3', 'a', two);

    expect(sources(revised)).toEqual(['a ^1', 'b ^2']);
    expect(sources(overlapping)).toEqual(['b ^1', 'a ^3']);
  });

  it('starts over with part 1, so the same request made again does not join the first', () => {
    const two = part(2, 'b ^1', 'b', part(1, 'a ^1', 'a'));

    expect(sources(part(1, 'x ^1', 'x', two))).toEqual(['x ^1']);
  });
});

describe('deleting and moving a class in a proposal', () => {
  it('moves a class after the methods change, and deletes a class last of all', () => {
    const changes = [classDeletion, move, deletion, method('total', 'total\n\t^1', 'total')];

    expect(applyOrder(changes)).toEqual([3, 2, 1, 0]);
  });

  it('shows a class deletion and a move as a definition going away or changing, neither editable', () => {
    const cards = proposalCards({ title: 't', changes: [classDeletion, move] });

    expect(
      cards.map((c) => [c.label, c.badge?.text, c.oldSource, c.newSource, !!c.openDiff, c.opens]),
    ).toEqual([
      [
        'Order (class)',
        'move class',
        move.oldSource,
        "Object subclass: 'Order' inDictionary: Sales",
        false,
        true,
      ],
      ['OldOrder (class)', 'delete class', classDeletion.oldSource, '', false, true],
    ]);
  });
});

describe('class comments in a proposal', () => {
  const comment: ProposedChange = {
    kind: 'classComment',
    className: 'Order',
    dictName: 'UserGlobals',
    oldSource: '',
    newSource: 'An order and its lines.',
  };

  it('sets a class comment after its class is defined and before its methods', () => {
    const changes = [method('total', '', 'total'), comment, definition];

    expect(applyOrder(changes)).toEqual([2, 1, 0]);
  });

  it('shows a comment as text the user can edit before applying', () => {
    const [card] = proposalCards({ title: 't', changes: [comment] });

    expect([card.label, card.badge?.text, card.newSource, card.openDiff]).toEqual([
      'Order (class comment)',
      'new comment',
      'An order and its lines.',
      true,
    ]);
  });
});

describe('the cards of a proposal', () => {
  it('draws each change in the order it applies, saying what it does, each one optional', () => {
    const cards = proposalCards(proposal);

    expect(cards.map((c) => [c.id, c.label, c.badge?.text])).toEqual([
      ['2', 'Order (class definition)', 'class definition'],
      ['0', 'Order>>total', 'changed'],
      ['3', 'Order>>tax', 'new method'],
      ['1', 'Order class>>old', 'delete'],
    ]);
    expect(cards.every((c) => !c.required && c.openDiff)).toBe(true);
    expect(cards[0].note).toBe('holds the tax');
    expect(cards[3].newSource).toBe('');
  });

  it('shows a change the stone already has as done, with just its source', () => {
    const same = { title: 't', changes: [method('total', 'total\n\t^1', 'total\n\t^1')] };

    const [card] = proposalCards(same);

    expect([card.done, card.badge?.text, card.oldSource, card.newSource]).toEqual([
      true,
      'already in the stone',
      'total\n\t^1',
      'total\n\t^1',
    ]);
  });

  it('keeps an applied change as applied until the stone goes back to what it replaced', () => {
    const p = {
      title: 't',
      changes: [
        method('total', 'total\n\t^2', 'total\n\t^2'),
        method('tax', 'tax\n\t^0', 'tax\n\t^0 '),
      ],
    };
    const applied = new Map([
      [0, { before: 'total\n\t^1', after: 'total\n\t^2' }],
      [1, { before: 'tax\n\t^0', after: 'tax\n\t^0 ' }],
    ]);

    expect([...stillApplied(p, applied).keys()]).toEqual([0]);
  });

  it('shows an applied change as done, with what it replaced and what replaced it', () => {
    const now = { title: 't', changes: [method('total', 'total\n\t^2', 'total\n\t^2')] };

    const [card] = proposalCards(
      now,
      new Map([[0, { before: 'total\n\t^1', after: 'total\n\t^2' }]]),
    );

    expect([card.done, card.badge?.text, card.oldSource, card.newSource, card.openDiff]).toEqual([
      true,
      'changed: applied',
      'total\n\t^1',
      'total\n\t^2',
      undefined,
    ]);
  });

  it('lets the name of a change open what it is to only when the stone has it', () => {
    const p = {
      title: 't',
      changes: [method('total', 'total\n\t^1', 'total\n\t^2'), method('tax', '', 'tax\n\t^0')],
    };

    const cards = proposalCards(p);

    expect(cards.map((c) => [c.label, c.opens])).toEqual([
      ['Order>>total', true],
      ['Order>>tax', false],
    ]);
  });
});

describe('applying proposed changes', () => {
  it('applies the ticked changes in order, an edited one with its edited text', async () => {
    const deps = stone();

    const outcome = await applyChanges(proposal, [0, 1, 2], deps, new Map([[0, 'total\n\t^2']]));

    expect(deps.applied).toEqual([
      `Order: ${definition.kind === 'classDefinition' ? definition.newSource : ''}`,
      'total: total\n\t^2',
      'old: ',
    ]);
    expect(outcome.failed).toBeUndefined();
    expect(outcomeText(outcome)).toBe('Applied all 3 changes.');
  });

  it('says which change it is on, and of how many, before trying each', async () => {
    const deps = stone();
    const told: string[] = [];

    await applyChanges(proposal, [1, 2], deps, new Map(), (step, total, c) =>
      told.push(`${step}/${total} ${c.kind}`),
    );

    expect(told).toEqual(['1/2 classDefinition', '2/2 deleteMethod']);
  });

  it('stops at a change that fails, naming it and the ones not tried', async () => {
    const deps = stone();
    vi.mocked(deps.apply).mockImplementation(async (c) => {
      if (c.kind === 'method' && c.selector === 'total') throw new Error('undefined variable tax');
    });

    const outcome = await applyChanges(proposal, [0, 1, 2, 3], deps);

    expect(outcome.applied.map((c) => c.kind)).toEqual(['classDefinition']);
    expect(outcome.notTried).toHaveLength(2);
    expect(outcomeText(outcome)).toBe(
      'Applied 1 of 4 changes. Order>>total was not applied: undefined variable tax. ' +
        'The 2 after it were not tried.',
    );
  });

  it('does not overwrite a method that changed in the stone since it was proposed', async () => {
    const deps = stone((c) =>
      c.kind === 'method' && c.selector === 'total' ? 'total\n\t^9' : c.oldSource,
    );

    const outcome = await applyChanges(proposal, [0], deps);

    expect(deps.apply).not.toHaveBeenCalled();
    expect(outcome.failed?.message).toContain('changed in the stone');
  });

  it('passes on what an applied change left the user to know', async () => {
    const deps = stone();
    vi.mocked(deps.apply).mockResolvedValueOnce(
      'OrderLine still inherits from the old version of Order.',
    );

    const outcome = await applyChanges(proposal, [2], deps);

    expect(outcomeText(outcome)).toBe(
      'Applied the change. OrderLine still inherits from the old version of Order.',
    );
  });
});
