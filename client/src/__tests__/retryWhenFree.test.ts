import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { EventEmitter } from 'vscode';
import { RetryWhenFree, RETRY_AFTER_FREE_MS } from '../retryWhenFree';
import type { ActiveSession } from '../activeSession';

interface FakeSession {
  id: number;
  busy: boolean;
  loggedOut: boolean;
}

let sessions: Map<number, FakeSession>;
let freed: EventEmitter<number>;
let subscriptions: number;
let retried: number[];
let gone: number[];
let retry: RetryWhenFree;

function session(id: number): FakeSession {
  const s = { id, busy: false, loggedOut: false };
  sessions.set(id, s);
  return s;
}

const manager = () => ({
  onDidFreeSession: (listener: (id: number) => void) => {
    subscriptions++;
    return freed.event(listener);
  },
  getSession: (id: number) => {
    const s = sessions.get(id);
    if (!s) return undefined;
    return {
      id,
      isBusy: () => {
        if (s.loggedOut) throw new Error('logged out');
        return s.busy;
      },
      isLoggedOut: () => s.loggedOut,
    } as unknown as ActiveSession;
  },
});

// The manager announces a free session on a later task, as SessionManager does.
function announceFree(id: number): void {
  freed.fire(id);
}

function settle(): void {
  vi.advanceTimersByTime(RETRY_AFTER_FREE_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
  sessions = new Map();
  freed = new EventEmitter<number>();
  subscriptions = 0;
  retried = [];
  gone = [];
  retry = new RetryWhenFree(manager(), {
    retry: (id) => retried.push(id),
    gone: (id) => gone.push(id),
  });
});

afterEach(() => {
  retry.dispose();
  vi.useRealTimers();
});

describe('a read a busy session refused is retried once the session is free', () => {
  it('retries once the session that refused stays free a moment', () => {
    session(1);
    retry.refused(1);

    announceFree(1);
    settle();

    expect(retried).toEqual([1]);
  });

  it('waits until the session has stayed free a moment before retrying', () => {
    session(1);
    retry.refused(1);

    announceFree(1);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS - 1);

    expect(retried).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(retried).toEqual([1]);
  });

  // A run made of many calls frees the session for a moment between them.
  it('retries once, after the last of several quick free-ups', () => {
    session(1);
    retry.refused(1);

    announceFree(1);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS / 2);
    announceFree(1);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS / 2);
    announceFree(1);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS - 1);

    expect(retried).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(retried).toEqual([1]);
  });

  it('retries once for several refusals before the session frees up', () => {
    session(1);
    retry.refused(1);
    retry.refused(1);
    retry.refused(1);

    announceFree(1);
    settle();

    expect(retried).toEqual([1]);
  });

  it('covers a refusal made while waiting for the session to stay free with that same retry', () => {
    session(1);
    retry.refused(1);
    announceFree(1);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS / 2);

    retry.refused(1);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS / 2);

    expect(retried).toEqual([1]);
  });

  it('retries only once for a refusal, however often the session frees up after', () => {
    session(1);
    retry.refused(1);
    announceFree(1);
    settle();

    announceFree(1);
    settle();

    expect(retried).toEqual([1]);
  });

  it('retries again for a refusal made after the last retry', () => {
    session(1);
    retry.refused(1);
    announceFree(1);
    settle();

    retry.refused(1);
    announceFree(1);
    settle();

    expect(retried).toEqual([1, 1]);
  });

  it('does not retry when a session that refused nothing frees up', () => {
    session(1);
    session(2);
    retry.refused(1);

    announceFree(2);
    settle();

    expect(retried).toEqual([]);
  });

  it('retries only the session that freed up, and keeps waiting for the other', () => {
    session(1);
    session(2);
    retry.refused(1);
    retry.refused(2);

    announceFree(1);
    settle();
    expect(retried).toEqual([1]);

    announceFree(2);
    settle();
    expect(retried).toEqual([1, 2]);
  });

  it('does not retry before the session frees up, however long it stays busy', () => {
    session(1).busy = true;
    retry.refused(1);

    vi.advanceTimersByTime(60_000);

    expect(retried).toEqual([]);
  });
});

describe('a session busy again, or gone, by the time it would be retried', () => {
  it('waits for the next free-up when the session is busy again a moment after freeing up', () => {
    const s = session(1);
    retry.refused(1);
    announceFree(1);
    s.busy = true;
    settle();

    expect(retried).toEqual([]);

    s.busy = false;
    announceFree(1);
    settle();
    expect(retried).toEqual([1]);
  });

  it('gives up on a session that logged out, and says it is gone', () => {
    const s = session(1);
    retry.refused(1);
    announceFree(1);
    s.loggedOut = true;
    settle();

    expect(retried).toEqual([]);
    expect(gone).toEqual([1]);
  });

  it('gives up on a session the manager no longer has, and says it is gone', () => {
    session(1);
    retry.refused(1);
    announceFree(1);
    sessions.delete(1);
    settle();

    expect(retried).toEqual([]);
    expect(gone).toEqual([1]);
  });

  it('does not retry a session it gave up on when it frees up again', () => {
    const s = session(1);
    retry.refused(1);
    announceFree(1);
    s.loggedOut = true;
    settle();

    s.loggedOut = false;
    announceFree(1);
    settle();

    expect(retried).toEqual([]);
  });
});

describe('forgetting refusals', () => {
  it('does not retry a session whose refusals were forgotten', () => {
    session(1);
    retry.refused(1);
    announceFree(1);

    retry.forget(1);
    settle();

    expect(retried).toEqual([]);
  });

  it('keeps the other sessions when one is forgotten', () => {
    session(1);
    session(2);
    retry.refused(1);
    retry.refused(2);

    retry.forget(1);
    announceFree(1);
    announceFree(2);
    settle();

    expect(retried).toEqual([2]);
  });

  it('cancels every pending retry when everything is forgotten', () => {
    session(1);
    session(2);
    retry.refused(1);
    retry.refused(2);
    announceFree(1);
    announceFree(2);

    retry.forgetAll();
    settle();

    expect(retried).toEqual([]);
  });

  it('says whether a session has a refusal waiting', () => {
    session(1);
    expect(retry.isWaiting(1)).toBe(false);

    retry.refused(1);
    expect(retry.isWaiting(1)).toBe(true);

    announceFree(1);
    settle();
    expect(retry.isWaiting(1)).toBe(false);
  });
});

describe('listening for free sessions', () => {
  // Views that never see a refusal pay nothing for it.
  it('does not listen until the first refusal', () => {
    expect(subscriptions).toBe(0);

    session(1);
    retry.refused(1);
    retry.refused(1);

    expect(subscriptions).toBe(1);
  });

  it('stops listening once disposed, and drops a retry it was waiting to make', () => {
    session(1);
    retry.refused(1);
    announceFree(1);

    retry.dispose();
    settle();
    announceFree(1);
    settle();

    expect(retried).toEqual([]);
  });

  it('still retries the other sessions when one retry throws', () => {
    session(1);
    session(2);
    const throwing = new RetryWhenFree(manager(), {
      retry: (id) => {
        retried.push(id);
        if (id === 1) throw new Error('reload failed');
      },
    });
    throwing.refused(1);
    throwing.refused(2);

    announceFree(1);
    announceFree(2);
    settle();

    expect(retried).toEqual([1, 2]);
    throwing.dispose();
  });
});
