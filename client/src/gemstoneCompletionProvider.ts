import * as vscode from 'vscode';
import { SessionManager, ActiveSession } from './sessionManager';
import * as queries from './browserQueries';
import { sessionForDocument } from './selectorProviders';
import { completionEnabled } from './completionSetting';
import { logInfo } from './gciLog';

/** How long a class selection settles before its completions are fetched. Clicking
 *  through classes is a navigation gesture, so a prime must not fire once per row
 *  passed through on the way to the one wanted. */
const PRIME_DEBOUNCE_MS = 250;

/** Most selectors one prefix lookup brings back. A list cut off here can't answer a longer
 *  prefix, so the next keystroke asks the stone again. */
export const SELECTOR_PREFIX_LIMIT = 1000;

/** Prefix lookups kept per provider before they are all dropped; a bound, not a tuning knob. */
const MAX_PREFIX_ENTRIES = 200;

interface PrefixLookup {
  items: vscode.CompletionItem[];
  complete: boolean;
}

const WORD_BEFORE_CURSOR = /[A-Za-z0-9_]*$/;
const RECEIVER_BEFORE_WORD = /([A-Za-z_][A-Za-z0-9_]*)\s+$/;

export class GemStoneCompletionProvider implements vscode.CompletionItemProvider {
  private nameCache = new Map<number, { items: vscode.CompletionItem[]; classes: Set<string> }>();
  /** Kept apart from {@link nameCache} so the hover and Go to Definition still find a class
   *  when the dictionary or global names can't be read. */
  private classCache = new Map<number, queries.ClassNameEntry[]>();
  private selectorCache = new Map<string, vscode.CompletionItem[]>();
  private prefixCache = new Map<string, PrefixLookup>();
  private instVarCache = new Map<string, vscode.CompletionItem[]>();
  private primeTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * The cache lifecycle lives here rather than at the call sites, because these
   * maps are only correct for as long as the image they were read from is.
   *
   * Session selection and removal clear EVERYTHING rather than the entries for one
   * session. Every map is keyed by session id, and a registered session's id
   * is never reused, so a reconnect cannot serve a name list from the old
   * connection. A full clear is also what the workspace symbol provider does on
   * the same signal, and the cost is one refetch on the next request. It doubles
   * as the only bound on how much these maps hold: there is no LRU or TTL, so
   * without this a long session accumulated one selector array per class ever
   * browsed.
   */
  constructor(private sessionManager: SessionManager) {
    sessionManager.onDidChangeSelection(() => this.invalidateCache());
    sessionManager.onDidRemoveSession(() => this.invalidateCache());
  }

  invalidateCache(): void {
    this.nameCache.clear();
    this.classCache.clear();
    this.selectorCache.clear();
    this.prefixCache.clear();
    this.instVarCache.clear();
  }

  /**
   * Drop one class's selectors and instance variables, for a compile that changed
   * exactly that class, and that session's prefix lookups, which a new selector
   * makes short. Kept narrow on purpose: dropping every map over a compile would
   * throw away the image-wide name list — much the most expensive to refetch —
   * every time a method is saved.
   */
  invalidateClass(sessionId: number, className: string): void {
    const key = `${sessionId}:${className}`;
    this.selectorCache.delete(key);
    this.selectorCache.delete(`${key} class`);
    this.instVarCache.delete(key);
    for (const k of this.prefixCache.keys()) {
      if (k.startsWith(`${sessionId}:`)) this.prefixCache.delete(k);
    }
  }

  /** Drop the image-wide list of class, dictionary and global names, for a change
   *  that can add or remove one: a class definition, a commit or an abort, and the
   *  Explorer removing, moving, renaming or adding a class or removing a dictionary. */
  invalidateNames(): void {
    this.nameCache.clear();
    this.classCache.clear();
  }

  /**
   * A method or class definition was just compiled at `uri`, so whatever that URI's
   * class had cached is now a version behind. A class-definition compile can also
   * introduce a name the name list has never seen, hence the second drop.
   *
   * The session is read off the URI's authority, which is where a `gemstone://` URI
   * carries the session it belongs to, and where the Explorer and GemStone Search
   * hooks registered beside this one read it from. NOT from the current selection:
   * with two sessions open, a compile can land on a document belonging to the one
   * that is not selected, and keying off the selection there would drop the SELECTED
   * session's entry and leave the genuinely stale one in the cache — worse than not
   * invalidating at all, because a cache was cleared and the staleness survived.
   */
  invalidateForCompiledUri(uri: vscode.Uri, definitionChanged = false): void {
    const sessionId = parseInt(uri.authority, 10);
    const className = this.extractClassName(uri);
    if (!Number.isNaN(sessionId) && className) this.invalidateClass(sessionId, className);
    if (definitionChanged) this.invalidateNames();
  }

  /**
   * Warm a class's completions ahead of the first request for them.
   *
   * Selecting a class in the Explorer is the strongest available signal that its
   * methods are about to be read or edited, and provideCompletionItems is
   * SYNCHRONOUS — the first request for a class pays getAllSelectors and
   * getInstVarNames inline, on the keystroke. Priming here is about removing that
   * stall, not merely moving it.
   *
   * Deliberately not seeded from the class's own selectors, which the Explorer
   * already has in hand: completion asks for `allSelectors`, which includes the
   * inherited chain and is a strictly larger set. A warm-but-partial list is worse
   * than a cold correct one, because nothing would later notice it was short.
   *
   * Warms the session the class was selected IN, which the Explorer passes through,
   * rather than whatever is selected when the debounce expires: the two can differ,
   * because the fetch is deliberately a quarter-second behind the gesture.
   *
   * Best-effort throughout. Debounced, so clicking through classes does not fire a
   * fetch per row; off the gesture, so selection stays immediate; and failures are
   * swallowed exactly as the fetches below already swallow them — a prime that does
   * not happen costs a slow first completion, which is where this started.
   */
  primeClass(sessionId: number, className: string): void {
    if (this.primeTimer) clearTimeout(this.primeTimer);
    if (!completionEnabled()) return;
    this.primeTimer = setTimeout(() => {
      this.primeTimer = undefined;
      // Gone in the meantime (logged out, session closed) — nothing to warm, and the
      // caches for it were cleared by onDidRemoveSession anyway.
      const session = this.sessionManager.getSession(sessionId);
      if (!session) return;
      // Straight through the same getters the provider uses, so a primed entry is
      // byte-for-byte what a request would have cached and can never disagree with it.
      this.getInstVarItems(session, className);
      this.getSelectorItems(session, className);
    }, PRIME_DEBOUNCE_MS);
  }

  /** Cancels a prime still waiting out its debounce. */
  dispose(): void {
    if (this.primeTimer) clearTimeout(this.primeTimer);
    this.primeTimer = undefined;
  }

  /**
   * The case of the word being typed decides what is offered: a capital starts a class,
   * dictionary or global name, a lowercase letter a method name. A method name after a
   * class name is one of that class's class-side methods; anywhere else it can be any
   * method in the image, looked up by the letters typed so far. With nothing typed, the
   * start of an expression offers names, and a position after a word offers a method
   * editor's own instance variables and methods.
   */
  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.CompletionList {
    if (!completionEnabled()) return new vscode.CompletionList([]);
    const session = sessionForDocument(this.sessionManager, document);
    if (!session) return new vscode.CompletionList([]);

    const before = document.lineAt(position.line).text.slice(0, position.character);
    const word = WORD_BEFORE_CURSOR.exec(before)![0];
    const receiver = RECEIVER_BEFORE_WORD.exec(before.slice(0, before.length - word.length))?.[1];
    // VS Code's own filter matches the typed letters scattered through a name, in any case
    // (`Glo` offers `GsLog`). So only names that start with the word, exactly, are offered,
    // and the list is always incomplete: VS Code then asks again on every keystroke instead
    // of filtering this list itself.
    const startingWithWord = (items: vscode.CompletionItem[]) =>
      new vscode.CompletionList(
        items.filter((i) => (i.label as string).startsWith(word)),
        true,
      );

    if (/^[A-Z]/.test(word)) return startingWithWord(this.getNameItems(session));

    if (receiver && this.isClassName(session, receiver)) {
      return startingWithWord(this.getSelectorItems(session, `${receiver} class`));
    }

    if (/^[0-9]/.test(word)) return new vscode.CompletionList([]);

    // With nothing typed, a word in front means a message goes here, not a name. Only the
    // method's own class has a short enough list of methods to offer without a prefix.
    const className = this.extractClassName(document.uri);
    if (word.length === 0) {
      if (!receiver) return startingWithWord(this.getNameItems(session));
      return startingWithWord(className ? this.getOwnItems(session, className) : []);
    }

    const lookup = this.getPrefixItems(session, word);
    if (!className) return startingWithWord(lookup.items);

    const own = this.getOwnItems(session, className);
    const ownLabels = new Set(own.map((i) => i.label as string));
    return startingWithWord([
      ...own.map((i) => withSortText(i, '0')),
      ...lookup.items.filter((i) => !ownLabels.has(i.label as string)),
    ]);
  }

  private getOwnItems(session: ActiveSession, className: string): vscode.CompletionItem[] {
    return [
      ...this.getInstVarItems(session, className),
      ...this.getSelectorItems(session, className),
    ];
  }

  private extractClassName(uri: vscode.Uri): string | null {
    if (uri.scheme !== 'gemstone') return null;
    const parts = uri.path.split('/').filter((s) => s.length > 0);
    // path: /{dictName}/{className}/{side}/{category}/{selector}
    if (parts.length < 2) return null;
    return parts[1];
  }

  /** Every class in the session, once for each dictionary that holds it: the list the
   *  hover and Go to Definition read, so they don't read every class name in the image on
   *  each hover. Empty, and not kept, when the names can't be read; nothing is logged, as no
   *  one was completing. */
  classNameEntries(session: ActiveSession): queries.ClassNameEntry[] {
    try {
      return queries.quietly(() => this.loadClassEntries(session));
    } catch {
      return [];
    }
  }

  /** Throws when the names can't be read, keeping nothing. */
  private loadClassEntries(session: ActiveSession): queries.ClassNameEntry[] {
    let classes = this.classCache.get(session.id);
    if (!classes) {
      classes = queries.getAllClassNames(session);
      this.classCache.set(session.id, classes);
    }
    return classes;
  }

  private isClassName(session: ActiveSession, name: string): boolean {
    this.getNameItems(session);
    return this.nameCache.get(session.id)?.classes.has(name) ?? false;
  }

  /** Classes, the symbol-list dictionaries, and every other global, once each: a name in
   *  several dictionaries shows the first, and a dictionary that holds itself is listed
   *  as a dictionary. A refused or failed read is not cached. */
  private getNameItems(session: ActiveSession): vscode.CompletionItem[] {
    const cached = this.nameCache.get(session.id);
    if (cached) return cached.items;

    try {
      const { classes, dictionaries, globals } = queries.quietly(() => ({
        classes: this.loadClassEntries(session),
        dictionaries: queries.getDictionaryNames(session),
        globals: queries.getAllGlobalNames(session),
      }));
      const seen = new Set<string>();
      const items: vscode.CompletionItem[] = [];
      const add = (label: string, kind: vscode.CompletionItemKind, detail: string) => {
        if (seen.has(label)) return;
        seen.add(label);
        const item = new vscode.CompletionItem(label, kind);
        item.detail = detail;
        items.push(item);
      };
      for (const e of classes) add(e.className, vscode.CompletionItemKind.Class, e.dictName);
      for (const d of dictionaries) add(d, vscode.CompletionItemKind.Module, 'Symbol dictionary');
      for (const g of globals) add(g.name, vscode.CompletionItemKind.Variable, g.dictName);
      this.nameCache.set(session.id, {
        items,
        classes: new Set(classes.map((e) => e.className)),
      });
      return items;
    } catch (e) {
      logLookupFailed(session, 'class, dictionary or global names', e);
      return [];
    }
  }

  /**
   * Method names starting with `prefix`. A complete answer for a shorter prefix already
   * holds every answer for this one, so it is filtered here instead of asking the stone.
   */
  private getPrefixItems(session: ActiveSession, prefix: string): PrefixLookup {
    for (let n = prefix.length; n > 0; n--) {
      const hit = this.prefixCache.get(`${session.id}:${prefix.slice(0, n)}`);
      if (!hit) continue;
      if (n === prefix.length) return hit;
      if (hit.complete) {
        return {
          items: hit.items.filter((i) => (i.label as string).startsWith(prefix)),
          complete: true,
        };
      }
    }

    try {
      const { selectors, total } = queries.quietly(() =>
        queries.getSelectorsStartingWith(session, prefix, SELECTOR_PREFIX_LIMIT),
      );
      const lookup = {
        items: selectors.map((sel) =>
          withSortText(new vscode.CompletionItem(sel, vscode.CompletionItemKind.Method), '1'),
        ),
        complete: total <= selectors.length,
      };
      if (this.prefixCache.size >= MAX_PREFIX_ENTRIES) this.prefixCache.clear();
      this.prefixCache.set(`${session.id}:${prefix}`, lookup);
      return lookup;
    } catch (e) {
      logLookupFailed(session, `method names starting with "${prefix}"`, e);
      return { items: [], complete: false };
    }
  }

  private getInstVarItems(session: ActiveSession, className: string): vscode.CompletionItem[] {
    const key = `${session.id}:${className}`;
    const cached = this.instVarCache.get(key);
    if (cached) return cached;

    try {
      const names = queries.quietly(() => queries.getInstVarNames(session, className));
      const items = names.map((name) => {
        const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Field);
        item.detail = `${className} inst var`;
        return item;
      });
      this.instVarCache.set(key, items);
      return items;
    } catch (e) {
      logLookupFailed(session, `instance variables of ${className}`, e);
      return [];
    }
  }

  private getSelectorItems(session: ActiveSession, className: string): vscode.CompletionItem[] {
    const key = `${session.id}:${className}`;
    const cached = this.selectorCache.get(key);
    if (cached) return cached;

    try {
      const selectors = queries.quietly(() => queries.getAllSelectors(session, className));
      const items = selectors.map(
        (sel) => new vscode.CompletionItem(sel, vscode.CompletionItemKind.Method),
      );
      this.selectorCache.set(key, items);
      return items;
    } catch (e) {
      logLookupFailed(session, `methods of ${className}`, e);
      return [];
    }
  }
}

/** Autocomplete asks quietly, so a failed lookup shows nothing on screen. This line in the
 *  GemStone GCI output, beside the query's own error, says what the empty list was for. */
function logLookupFailed(session: ActiveSession, what: string, e: unknown): void {
  const why = e instanceof Error ? e.message : String(e);
  logInfo(`[Session ${session.id}] Autocomplete could not read the ${what}: ${why}`);
}

/** A copy of `item` grouped ahead of, or behind, items with a later or earlier `group`,
 *  keeping alphabetical order within it. A copy, so a cached item keeps no group. */
function withSortText(item: vscode.CompletionItem, group: string): vscode.CompletionItem {
  return Object.assign(new vscode.CompletionItem(item.label, item.kind), item, {
    sortText: `${group}${item.label as string}`,
  });
}
