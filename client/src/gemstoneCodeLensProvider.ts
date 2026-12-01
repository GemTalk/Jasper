import * as vscode from 'vscode';
import { SessionManager, ActiveSession } from './sessionManager';
import { parseTopazDocument } from './topazFileIn';
import { extractSelector } from './methodPattern';
import * as queries from './browserQueries';
import { onDidChangeMethods } from './methodsChanged';
import { SMALLTALK_LANGUAGE } from './languageIds';

/**
 * The documents this provider is registered for: editors that hold GemStone
 * *source*.
 *
 * The senders/implementors lens is drawn above a method definition, so a
 * document that defines no method has no line for it to sit on — and an editor
 * showing something other than source should not have counts inserted into it at
 * all. In practice only a Topaz `method:`/`classmethod:` block yields one (see
 * provideCodeLenses); the rest are here because they are source a method could
 * be written in, and the parser is left to decide.
 *
 * Every entry names a language deliberately. A scheme-only filter — which this
 * used while the gemstone:// lens still existed, to beat the asynchronous
 * language tagging to the first paint — attaches the provider to every document
 * behind that scheme, class comments and class definitions included, just to be
 * told there is nothing to draw. gemstone:// is absent for the same reason its
 * counts moved to the selector hover: out of the document flow, the hover cannot
 * shove the source down.
 * See https://github.com/GemTalk/Jasper/issues/432.
 */
export const CODE_LENS_SELECTORS: vscode.DocumentFilter[] = [
  { scheme: 'untitled', language: SMALLTALK_LANGUAGE },
  { scheme: 'file', language: SMALLTALK_LANGUAGE },
  { scheme: 'file', language: 'gemstone-topaz' },
  { scheme: 'file', language: 'gemstone-tonel' },
];

/**
 * How long a session that refused a lookup must stay free before its lenses
 * are counted again. A run made of many calls frees the session between them
 * for microseconds: a Transcript-streaming Execute It resumes once per write,
 * and a conditional breakpoint once per hit. Recounting at each of those gaps
 * would redraw every lens and have each lookup refused (and logged) again.
 */
const RECOUNT_AFTER_FREE_MS = 200;

/**
 * How long after the last "methods changed" announcement the lenses are counted
 * again. Extract Method announces twice, with its new method's editor opening in
 * between; without this wait every visible lens would be counted twice, each
 * lookup blocking the extension host (~36 ms per lens on a 3.6.2 base image).
 */
export const RECOUNT_AFTER_CHANGE_MS = 250;

interface CodeLensData {
  selector: string;
  className?: string;
  isMeta: boolean;
  // Each method contributes two lenses on the same line: one for senders,
  // one for implementors. Keeping them as separate CodeLens objects (rather
  // than one lens with a combined "N senders | M implementors" title that
  // dispatches to senders only) gives the user two clickable links — one
  // per concept — and lets each link compute only its own count.
  kind: 'senders' | 'implementors';
}

/** A senders/implementors lens. It carries its own data because VS Code may resolve
 *  it after other files' lenses have been provided. */
class MethodCountLens extends vscode.CodeLens {
  constructor(
    range: vscode.Range,
    readonly data: CodeLensData,
  ) {
    super(range);
  }
}

/** Files `gemstone.fileInFile` can act on — the same pair of terms its editor menus
 *  are gated on, so the lens and the title-bar button appear on exactly the files. A
 *  `gemstone://` method is not a file on disk; a `.st` is Tonel, not Topaz, and has
 *  its own lens below. */
function isFileInTarget(document: vscode.TextDocument): boolean {
  return document.uri.scheme === 'file' && document.languageId === 'gemstone-topaz';
}

/** Files `gemstone.fileInFile` can act on that are TONEL: a `.st` on disk, which
 *  `languageIds.ts` maps to `gemstone-tonel` (issue #616). The command works out
 *  which reader the file needs, so both kinds get the same COMMAND; the lens title
 *  still names the format, so a developer with both kinds open can tell which
 *  reader will run. */
function isTonelFileInTarget(document: vscode.TextDocument): boolean {
  return document.uri.scheme === 'file' && document.languageId === 'gemstone-tonel';
}

/** The "file this in" link, at the very top of the document. Names its own document
 *  rather than letting the command fall back to the active editor, so the lens files
 *  in the file it is sitting on however focus happens to be arranged. */
function fileInLens(document: vscode.TextDocument): vscode.CodeLens {
  const top = new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0));
  return new vscode.CodeLens(top, {
    title: '$(desktop-download) File In to GemStone',
    command: 'gemstone.fileInFile',
    arguments: [document.uri],
  });
}

/** The same link for a Tonel file, naming the format so a developer with both kinds
 *  open can tell which reader will run. Same COMMAND as the Topaz lens -- there is one
 *  File In, and it works out from the file which reader to use; only the title differs.
 *  Unlike the Topaz lens it is NOT gated on the stone supporting Tonel: the command
 *  itself refuses and explains, which is more use than a lens that silently is not
 *  there. */
function tonelFileInLens(document: vscode.TextDocument): vscode.CodeLens {
  const top = new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0));
  return new vscode.CodeLens(top, {
    title: '$(desktop-download) File In Tonel to GemStone',
    command: 'gemstone.fileInFile',
    arguments: [document.uri],
  });
}

export class GemStoneCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

  /** Pending {@link scheduleCount} timers, so disposal can cancel deferred lookups
   *  (which would otherwise run blocking GCI against a torn-down session). */
  private countTimers = new Set<ReturnType<typeof setTimeout>>();
  private disposed = false;

  /**
   * Cache of resolved senders/implementors counts. Each `resolveCodeLens` runs
   * server `sendersOf`/`implementorsOf` lookups, which are costly for a popular
   * selector (hundreds of hits). VS Code re-resolves a document's lenses whenever
   * ANY CodeLens provider on that document fires a change — e.g. the debugger's
   * inline-values toggle — so without this cache every such toggle re-counted
   * senders/implementors (seconds for a method like `initialize`). Keyed by
   * kind|selector|class|meta|session|maxEnv; cleared on `refresh()`, which runs
   * once the extension stops announcing that methods changed on the stone.
   */
  private countCache = new Map<string, number>();

  /**
   * Counts whose last lookup a busy session refused, keyed like
   * {@link countCache}, each mapped to the id of the session that refused it.
   * A refusal isn't cached as a count (that would show `0 senders` until
   * methods next change). The next resolve shows the lens without a number and forgets
   * the key; the resolve after that looks up again. Retrying straight away
   * would loop while the session stays busy: the change fired after a lookup is
   * itself what makes VS Code re-resolve. The busy check in `resolveCodeLens`
   * stops that loop whenever `isBusy()` can see the busy call; this map still
   * covers a refusal it can't, such as GemStone reporting a call in progress.
   *
   * A session that stays free a moment also has its keys forgotten, and the
   * lenses redrawn so they look up again. Forgetting matters: the session may
   * free up before VS Code makes the resolve the refusal's own change asks for,
   * and that resolve would otherwise show the lens without a number and never
   * fire again. Only the refused keys go; the counts that succeeded stay.
   */
  private uncounted = new Map<string, number>();

  /**
   * Counts whose lookup failed for a reason other than a busy session (a lost
   * connection, say), keyed like {@link countCache}, each mapped to the error.
   * Shown without a number, with the error as tooltip, and not looked up again
   * until methods change: a lens resolves on every scroll and edit, and each
   * retry would flash the spinner and log the failure again.
   */
  private unavailable = new Map<string, string>();

  /**
   * Counts currently being computed (keyed like {@link countCache}). The
   * sendersOf/implementorsOf lookups BLOCK the extension host — for a popular
   * selector (`initialize`: hundreds of hits) that freeze lasts seconds. So a
   * lens shows a spinner placeholder and the count is computed on a later tick
   * ({@link scheduleCount}); the spinner paints first and keeps animating (it
   * lives in the editor's process, not the frozen host) until the count lands.
   * This set dedupes concurrent re-resolves so the lookup runs once per key.
   */
  private pending = new Set<string>();

  /**
   * The ids of the sessions that refused a lookup, or were too busy to be
   * asked, not yet recounted.
   * Explorer queries free a session on every click and expand, so without it
   * each one would redraw every open file's lenses for nothing, and a session
   * freeing up would recount lenses another, still busy, session refused.
   */
  private refusedBy = new Set<number>();
  private subscriptions: vscode.Disposable[];

  /** Per session id, the wait for that session to stay free (see {@link RECOUNT_AFTER_FREE_MS}). */
  private recountTimers = new Map<number, ReturnType<typeof setTimeout>>();

  /** The wait for announcements to stop (see {@link RECOUNT_AFTER_CHANGE_MS}). */
  private changeTimer: ReturnType<typeof setTimeout> | undefined;

  /** @param methodsChanged fires when methods may have changed on the stone, so every count is stale. */
  constructor(
    private sessionManager: SessionManager,
    methodsChanged: vscode.Event<unknown> = onDidChangeMethods,
  ) {
    this.subscriptions = [
      sessionManager.onDidFreeSession((id) => this.recountOnceStillFree(id)),
      methodsChanged(() => this.refreshOnceSettled()),
    ];
  }

  /**
   * Waits for session `id` to stay free a moment, then recounts what it
   * refused. A session busy again by then waits for its next free-up; one that
   * logged out meanwhile has nothing left to recount.
   */
  private recountOnceStillFree(id: number): void {
    if (!this.refusedBy.has(id)) return;
    clearTimeout(this.recountTimers.get(id));
    this.recountTimers.set(
      id,
      setTimeout(() => {
        this.recountTimers.delete(id);
        const session = this.sessionManager.getSession(id);
        if (!session || session.isLoggedOut()) {
          this.forgetRefusals(id);
          return;
        }
        if (session.isBusy()) return;
        this.forgetRefusals(id);
        this._onDidChangeCodeLenses.fire();
      }, RECOUNT_AFTER_FREE_MS),
    );
  }

  private refreshOnceSettled(): void {
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => this.refresh(), RECOUNT_AFTER_CHANGE_MS);
  }

  private forgetRefusals(id: number): void {
    this.refusedBy.delete(id);
    for (const [key, refusingId] of this.uncounted) {
      if (refusingId === id) this.uncounted.delete(key);
    }
  }

  private clearRecountTimers(): void {
    for (const timer of this.recountTimers.values()) clearTimeout(timer);
    this.recountTimers.clear();
  }

  refresh(): void {
    clearTimeout(this.changeTimer);
    this.changeTimer = undefined;
    // A count waiting to run would run again for the resolve this refresh asks for.
    for (const timer of this.countTimers) clearTimeout(timer);
    this.countTimers.clear();
    this.countCache.clear();
    this.uncounted.clear();
    this.unavailable.clear();
    this.refusedBy.clear();
    this.clearRecountTimers();
    this.pending.clear();
    this._onDidChangeCodeLenses.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const lenses: vscode.CodeLens[] = [];

    if (document.uri.scheme === 'gemstone') {
      return this.provideGemstoneCodeLenses(document);
    }

    // Topaz file — parse regions
    const text = document.getText();

    // A `.gs`/`.tpz` on disk is one of the two things File In reads (`.st` is the
    // other, lensed just below), and a user looking at one
    // has nowhere obvious to go: the command is an icon in the title bar, an entry in
    // a right-click menu, or palette wording they have to already know (#539). One
    // lens at the top says it in words, in the document itself.
    //
    // Built with its command already set rather than filled in by resolveCodeLens: a
    // lens that arrives late shoves the source down after first paint, which is the
    // jiggle #432 took the senders/implementors lenses off `gemstone://` methods for.
    if (isFileInTarget(document) && text.trim().length > 0) {
      lenses.push(fileInLens(document));
    }
    if (isTonelFileInTarget(document) && text.trim().length > 0) {
      lenses.push(tonelFileInLens(document));
    }

    const regions = parseTopazDocument(text);

    for (const region of regions) {
      if (region.kind !== 'smalltalk-method') continue;

      const firstLine = region.text.split('\n')[0];
      const selector = extractSelector(firstLine);
      if (!selector) continue;

      const range = new vscode.Range(
        new vscode.Position(region.startLine, 0),
        new vscode.Position(region.startLine, 0),
      );
      const isMeta = region.command === 'classmethod';
      lenses.push(...this.makeMethodLenses(range, selector, region.className, isMeta));
    }

    return lenses;
  }

  private provideGemstoneCodeLenses(_document: vscode.TextDocument): vscode.CodeLens[] {
    // #432: the editable gemstone:// method editor no longer carries a
    // senders/implementors CodeLens (it appeared after first paint and shoved the
    // source down — the "jiggle"). Those counts now live in the selector hover
    // (GemStoneHoverProvider) as clickable links, which is out of the document flow
    // and can't move the source. The topaz/file paths above keep their lenses.
    return [];
  }

  // Emit the senders + implementors pair on the same range, in that order.
  // VS Code preserves insertion order on a given range, so the user always
  // sees senders to the left of implementors.
  private makeMethodLenses(
    range: vscode.Range,
    selector: string,
    className: string | undefined,
    isMeta: boolean,
  ): vscode.CodeLens[] {
    return (['senders', 'implementors'] as const).map(
      (kind) => new MethodCountLens(range, { selector, className, isMeta, kind }),
    );
  }

  resolveCodeLens(codeLens: vscode.CodeLens): vscode.CodeLens {
    if (!(codeLens instanceof MethodCountLens)) return codeLens;
    const data = codeLens.data;

    const session = this.sessionManager.getSelectedSession();
    if (!session) {
      codeLens.command = {
        title: 'No session',
        command: '',
      };
      return codeLens;
    }

    const maxEnv = vscode.workspace.getConfiguration('gemstone').get<number>('maxEnvironment', 0);
    // Each lens computes only its own count. Cached so a forced re-resolve
    // (another provider on this doc changing) doesn't repeat the server work.
    const cacheKey = `${data.kind}|${data.selector}|${data.className ?? ''}|${data.isMeta}|${session.id}|${maxEnv}`;

    const count = this.countCache.get(cacheKey);
    if (count !== undefined) {
      codeLens.command = this.countCommand(count, data, session.id);
      return codeLens;
    }
    if (this.uncounted.delete(cacheKey)) {
      codeLens.command = this.countCommand(undefined, data, session.id);
      return codeLens;
    }
    const failure = this.unavailable.get(cacheKey);
    if (failure !== undefined) {
      codeLens.command = {
        ...this.countCommand(undefined, data, session.id),
        tooltip: `Count unavailable: ${failure}`,
      };
      return codeLens;
    }
    // Asking would only be refused, and each refusal redraws. The refusal is shown once per
    // key (see `uncounted`), so a second lens on the same method, in another editor, would ask
    // again on every redraw for as long as the session stays busy. A refusal `isBusy()` can't
    // see still goes through `uncounted`.
    if (!session.isLoggedOut() && session.isBusy()) {
      this.refusedBy.add(session.id);
      codeLens.command = this.countCommand(undefined, data, session.id);
      return codeLens;
    }

    // Not counted yet: show a spinner and compute on a later tick (see
    // `pending`). When the count lands, scheduleCount fires a change so VS Code
    // re-resolves this lens — now a cache hit — and the number replaces the spin.
    this.scheduleCount(data, session, maxEnv, cacheKey);
    const noun = data.kind === 'senders' ? 'senders' : 'implementors';
    codeLens.command = { title: `$(loading~spin) ${noun}…`, command: '' };
    return codeLens;
  }

  /**
   * The resolved link (singular/plural + click command); without a count when
   * the lookup was refused or failed, still clickable since the list runs its
   * own lookup.
   */
  private countCommand(
    count: number | undefined,
    data: CodeLensData,
    sessionId: number,
  ): vscode.Command {
    const noun = data.kind === 'senders' ? 'sender' : 'implementor';
    const title =
      count === undefined ? `${noun}s` : count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
    const command =
      data.kind === 'senders' ? 'gemstone.sendersOfSelector' : 'gemstone.implementorsOfSelector';
    return { title, command, arguments: [{ selector: data.selector, sessionId }] };
  }

  /**
   * Compute a senders/implementors count off the resolve path so the spinner
   * placeholder renders first, then cache it and fire a change to re-resolve.
   * Deferred (not awaited) because the lookups block the host; running them here
   * — after the placeholder is already on screen — keeps the spin visible.
   */
  private scheduleCount(
    data: CodeLensData,
    session: ActiveSession,
    maxEnv: number,
    cacheKey: string,
  ): void {
    if (this.pending.has(cacheKey)) return;
    this.pending.add(cacheKey);
    const timer = setTimeout(() => {
      this.countTimers.delete(timer);
      if (this.disposed) return; // editor/extension torn down before the timer fired
      let count = 0;
      let refused = false;
      let failure: string | undefined;
      for (let env = 0; env <= maxEnv; env++) {
        try {
          count += queries.quietly(() =>
            data.kind === 'senders'
              ? queries.sendersOf(session, data.selector, env).length
              : queries.implementorsOf(session, data.selector, env).length,
          );
        } catch (e) {
          // Either way the total is unknown, not zero. A refusal wins: the
          // session freeing up gives it a recount that may succeed.
          if (queries.isBusyRefusal(e)) refused = true;
          else failure ??= e instanceof Error ? e.message : String(e);
        }
      }
      if (refused) {
        this.uncounted.set(cacheKey, session.id);
        this.refusedBy.add(session.id);
      } else if (failure !== undefined) {
        this.unavailable.set(cacheKey, failure);
      } else {
        this.countCache.set(cacheKey, count);
      }
      this.pending.delete(cacheKey);
      this._onDidChangeCodeLenses.fire();
    }, 0);
    this.countTimers.add(timer);
  }

  /** Cancel pending count lookups and release the change emitter on teardown. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.changeTimer);
    for (const timer of this.countTimers) clearTimeout(timer);
    this.countTimers.clear();
    this.uncounted.clear();
    this.unavailable.clear();
    this.pending.clear();
    this.refusedBy.clear();
    this.clearRecountTimers();
    for (const subscription of this.subscriptions) subscription.dispose();
    this._onDidChangeCodeLenses.dispose();
  }
}
