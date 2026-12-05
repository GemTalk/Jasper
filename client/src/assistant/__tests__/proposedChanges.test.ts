import { describe, expect, it, vi } from 'vitest';
import {
  ApplyDeps,
  Proposal,
  ProposedChange,
  applyChanges,
  applyOrder,
  outcomeText,
  proposalCards,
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
  oldSource: 'old\n\t^nil',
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
      applied.push(`${c.kind === 'classDefinition' ? c.className : c.selector}: ${text}`);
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

  it('leaves out a change that would change nothing', () => {
    const same = { title: 't', changes: [method('total', 'total\n\t^1', 'total\n\t^1')] };

    expect(proposalCards(same)).toEqual([]);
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
      'OrderLine still descends from the old version of Order.',
    );

    const outcome = await applyChanges(proposal, [2], deps);

    expect(outcomeText(outcome)).toBe(
      'Applied the change. OrderLine still descends from the old version of Order.',
    );
  });
});
