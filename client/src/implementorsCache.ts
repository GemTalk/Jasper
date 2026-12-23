import * as vscode from 'vscode';
import { ActiveSession } from './sessionManager';
import * as queries from './browserQueries';
import { dedupeMethodResults, MethodSearchResult } from './queries/methodSearch';
import { maxEnvironment, sweepEnvironments } from './methodEnvironments';
import { onDidChangeMethods } from './methodsChanged';
import { messageOf } from './messageOf';

/** What a sweep of every environment found. `failure` is the first lookup that threw: the rows
 *  are then only part of the answer. `refused` says a busy session turned a lookup away. */
export interface Implementors {
  rows: MethodSearchResult[];
  failure?: string;
  refused: boolean;
}

/**
 * The implementors of a selector, looked up once and kept until methods change on the stone.
 * The lookup scans the whole image and blocks the extension host, and the selector hover and
 * Go to Definition (Ctrl+hover runs both) ask for the same selector over and over.
 *
 * A failure is kept, so a lost connection isn't asked again on every hover; a busy refusal is
 * not, since it says nothing about the answer.
 */
export class ImplementorsCache implements vscode.Disposable {
  private found = new Map<string, Implementors>();
  private subscription: vscode.Disposable;

  /** @param methodsChanged fires when methods may have changed on the stone. */
  constructor(methodsChanged: vscode.Event<unknown> = onDidChangeMethods) {
    this.subscription = methodsChanged(() => this.found.clear());
  }

  lookup(session: ActiveSession, selector: string): Implementors {
    const key = `${selector}|${session.id}|${maxEnvironment()}`;
    const kept = this.found.get(key);
    if (kept) return kept;

    let failure: string | undefined;
    let refused = false;
    // Guarded inside the sweep, so one environment that throws keeps what the others found.
    const rows = dedupeMethodResults(
      sweepEnvironments((env) => {
        try {
          return queries.quietly(() => queries.implementorsOf(session, selector, env));
        } catch (e) {
          if (queries.isBusyRefusal(e)) refused = true;
          failure ??= messageOf(e);
          return [];
        }
      }),
    );
    const implementors = { rows, failure, refused };
    if (!refused) this.found.set(key, implementors);
    return implementors;
  }

  dispose(): void {
    this.subscription.dispose();
  }
}
