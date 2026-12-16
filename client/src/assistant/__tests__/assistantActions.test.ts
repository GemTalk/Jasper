import { describe, it, expect, vi } from 'vitest';
import { assistantActions, type AssistantActionDeps } from '../assistantActions';
import type { AssistantRefactoring } from '../refactorings';

const rename: AssistantRefactoring = {
  kind: 'renameInstVar',
  target: { className: 'OrderLine', dictIndex: 3, dictName: 'UserGlobals' },
  name: 'qty',
  newName: 'quantity',
};

/** Actions whose displays wait, as during an answer, until `release` runs them. */
function setup(top: { id: number; kind: string; label: string } | undefined = undefined) {
  const queue: Array<() => Promise<string>> = [];
  let selected: number | undefined = 1;
  let undoTop = top;
  const deps: AssistantActionDeps = {
    selectedSessionId: () => selected,
    held: {
      show: async (show, heldText) => {
        queue.push(show);
        return heldText;
      },
    },
    whenAnswered: 'when your answer is finished',
    run: vi.fn(async () => undefined),
    showError: vi.fn(),
    peekUndo: () => undoTop,
  };
  return {
    deps,
    actions: assistantActions(deps),
    select: (id: number | undefined) => (selected = id),
    setTop: (e: typeof top) => (undoTop = e),
    release: async () => {
      for (const show of queue.splice(0)) await show();
    },
  };
}

describe("the assistant's refactorings and undos, which wait for its answer to end", () => {
  it('opens a refactoring in the session its classes were found in', async () => {
    const { deps, actions, release } = setup();
    await actions.startRefactoring(rename, 1);

    await release();

    expect(deps.run).toHaveBeenCalledWith('gemstone.explorer.refactorForAssistant', rename);
  });

  it('does not open a refactoring once the user has selected another session, and says so', async () => {
    const { deps, actions, select, release } = setup();
    await actions.startRefactoring(rename, 1);
    select(2);

    await release();

    expect(deps.run).not.toHaveBeenCalled();
    expect(vi.mocked(deps.showError).mock.calls[0][0]).toContain('no longer the selected one');
  });

  it('undoes only the change it named, not one that has come on top since', async () => {
    const { deps, actions, setTop, release } = setup({ id: 7, kind: 'refactoring', label: 'A' });
    await actions.undoLast(1);
    setTop({ id: 8, kind: 'methodEdit', label: 'B' });

    await release();

    expect(deps.run).not.toHaveBeenCalled();
    expect(vi.mocked(deps.showError).mock.calls[0][0]).toContain('"A"');
  });

  it('refuses a second undo while one waits for the answer to end', async () => {
    const { deps, actions, release } = setup({ id: 7, kind: 'refactoring', label: 'A' });
    await actions.undoLast(1);

    await expect(actions.undoLast(1)).rejects.toThrow('one change at a time');
    await release();

    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.run).toHaveBeenCalledWith('gemstone.undoLast');
  });

  it('does not undo once the user has selected another session, and says so', async () => {
    const { deps, actions, select, release } = setup({ id: 7, kind: 'refactoring', label: 'A' });
    await actions.undoLast(1);
    select(2);

    await release();

    expect(deps.run).not.toHaveBeenCalled();
    expect(vi.mocked(deps.showError).mock.calls[0][0]).toContain('no longer the selected one');
  });
});
