/**
 * Opening a result from GemStone Search brings the GemStone Explorer up.
 *
 * `openMethod` and `openClass` open the document and leave the Explorer to catch
 * up through `syncToEditor`, so with the sidebar on another view container the
 * jump used to land you in an editor with no sight of where you were in the
 * tree. The container is now shown first and the document opened second, so the
 * cascade has visible panes to reveal into and keyboard focus still ends in the
 * editor you asked for.
 *
 * The exception is `preserveFocus`, which is the Spotter arrow-keying through
 * its references list: taking the sidebar — and the focus with it — on every row
 * would make that list unusable, so the jump there stays an open and nothing
 * more.
 *
 * The container focus is matched loosely, with the helper
 * explorerContainerFocus.test.ts shares (src/__tests__/helpers/) rather than a
 * copy of it.
 *
 * Covers https://github.com/GemTalk/Jasper/issues/629
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../gciLog', async () => {
  const actual = await vi.importActual<typeof import('../../gciLog')>('../../gciLog');
  return { ...actual, logWarning: vi.fn() };
});

import * as vscode from 'vscode';
import { buildOmniHandlers } from '../omniSearchCommand';
import {
  focusedTheExplorerContainer as sawContainerFocus,
  showsTheExplorerContainer,
} from '../../__tests__/helpers/explorerContainerFocus';

const executeCommand = vi.mocked(vscode.commands.executeCommand);

function focusedTheExplorerContainer(): boolean {
  return sawContainerFocus(executeCommand);
}

/** Where each of the two halves of the jump landed in the command log, so the
 *  ORDER can be asserted and not just that both happened. -1 for "never ran". */
function jumpOrder(): { container: number; open: number } {
  const commands = executeCommand.mock.calls.map((c) => String(c[0]));
  return {
    container: commands.findIndex(showsTheExplorerContainer),
    open: commands.indexOf('gemstone.openDocument'),
  };
}

beforeEach(() => vi.clearAllMocks());

/** The handlers are void-returning but open the document after awaiting the container
 *  focus, so the open lands a microtask later. Drain the queue before asserting. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('opening a Search result', () => {
  it('brings the GemStone Explorer up when a method is opened', async () => {
    void buildOmniHandlers().openMethod({
      kind: 'openMethod',
      sessionId: 7,
      dictName: 'UserGlobals',
      className: 'Account',
      isMeta: false,
      category: 'accessing',
      selector: 'balance',
      environmentId: 0,
      dictIndex: 1,
    });
    await settled();

    expect(focusedTheExplorerContainer()).toBe(true);
    // And the editor still opens — the focus is added to the jump, not instead of it.
    expect(executeCommand.mock.calls.some((c) => c[0] === 'gemstone.openDocument')).toBe(true);
    // The order is the point, not merely that both ran: the cascade the open
    // triggers is skipped for any pane that is not visible yet, so showing the
    // container second would leave the jump exactly as broken as before.
    const { container, open } = jumpOrder();
    expect(container).toBeGreaterThanOrEqual(0);
    expect(container).toBeLessThan(open);
  });

  it('leaves the sidebar alone when the caller asked to preserve focus', async () => {
    // The Spotter arrow-keying through its references list. Taking the sidebar —
    // and the keyboard focus with it — on every row would make the list unusable.
    void buildOmniHandlers({ preserveFocus: true, preview: false }).openMethod({
      kind: 'openMethod',
      sessionId: 7,
      dictName: 'UserGlobals',
      className: 'Account',
      isMeta: false,
      category: 'accessing',
      selector: 'balance',
      environmentId: 0,
      dictIndex: 1,
    });
    await settled();

    expect(focusedTheExplorerContainer()).toBe(false);
    expect(executeCommand.mock.calls.some((c) => c[0] === 'gemstone.openDocument')).toBe(true);
  });

  it('brings the GemStone Explorer up when a class is opened', async () => {
    void buildOmniHandlers().openClass({
      kind: 'openClass',
      sessionId: 7,
      dictName: 'UserGlobals',
      className: 'Account',
      dictIndex: 1,
    });
    await settled();

    expect(focusedTheExplorerContainer()).toBe(true);
    const { container, open } = jumpOrder();
    expect(container).toBeGreaterThanOrEqual(0);
    expect(container).toBeLessThan(open);
  });
});

describe("opening a Search result with the Methods pane's find box open", () => {
  const CLOSE = 'gemstone.explorer.closeMethodsFindBox';
  const method = {
    kind: 'openMethod',
    sessionId: 7,
    dictName: 'UserGlobals',
    className: 'Account',
    isMeta: false,
    category: 'accessing',
    selector: 'balance',
    environmentId: 0,
    dictIndex: 1,
  } as const;
  const run = () => executeCommand.mock.calls.map((c) => String(c[0]));

  it('closes the find box before opening the method, so the method gets a row to land on', async () => {
    void buildOmniHandlers().openMethod(method);
    await settled();

    expect(run().indexOf(CLOSE)).toBeGreaterThanOrEqual(0);
    expect(run().indexOf(CLOSE)).toBeLessThan(run().indexOf('gemstone.openDocument'));
  });

  it('leaves the find box alone when arrow-keying through the Spotter keeps the focus', async () => {
    void buildOmniHandlers({ preserveFocus: true, preview: false }).openMethod(method);
    await settled();

    expect(run()).not.toContain(CLOSE);
  });

  it('leaves the find box alone when a class is opened', async () => {
    void buildOmniHandlers().openClass({
      kind: 'openClass',
      sessionId: 7,
      dictName: 'UserGlobals',
      className: 'Account',
      dictIndex: 1,
    });
    await settled();

    expect(run()).not.toContain(CLOSE);
  });

  it('still opens the method when closing the find box fails', async () => {
    executeCommand.mockImplementation((id: string) =>
      id === CLOSE ? Promise.reject(new Error('no such command')) : Promise.resolve(undefined),
    );
    void buildOmniHandlers().openMethod(method);
    await settled();

    expect(run()).toContain('gemstone.openDocument');
  });

  afterEach(() => executeCommand.mockReset());
});
