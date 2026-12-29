/**
 * Go Back / Go Forward over Jasper's OWN navigation landings.
 *
 * A landing is a *coordinate* — session + dictionary + class category + class +
 * side + selector — not a handle on an object. Back recomputes the coordinate
 * against the live stone, so a method that has since been recompiled (or a class
 * that has been reshaped) still resolves. One that has genuinely gone never errors:
 * a method whose class is still there leaves the panes on that class and has its
 * entry rewritten to it, while a landing with nothing left to reach — dead session,
 * dropped dictionary, dropped class — leaves the chain so a second press moves on.
 * A jump that couldn't be tried (a busy session, the user moved on while it waited, a failed
 * read of the dictionary list) keeps its entry.
 *
 * Semantics are the browser's, which is also VS Code's: a linear chain with a
 * cursor, Forward re-walks what Back undid, and a new landing after going Back
 * discards the forward tail. No branching.
 *
 * Two things shape the chain beyond that:
 *
 * - **Back and Forward step method to method.** Browsing is mostly reading
 *   methods, and a dictionary or class you passed through on the way is not a
 *   place you want a press of Back to stop at. Coarser landings are still
 *   recorded — Recent Locations lists the whole chain — they are just stepped
 *   over. Consecutive coarse landings collapse into one, so flipping between two
 *   dictionaries leaves one entry, not two.
 *
 * - **One chain per session.** A landing only means anything against the stone it
 *   was read from, so each session gets its own chain and the pane shows the
 *   selected session's. A session logging out takes its chain with it.
 */
export interface ExplorerLanding {
  sessionId: number;
  /** The dictionary by NAME. */
  dictName: string;
  /**
   * The dictionary's 1-based symbolList index when the landing was recorded. Two
   * dictionaries can share a name, so the name alone cannot say which was meant — but
   * a commit elsewhere can shift every index, so on the way back the index is kept only
   * while the dictionary there still has `dictName`, and is otherwise re-resolved from
   * the name (see `goToLanding`). Optional: a landing built without one resolves by name.
   */
  dictIndex?: number;
  /** Selected class category, or undefined for "all classes in the dictionary". */
  classCategory?: string;
  className?: string;
  /** Selected method, when the landing reached one. */
  selector?: string;
  /** Which side the selector lives on; only meaningful with `selector`. */
  isMeta?: boolean;
}

/** Bounded ring: oldest landings fall off the back once the chain is this long. */
export const MAX_LANDINGS = 50;

/**
 * Identity of a landing, for the duplicate check and for the cursor-follow that
 * keeps VS Code's own Back in step with ours.
 *
 * The class category counts only for a landing that names no class. Once a class
 * is named the category is *derived* from it — a class has exactly one, and
 * `revealClass` pins the pane to it on the way back — so including it would give
 * one method two identities: none when you clicked it under "all classes", and
 * the class's category when you walked back to it. Two identities for one method
 * means Back never recognises where it already is.
 */
export function landingKey(l: ExplorerLanding): string {
  return [
    l.sessionId,
    l.dictName,
    // Two same-named dictionaries are two places.
    l.dictIndex ?? '',
    l.className === undefined ? (l.classCategory ?? '') : '',
    l.className ?? '',
    l.selector === undefined ? '' : `${l.isMeta ? 'class' : 'instance'}:${l.selector}`,
  ].join('|');
}

/** A landing that reached a method — the only kind Back and Forward stop at. */
export function isMethodLanding(l: ExplorerLanding): boolean {
  return l.className !== undefined && l.selector !== undefined;
}

/**
 * How the trail names a landing.
 *
 * `full` spells the whole coordinate out — `Array class>>new`, `Array`,
 * `Globals · Collections`, `Globals`.
 *
 * `selectors` drops the class from a method landing, leaving just `new`. Walking
 * around inside one class produces a run of landings whose labels are identical
 * but for the selector, and in a sidebar-width pane the repeated class name
 * squeezes out the only part that differs. The class isn't lost — it moves to the
 * dimmed context column (see `landingContext`). Landings that name no method are
 * unaffected: there is nothing to shorten.
 */
export type TrailLabelMode = 'full' | 'selectors';

export function landingLabel(l: ExplorerLanding, mode: TrailLabelMode = 'full'): string {
  if (l.className === undefined) {
    return l.classCategory ? `${l.dictName} · ${l.classCategory}` : l.dictName;
  }
  const target = l.isMeta ? `${l.className} class` : l.className;
  if (l.selector === undefined) return target;
  return mode === 'selectors' ? l.selector : `${target}>>${l.selector}`;
}

/**
 * The dimmed half of a trail row: the context the label leaves out. In `full` that
 * is the dictionary; in `selectors` it is the class the shortened label dropped,
 * for a method landing, and the dictionary for anything else.
 */
export function landingContext(l: ExplorerLanding, mode: TrailLabelMode = 'full'): string {
  if (mode === 'selectors' && l.className !== undefined && l.selector !== undefined) {
    return l.isMeta ? `${l.className} class` : l.className;
  }
  return l.dictName;
}

/**
 * The whole coordinate spelled out as a breadcrumb — `Globals · Collections ·
 * Array class>>new`. Used where a row has the width for it and no column beside
 * it to carry the context: the pinned current-location line, and Recent
 * Locations, which is the one place the coarse landings Back steps over are on
 * show and so has to say which dictionary and category each one is.
 */
export function landingPath(l: ExplorerLanding): string {
  const parts = [l.dictName];
  if (l.classCategory !== undefined) parts.push(l.classCategory);
  if (l.className !== undefined) parts.push(landingLabel(l));
  return parts.join(' · ');
}

/**
 * True when `next` lands on the same place as `top`, only more precisely —
 * a dictionary or category refined to a class in it, or a class refined to one
 * of its methods. Such a pair is ONE navigation seen mid-cascade (clicking a
 * class then a method in it, or the two records a single `revealClass` makes),
 * so the refinement replaces its parent rather than pushing a second entry.
 * Without this, Back would need two presses to leave a method.
 */
function refines(top: ExplorerLanding, next: ExplorerLanding): boolean {
  if (
    top.sessionId !== next.sessionId ||
    top.dictName !== next.dictName ||
    top.dictIndex !== next.dictIndex
  )
    return false;
  if (top.className === undefined) {
    // Dictionary/category → a class under it (a category-less top matches any class).
    return (
      next.className !== undefined &&
      (top.classCategory === undefined || top.classCategory === next.classCategory)
    );
  }
  // Class → one of its own methods.
  return (
    top.className === next.className && top.selector === undefined && next.selector !== undefined
  );
}

/** One session's chain and where in it we are. */
interface SessionChain {
  landings: ExplorerLanding[];
  cursor: number;
}

/** Extra facts about a landing that change how it joins the chain. */
export interface RecordOptions {
  /**
   * The landing came from an editor gaining focus rather than a click in the
   * Explorer — VS Code's own Back/Forward, a click on a tab, Ctrl+Tab. Such a
   * landing on the entry either side of the cursor is the native history walking
   * the same chain we are, so it MOVES the cursor instead of pushing a duplicate.
   * A tree click on the same method is a fresh navigation and still pushes.
   */
  fromEditor?: boolean;
}

export interface ExplorerNavigationHistoryOptions {
  /**
   * Navigate the Explorer to a landing. Resolves true when it landed, false when
   * the coordinate no longer resolves (dead session, dropped class, removed
   * method) so its entry can be pruned.
   *
   * A landing it could only partly reach — the class is still there but the method
   * has gone — resolves the coordinate it DID reach, so the chain can record where
   * the panes actually are instead of a method that is no longer implemented.
   *
   * 'refused' when it couldn't get there for a reason that says nothing about whether the
   * landing is still there (a busy session, the user moved on while it waited, a failed read
   * of the dictionary list), so its entry stays.
   * A rejection is taken the same way.
   */
  go(landing: ExplorerLanding): Promise<boolean | ExplorerLanding | 'refused'>;
  /** Fired whenever the chain or the cursor moved, so the pane and the button
   *  enablement can be repainted. */
  onChange?(): void;
  /** Run when Back or Forward is pressed with nowhere left to go in this chain,
   *  so the press can fall through to VS Code's own history instead of dead-ending. */
  passThrough?(direction: 'back' | 'forward'): void;
  /** Stop the {@link go} of a jump taken back while it waits, so it never lands. */
  takeBack?(): void;
}

export class ExplorerNavigationHistory {
  // One chain per session id. A session that logs out has its chain deleted, so
  // this never accumulates chains for stones that are gone.
  private readonly chains = new Map<number, SessionChain>();
  private activeSessionId: number | undefined;
  private readonly go: ExplorerNavigationHistoryOptions['go'];
  private readonly onChange: () => void;
  private readonly passThrough: (direction: 'back' | 'forward') => void;
  private readonly takeBack: () => void;
  // Whether a jump is driving the Explorer. The reveals it runs record landings of their
  // own — including intermediate, coarser ones as the panes cascade — and replaying those
  // back into the chain would corrupt it.
  private underway = false;
  // Counts jumps. Only the newest counts: one started while another waits for a run takes
  // over, and the older one's ending, whenever it comes, changes nothing.
  private jumps = 0;
  // Where the panes really are while a jump is under way: the cursor moves to its target
  // before it lands, and a refused or abandoned jump goes back here. Held as the landing,
  // not its position, since forgetClass can remove entries while the jump waits.
  private landedOn: ExplorerLanding | undefined;

  constructor(options: ExplorerNavigationHistoryOptions) {
    this.go = options.go;
    this.onChange = options.onChange ?? ((): void => {});
    this.passThrough = options.passThrough ?? ((): void => {});
    this.takeBack = options.takeBack ?? ((): void => {});
  }

  /** Which session's chain the pane and the buttons are showing. */
  currentSessionId(): number | undefined {
    return this.activeSessionId;
  }

  /**
   * Show a different session's chain — wired to the session picker, so switching
   * sessions switches the trail with it rather than showing another stone's
   * methods. A session with nothing recorded yet simply shows an empty chain.
   */
  setActiveSession(sessionId: number | undefined): void {
    if (this.activeSessionId === sessionId) return;
    this.abandonWaitingJump();
    this.activeSessionId = sessionId;
    this.onChange();
  }

  /**
   * A session has gone: throw its chain away. If it was the one on show, fall back
   * to whichever remaining session was recorded into most recently, so logging out
   * of one of two sessions leaves the other's trail up rather than a blank pane.
   */
  dropSession(sessionId: number): void {
    if (sessionId === this.activeSessionId) this.abandonWaitingJump();
    const had = this.chains.delete(sessionId);
    if (this.activeSessionId !== sessionId) {
      if (had) this.onChange();
      return;
    }
    // Map iteration is insertion-ordered and `record` re-inserts on every landing,
    // so the last key is the most recently used session.
    let mostRecent: number | undefined;
    for (const id of this.chains.keys()) mostRecent = id;
    this.activeSessionId = mostRecent;
    this.onChange();
  }

  /**
   * Forget every landing on a class that has gone from the stone.
   *
   * `goToLanding` already drops a landing that no longer resolves, but only once someone
   * presses Back onto it. That is too late for the pinned "In …" line, which is drawn from the
   * CURRENT landing: an undo that removed the class the panes were on left that line naming it,
   * so the Explorer went on saying "In UserGlobals · NewCat · Foo" over panes that had correctly
   * let Foo go. When we already know the class is gone, drop it eagerly — including the coarser
   * landings on its methods, which are gone with it.
   *
   * The cursor follows the removals so it still points at the landing it was on; with the
   * current one itself removed it falls back to the nearest earlier landing, which is where
   * Back would have taken the user anyway.
   */
  forgetClass(sessionId: number, className: string): void {
    const chain = this.chains.get(sessionId);
    if (!chain) return;
    let removed = 0;
    for (let i = chain.landings.length - 1; i >= 0; i--) {
      if (chain.landings[i].className !== className) continue;
      chain.landings.splice(i, 1);
      if (i <= chain.cursor) chain.cursor -= 1;
      removed += 1;
    }
    if (removed === 0) return;
    if (chain.cursor < 0 && chain.landings.length > 0) chain.cursor = 0;
    if (chain.landings.length === 0) chain.cursor = -1;
    this.onChange();
  }

  /** Forget the shown session's chain, leaving other sessions' chains alone. */
  clear(): void {
    if (this.activeSessionId === undefined) return;
    this.abandonWaitingJump();
    this.chains.delete(this.activeSessionId);
    this.onChange();
  }

  private chain(): SessionChain | undefined {
    return this.activeSessionId === undefined ? undefined : this.chains.get(this.activeSessionId);
  }

  /** The shown session's chain, oldest first. Includes the coarse landings that
   *  Back and Forward step over; Recent Locations lists all of them. */
  entries(): readonly ExplorerLanding[] {
    return this.chain()?.landings ?? [];
  }

  /** Index of the landing currently being shown, or -1 when the chain is empty. */
  currentIndex(): number {
    return this.chain()?.cursor ?? -1;
  }

  current(): ExplorerLanding | undefined {
    const chain = this.chain();
    return chain && chain.cursor >= 0 ? chain.landings[chain.cursor] : undefined;
  }

  /** Where the panes are: {@link current} moves to a jump's target before it lands, this once it has. */
  shown(): ExplorerLanding | undefined {
    if (!this.underway) return this.current();
    return this.landedOn;
  }

  /**
   * The user went somewhere else while a jump waits for a run: put the cursor back where the
   * panes are, at once, so that place is recorded, and stop the jump (see `takeBack`).
   */
  abandonWaitingJump(): void {
    if (!this.underway) return;
    this.jumps++;
    this.underway = false;
    const chain = this.chain();
    if (chain) this.putCursorBack(chain);
    this.takeBack();
    this.onChange();
  }

  /** True when the shown session has recorded anything at all. */
  isEmpty(): boolean {
    return this.entries().length === 0;
  }

  /**
   * Record that the Explorer landed somewhere.
   *
   * Ignores anything recorded while back/forward is itself navigating, a repeat
   * of where we already are, and a *coarsening* of it — what a category click
   * that keeps the current class selected records.
   */
  record(landing: ExplorerLanding, options: RecordOptions = {}): void {
    if (this.underway) return;
    // A landing is always recorded against its own session's chain, and showing it
    // is what makes that session's trail the one on screen.
    const switched = this.activeSessionId !== landing.sessionId;
    this.activeSessionId = landing.sessionId;
    let chain = this.chains.get(landing.sessionId);
    if (chain) {
      // Re-insert so the most recently used session is last, which is what
      // dropSession falls back to.
      this.chains.delete(landing.sessionId);
    } else {
      chain = { landings: [], cursor: -1 };
    }
    this.chains.set(landing.sessionId, chain);

    const top = chain.cursor >= 0 ? chain.landings[chain.cursor] : undefined;
    if (top) {
      // Neither of these is a move, so the chain is left alone — but a repaint is
      // still owed when the landing arrived from a session we were not showing.
      if (landingKey(top) === landingKey(landing)) {
        if (switched) this.onChange();
        return;
      }
      if (refines(landing, top)) {
        if (switched) this.onChange();
        return; // coarser than where we are: not a move
      }
      if (options.fromEditor && this.followNative(chain, landing)) return;
      // A refinement of where we are, or one coarse landing after another (flipping
      // between dictionaries), replaces the entry rather than adding one — and
      // still ends the forward tail, being a fresh navigation.
      if (refines(top, landing) || (!isMethodLanding(top) && !isMethodLanding(landing))) {
        chain.landings[chain.cursor] = landing;
        this.settle(chain, chain.cursor);
        this.onChange();
        return;
      }
    }
    chain.landings[chain.cursor + 1] = landing;
    this.settle(chain, chain.cursor + 1);
    this.onChange();
  }

  /**
   * Finish a landing that has just been written at `at`: end the forward tail,
   * drop any earlier visit to the same place, and leave the cursor on it.
   *
   * One row per place, at its most recent visit — going back to a method you read
   * earlier moves its row rather than listing it twice, which in a chain this long
   * is the difference between a trail you can read and one full of repeats.
   */
  private settle(chain: SessionChain, at: number): void {
    chain.landings.length = at + 1; // drop any forward history
    const key = landingKey(chain.landings[at]);
    for (let i = at - 1; i >= 0; i--) {
      if (landingKey(chain.landings[i]) === key) chain.landings.splice(i, 1);
    }
    if (chain.landings.length > MAX_LANDINGS) chain.landings.shift();
    chain.cursor = chain.landings.length - 1;
  }

  /**
   * VS Code's Back or Forward just walked onto the entry beside ours: move the
   * cursor with it instead of pushing a duplicate, so the two histories stay on
   * the same step. Answers whether it matched.
   */
  private followNative(chain: SessionChain, landing: ExplorerLanding): boolean {
    const key = landingKey(landing);
    for (const neighbour of [chain.cursor - 1, chain.cursor + 1]) {
      if (neighbour < 0 || neighbour >= chain.landings.length) continue;
      if (landingKey(chain.landings[neighbour]) !== key) continue;
      chain.cursor = neighbour;
      this.onChange();
      return true;
    }
    return false;
  }

  /**
   * The chain positions Back and Forward stop at: the method landings, plus the
   * newest entry whatever it is. That last part matters when the newest entry is
   * a dictionary or a class — going Back from it to the method before it has to
   * leave a Forward that returns to it, or the place you were standing when you
   * pressed Back becomes unreachable.
   */
  private stops(chain: SessionChain): number[] {
    const newest = chain.landings.length - 1;
    return chain.landings
      .map((landing, index) => (isMethodLanding(landing) || index === newest ? index : -1))
      .filter((index) => index >= 0);
  }

  private nextStop(direction: 'back' | 'forward'): number | undefined {
    const chain = this.chain();
    if (!chain) return undefined;
    const stops = this.stops(chain);
    return direction === 'back'
      ? stops.filter((i) => i < chain.cursor).pop()
      : stops.find((i) => i > chain.cursor);
  }

  canGoBack(): boolean {
    return this.nextStop('back') !== undefined;
  }

  canGoForward(): boolean {
    return this.nextStop('forward') !== undefined;
  }

  async back(): Promise<void> {
    await this.walk('back');
  }

  async forward(): Promise<void> {
    await this.walk('forward');
  }

  private async walk(direction: 'back' | 'forward'): Promise<void> {
    const target = this.nextStop(direction);
    // Nothing of ours left that way: hand the press to VS Code's own history
    // rather than swallowing it, since our commands take over its keybindings
    // wherever the Explorer or a gemstone:// editor has focus.
    if (target === undefined) {
      this.passThrough(direction);
      return;
    }
    await this.step(target);
  }

  /** Jump straight to an entry the user clicked in the Actions & Navigation pane
   *  or picked from Recent Locations. */
  async goToIndex(index: number): Promise<void> {
    const chain = this.chain();
    if (!chain) return;
    // Picking where the panes are, while a jump waits, means staying.
    if (this.underway && chain.landings[index] === this.landedOn) {
      this.abandonWaitingJump();
      return;
    }
    if (index < 0 || index >= chain.landings.length || index === chain.cursor) return;
    await this.step(index);
  }

  private async step(target: number): Promise<void> {
    const chain = this.chain();
    if (!chain) return;
    const landing = chain.landings[target];
    if (!this.underway) this.landedOn = chain.landings[chain.cursor];
    this.underway = true;
    const jump = ++this.jumps;
    // Move the cursor first, so Back and Forward step on from the jump's target while it
    // waits; the pane keeps marking where the panes are (shown) until it lands.
    chain.cursor = target;
    this.onChange();
    let ok: boolean | ExplorerLanding | 'refused';
    try {
      ok = await this.go(landing);
    } catch {
      ok = 'refused';
    }
    if (jump !== this.jumps) return;
    this.underway = false;
    // Entries can have gone while it waited: find the jump's target again, by the landing.
    const at = chain.landings.indexOf(landing);
    if (at < 0 || ok === 'refused') {
      this.putCursorBack(chain);
      // Its entry went while it waited, yet it got there: a new visit.
      if (ok !== 'refused' && ok !== false) this.record(ok === true ? landing : ok);
      this.onChange();
      return;
    }
    if (ok === true) {
      this.onChange();
      return;
    }
    if (ok !== false) {
      // Landed, but somewhere coarser than the entry named — the method has gone
      // and the panes are on its class. The cursor stays here and the entry is
      // rewritten to the place we actually reached, so the pinned line and the
      // trail's marker agree with the panes. Pruning and rewinding instead would
      // leave both naming the landing we came FROM, with Forward pointing at a
      // place we never left.
      chain.landings[at] = ok;
      this.onChange();
      return;
    }
    // Couldn't get there: drop the stale entry and put the cursor back where it
    // was, so a second press tries the next landing along instead of sticking.
    chain.landings.splice(at, 1);
    this.putCursorBack(chain);
    this.onChange();
  }

  // Back onto where the panes are; if that entry has gone too, forgetClass's fallback stands.
  private putCursorBack(chain: SessionChain): void {
    const at = this.landedOn ? chain.landings.indexOf(this.landedOn) : -1;
    chain.cursor = at >= 0 ? at : Math.min(chain.cursor, chain.landings.length - 1);
  }
}
