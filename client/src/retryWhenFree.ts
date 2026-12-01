import * as vscode from 'vscode';
import { logWarning } from './gciLog';
import type { SessionManager } from './sessionManager';

/**
 * How long a session that refused a read must stay free before the read is
 * retried. A run made of many calls frees the session between them for
 * microseconds: a Transcript-streaming Execute It resumes once per write, and a
 * conditional breakpoint once per hit. Retrying at each of those gaps would
 * have the read refused (and logged) again.
 */
export const RETRY_AFTER_FREE_MS = 200;

export interface RetryWhenFreeHandlers {
  /** Read again what session `sessionId` refused. It has just been seen free. */
  retry(sessionId: number): void;
  /** Session `sessionId` logged out before it could be retried, so drop what it refused. */
  gone?(sessionId: number): void;
}

/**
 * Remembers which sessions refused a read because a run held them, and calls
 * `retry` once such a session has stayed free for {@link RETRY_AFTER_FREE_MS}.
 * A session busy again by then waits for its next free-up. Each refusal is
 * retried once; one made after its retry waits for the next free-up.
 *
 * The free-up comes from `SessionManager.onDidFreeSession`, which fires on a
 * later task. A refusal recorded in the same task chain as the refused call
 * can't miss it. One that `isBusy()` can't see (GemStone reporting a call in
 * progress) gets no free-up, and waits for the next run to end.
 */
export class RetryWhenFree implements vscode.Disposable {
  private readonly refusedBy = new Set<number>();
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  // Subscribed on the first refusal: most views never see one.
  private subscription: vscode.Disposable | undefined;
  private disposed = false;

  constructor(
    private readonly sessions: Pick<SessionManager, 'onDidFreeSession' | 'getSession'>,
    private readonly handlers: RetryWhenFreeHandlers,
  ) {}

  /** Session `sessionId` refused a read: retry once it is free. */
  refused(sessionId: number): void {
    if (this.disposed) return;
    this.subscription ??= this.sessions.onDidFreeSession((id) => this.onFreed(id));
    this.refusedBy.add(sessionId);
  }

  isWaiting(sessionId: number): boolean {
    return this.refusedBy.has(sessionId);
  }

  /** Drop session `sessionId`'s refusals, and a retry it was waiting to make. */
  forget(sessionId: number): void {
    this.refusedBy.delete(sessionId);
    clearTimeout(this.timers.get(sessionId));
    this.timers.delete(sessionId);
  }

  forgetAll(): void {
    for (const id of [...this.refusedBy, ...this.timers.keys()]) this.forget(id);
  }

  dispose(): void {
    this.disposed = true;
    this.forgetAll();
    this.subscription?.dispose();
    this.subscription = undefined;
  }

  private onFreed(id: number): void {
    if (!this.refusedBy.has(id)) return;
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => this.retryIfStillFree(id), RETRY_AFTER_FREE_MS),
    );
  }

  private retryIfStillFree(id: number): void {
    this.timers.delete(id);
    const session = this.sessions.getSession(id);
    if (!session || session.isLoggedOut()) {
      this.forget(id);
      this.handlers.gone?.(id);
      return;
    }
    if (session.isBusy()) return;
    // Forgotten first: a retry that is refused again records a new refusal.
    this.forget(id);
    try {
      this.handlers.retry(id);
    } catch (e) {
      logWarning(
        `[Session ${id}] Reading again after a run ended failed: ` +
          (e instanceof Error ? e.message : String(e)),
      );
    }
  }
}
