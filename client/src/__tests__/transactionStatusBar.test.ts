import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import {
  registerTransactionStatusBar,
  transactionStatusIcon,
  transactionStatusText,
  transactionStatusTooltip,
} from '../transactionStatusBar';
import { autoCommitAfterWrite } from '../autoCommit/autoCommitRunner';
import type { ActiveSession, SessionManager } from '../sessionManager';

function session(
  transactionMode: ActiveSession['transactionMode'],
  inTransaction: boolean | undefined,
  needsCommit?: boolean,
): ActiveSession {
  return { id: 2, transactionMode, inTransaction, needsCommit } as unknown as ActiveSession;
}

describe('what the status bar says', () => {
  // The glyph carries the part that matters at a glance: filled means a commit
  // can land right now, hollow means it cannot.
  it('fills the circle exactly when the session is in a transaction', () => {
    expect(transactionStatusIcon(session('autoBegin', true))).toBe('circle-filled');
    expect(transactionStatusIcon(session('manualBegin', true))).toBe('circle-filled');
    expect(transactionStatusIcon(session('manualBegin', false))).toBe('circle-outline');
  });

  it('gives transactionless its own glyph — a mode for looking, not writing', () => {
    expect(transactionStatusIcon(session('transactionless', false))).toBe('eye');
  });

  it('drops the eye once a transactionless session is actually in a transaction', () => {
    // It can happen (an explicit begin does work under transactionless), and the
    // eye would then be saying the opposite of what Commit does.
    expect(transactionStatusIcon(session('transactionless', true))).toBe('circle-filled');
  });

  it('does not guess when the state could not be read', () => {
    expect(transactionStatusIcon(session(undefined, undefined))).toBe('question');
    // Nor for a transactionless session whose in-transaction probe failed: the
    // eye would claim "outside a transaction" while Commit stays enabled.
    expect(transactionStatusIcon(session('transactionless', undefined))).toBe('question');
    expect(transactionStatusText(session(undefined, undefined))).toBe('$(question) Unknown');
  });

  it('names the mode, and the transaction state where it varies', () => {
    expect(transactionStatusText(session('autoBegin', true))).toBe('$(circle-filled) Auto-Begin');
    expect(transactionStatusText(session('manualBegin', false))).toBe(
      '$(circle-outline) Manual · not in transaction',
    );
  });

  it('marks uncommitted changes with a trailing star, and only when there are some', () => {
    expect(transactionStatusText(session('autoBegin', true, true))).toBe(
      '$(circle-filled) Auto-Begin *',
    );
    expect(transactionStatusText(session('autoBegin', true, false))).toBe(
      '$(circle-filled) Auto-Begin',
    );
    // Not knowing is not the same as having changes: no star.
    expect(transactionStatusText(session('autoBegin', true, undefined))).toBe(
      '$(circle-filled) Auto-Begin',
    );
  });
});

describe('the status bar tooltip', () => {
  it('spells out what the session can do right now, not just the mode’s name', () => {
    const md = transactionStatusTooltip(session('manualBegin', false));
    expect(md.value).toContain('Commit: unavailable');
    expect(md.value).toContain('Begin Transaction: available');
    expect(md.value).toContain('Abort: always available');
    expect(md.value).toContain('Click to change the transaction mode');
  });

  it('names the transaction mode as such in its heading', () => {
    expect(transactionStatusTooltip(session('manualBegin', false)).value).toContain(
      '**Session 2 — Transaction mode: Manual · not in transaction**',
    );
  });

  it.each([
    [true, 'Uncommitted changes: yes — Commit keeps them, Abort discards them'],
    [false, 'Uncommitted changes: none'],
    [undefined, 'Uncommitted changes: not known'],
  ])('says whether there are uncommitted changes (%s)', (needsCommit, line) => {
    expect(transactionStatusTooltip(session('autoBegin', true, needsCommit)).value).toContain(line);
  });

  it('reports Commit as available inside a transaction', () => {
    expect(transactionStatusTooltip(session('manualBegin', true)).value).toContain(
      'Commit: available',
    );
  });

  // "not needed in this mode" is a claim about the mode, so it must not be made
  // when the mode — or the transaction state Begin also depends on — is the
  // thing that could not be read.
  it.each([
    ['the mode', session(undefined, false)],
    ['the transaction state', session('manualBegin', undefined)],
  ])('does not blame the mode for Begin when %s could not be read', (_what, s) => {
    const value = transactionStatusTooltip(s).value;

    expect(value).toContain('Begin Transaction: unavailable');
    expect(value).toContain('could not be read');
    expect(value).not.toContain('not needed in this mode');
  });

  it.each([
    ['an Auto-Begin session', session('autoBegin', true), 'not needed in this mode'],
    [
      'a Manual session already in a transaction',
      session('manualBegin', true),
      'not needed — already in a transaction',
    ],
    // Withheld on purpose rather than unneeded: the way to write is a switch.
    [
      'a Transactionless session',
      session('transactionless', false),
      'not offered in Transactionless — switch to Manual to write',
    ],
  ])('says why Begin is not offered to %s', (_who, s, reason) => {
    expect(transactionStatusTooltip(s).value).toContain(`Begin Transaction: ${reason}`);
  });
});

describe('registering the status bar', () => {
  // One list per event, not one shared list: the item has to be redrawn on each
  // of the four, and a single list lets any one subscription be deleted while the
  // other three keep every assertion green.
  let handlers: Record<string, Array<() => void>>;
  let selected: ActiveSession | undefined;
  let refreshTransactionState: ReturnType<typeof vi.fn>;
  let context: vscode.ExtensionContext;

  function stubSessionManager(): SessionManager {
    handlers = { selection: [], add: [], remove: [], transactionState: [] };
    const subscribe = (event: string) => (h: () => void) => {
      handlers[event].push(h);
      return { dispose: vi.fn() };
    };
    refreshTransactionState = vi.fn();
    return {
      getSelectedSession: () => selected,
      refreshTransactionState,
      onDidChangeSelection: subscribe('selection'),
      onDidAddSession: subscribe('add'),
      onDidRemoveSession: subscribe('remove'),
      onDidChangeTransactionState: subscribe('transactionState'),
    } as unknown as SessionManager;
  }

  function register() {
    context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
    registerTransactionStatusBar(context, stubSessionManager());
    return vi.mocked(vscode.window.createStatusBarItem).mock.results.at(-1)!.value;
  }

  beforeEach(() => {
    vi.mocked(vscode.window.createStatusBarItem).mockClear();
    selected = undefined;
  });

  afterEach(() => {
    context?.subscriptions.forEach((d) => d.dispose());
    vi.useRealTimers();
  });

  it('hides itself when no session is selected — there is no mode to report', () => {
    const item = register();
    expect(item.hide).toHaveBeenCalled();
    expect(item.show).not.toHaveBeenCalled();
  });

  it('shows the selected session’s state, and clicking it changes the mode', () => {
    selected = session('manualBegin', true);
    const item = register();
    expect(item.show).toHaveBeenCalled();
    expect(item.text).toBe('$(circle-filled) Manual · in transaction');
    expect(item.command).toBe('gemstone.setTransactionMode');
  });

  it('redraws when the transaction state moves, without a session change', () => {
    selected = session('manualBegin', false);
    const item = register();
    expect(item.text).toBe('$(circle-outline) Manual · not in transaction');

    selected = session('manualBegin', true);
    // Only the transaction-state subscription, so this fails if that one is the
    // one that goes missing. A commit under manualBegin moves the state without
    // moving the selection, and nothing else would redraw the item.
    handlers.transactionState.forEach((h) => h());
    expect(item.text).toBe('$(circle-filled) Manual · in transaction');
  });

  it.each(['selection', 'add', 'remove'] as const)('redraws on %s too', (event) => {
    selected = session('manualBegin', false);
    const item = register();
    selected = session('autoBegin', true);
    handlers[event].forEach((h) => h());
    expect(item.text).toBe('$(circle-filled) Auto-Begin');
  });

  describe('re-checking for uncommitted changes', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      selected = session('autoBegin', true, false);
    });

    /** A session whose busy state the test controls, and whose freeing it can trigger. */
    function writable(id: number) {
      const freed = new Set<() => void>();
      const s = {
        id,
        busy: false,
        isBusy: () => s.busy,
        onFreed: (l: () => void) => {
          freed.add(l);
          return () => freed.delete(l);
        },
        free: () => {
          s.busy = false;
          [...freed].forEach((l) => l());
        },
        freedListeners: freed,
      };
      return s;
    }

    function writeTo(s: number | ReturnType<typeof writable>) {
      const target = typeof s === 'number' ? writable(s) : s;
      autoCommitAfterWrite(target as unknown as ActiveSession, 'test write');
    }

    it('re-reads the session a write landed on, such as a save or an Inspector edit', () => {
      register();
      writeTo(5);
      vi.runAllTimers();
      expect(refreshTransactionState).toHaveBeenCalledWith(5);
    });

    it('reads each session once, however many writes land together', () => {
      register();
      // A File In writes many times.
      writeTo(2);
      writeTo(2);
      writeTo(2);
      writeTo(5);
      vi.runAllTimers();
      expect(refreshTransactionState.mock.calls).toEqual([[2], [5]]);
    });

    it('waits for a busy session to be free, rather than leaving a stale answer', () => {
      register();
      const s = writable(2);
      s.busy = true; // a save's Explorer reload still holds it
      writeTo(s);
      vi.runAllTimers();
      expect(refreshTransactionState).not.toHaveBeenCalled();

      s.free();
      vi.runAllTimers();
      expect(refreshTransactionState).toHaveBeenCalledWith(2);
      expect(s.freedListeners.size).toBe(0);
    });

    it('waits once for a busy session, however many writes land on it', () => {
      register();
      const s = writable(2);
      s.busy = true;
      writeTo(s);
      vi.runAllTimers();
      writeTo(s);
      vi.runAllTimers();
      expect(s.freedListeners.size).toBe(1);

      s.free();
      vi.runAllTimers();
      expect(refreshTransactionState.mock.calls).toEqual([[2]]);
    });

    it('stops waiting for a busy session once disposed', () => {
      register();
      const s = writable(2);
      s.busy = true;
      writeTo(s);
      vi.runAllTimers();
      context.subscriptions.forEach((d) => d.dispose());
      expect(s.freedListeners.size).toBe(0);
    });

    it('stops listening for writes once disposed', () => {
      register();
      context.subscriptions.forEach((d) => d.dispose());
      writeTo(2);
      vi.runAllTimers();
      expect(refreshTransactionState).not.toHaveBeenCalled();
    });
  });

  it('hides again when the last session goes away', () => {
    selected = session('autoBegin', true);
    const item = register();
    selected = undefined;
    handlers.remove.forEach((h) => h());
    expect(item.hide).toHaveBeenCalled();
  });
});
