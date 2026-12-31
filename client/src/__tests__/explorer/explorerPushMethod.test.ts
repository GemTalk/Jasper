import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
// The controller module pulls in browserQueries (→ native GCI). Stub it; this test spies
// out every controller method that would touch it (reveal / reload / close-stale-editors).
vi.mock('../../browserQueries', () => ({}));
vi.mock('../../refactoring/pushMethodCommand', () => ({ pushMethod: vi.fn() }));

import { ExplorerController } from '../../gemstoneExplorer';
import { pushMethod } from '../../refactoring/pushMethodCommand';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { PushOutcome } from '../../refactoring/pushMethodCommand';

/**
 * Drives ExplorerController.pushMethod — the reveal-vs-reload branch after a push. Mocks the
 * pushMethod command and spies the controller's own navigation methods, so the test pins the
 * wiring (which side effect fires for which outcome) without a live tree or stone.
 */

const ITEM = { info: { selector: 'wildStatus' }, isMeta: false } as never;

function makeController(session: ActiveSession | undefined) {
  const sessionManager = {
    getSelectedSession: () => session,
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.className = 'Sub';
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 1;
  const reveal = vi
    .spyOn(ctl as unknown as { revealClass: () => Promise<void> }, 'revealClass')
    .mockResolvedValue();
  const reload = vi
    .spyOn(ctl as unknown as { reloadCurrentClassMethods: () => void }, 'reloadCurrentClassMethods')
    .mockImplementation(() => {});
  const closeStale = vi
    .spyOn(
      ctl as unknown as { closeStaleSourceMethodEditors: () => Promise<void> },
      'closeStaleSourceMethodEditors',
    )
    .mockResolvedValue();
  return { ctl, reveal, reload, closeStale };
}

const outcome = (over: Partial<PushOutcome> = {}): PushOutcome => ({
  applied: 2,
  moved: ['wildStatus'],
  targetClass: 'Super',
  revealClass: 'Super',
  isMeta: false,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('ExplorerController.pushMethod', () => {
  it('does nothing when there is no selected session', async () => {
    const { ctl, reveal, reload } = makeController(undefined);

    await ctl.pushMethod(ITEM, 'up');

    expect(pushMethod).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('passes the clicked method + direction to the command', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome());

    await ctl.pushMethod(ITEM, 'up');

    expect(pushMethod).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: 'up',
        sourceClass: 'Sub',
        selectors: ['wildStatus'],
        isMeta: false,
        dict: 1,
      }),
    );
  });

  it('reveals the target class and does not reload when the outcome names a reveal target', async () => {
    const { ctl, reveal, reload, closeStale } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome({ revealClass: 'Super' }));

    await ctl.pushMethod(ITEM, 'up');

    expect(closeStale).toHaveBeenCalled();
    expect(reveal).toHaveBeenCalledWith('UserGlobals', 1, 'Super', {
      revealMethod: { selector: 'wildStatus', isMeta: false },
    });
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads the source method list when the outcome has no reveal target', async () => {
    const { ctl, reveal, reload, closeStale } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome({ revealClass: null, targetClass: null }));

    await ctl.pushMethod(ITEM, 'down');

    expect(closeStale).toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does nothing further when the push was cancelled or nothing applied', async () => {
    const { ctl, reveal, reload, closeStale } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(undefined);

    await ctl.pushMethod(ITEM, 'up');

    expect(closeStale).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('pushing several selected methods', () => {
  const row = (selector: string, isMeta = false) => ({ info: { selector }, isMeta }) as never;

  it('pushes every selected method in one refactoring, so there is one preview and one undo', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome({ moved: ['a', 'b', 'c'] }));

    await ctl.pushMethods([row('a'), row('b'), row('c')], 'up');

    expect(pushMethod).toHaveBeenCalledTimes(1);
    expect(pushMethod).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: 'up',
        sourceClass: 'Sub',
        selectors: ['a', 'b', 'c'],
        isMeta: false,
      }),
    );
  });

  it('pushes down the same way', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome({ moved: ['a', 'b'], revealClass: 'Leaf' }));

    await ctl.pushMethods([row('a'), row('b')], 'down');

    expect(pushMethod).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 'down', selectors: ['a', 'b'] }),
    );
  });

  it('pushes instance-side and class-side methods each on their own side', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome());

    await ctl.pushMethods([row('a'), row('make', true), row('b')], 'up');

    expect(pushMethod).toHaveBeenCalledTimes(2);
    expect(pushMethod).toHaveBeenCalledWith(
      expect.objectContaining({ selectors: ['a', 'b'], isMeta: false }),
    );
    expect(pushMethod).toHaveBeenCalledWith(
      expect.objectContaining({ selectors: ['make'], isMeta: true }),
    );
  });

  it('stops after the first side when its push is cancelled', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(undefined);

    await ctl.pushMethods([row('a'), row('make', true)], 'up');

    expect(pushMethod).toHaveBeenCalledTimes(1);
    expect(pushMethod).toHaveBeenCalledWith(expect.objectContaining({ isMeta: false }));
  });

  it('pushes the second side from the dictionary the selection was in, even after browsing away', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockImplementationOnce(() => {
      ctl.state.dictName = 'Globals';
      ctl.state.dictIndex = 2;
      return Promise.resolve(outcome());
    });
    vi.mocked(pushMethod).mockResolvedValue(outcome());

    await ctl.pushMethods([row('a'), row('make', true)], 'up');

    expect(pushMethod).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceClass: 'Sub', isMeta: true, dict: 1 }),
    );
  });

  it('names a method selected twice only once', async () => {
    const { ctl } = makeController({} as ActiveSession);
    vi.mocked(pushMethod).mockResolvedValue(outcome());

    await ctl.pushMethods([row('a'), row('a')], 'up');

    expect(pushMethod).toHaveBeenCalledWith(expect.objectContaining({ selectors: ['a'] }));
  });

  it('does nothing for an empty selection', async () => {
    const { ctl } = makeController({} as ActiveSession);

    await ctl.pushMethods([], 'up');

    expect(pushMethod).not.toHaveBeenCalled();
  });
});
