import * as vscode from 'vscode';
import type { MethodSearchResult } from '../queries/methodSearch';
import { cardsHtml } from './cardsPage';
import type { MethodCard, MethodCards } from './queries/methodCards';
import { IMPLEMENTORS_OFFERED } from './queries/methodCards';
import {
  type QuickAsk,
  type QuickMessage,
  isQuickMessage,
  onQuickMessage,
  selectedLine,
} from './quickAsk';

export interface CardPanelDeps {
  /** Open `method`, read from session `sessionId`, in an editor. */
  openMethod(sessionId: number, method: MethodSearchResult): Promise<void>;
  /** The methods that implement `selector` in session `sessionId`, those `near` would run
   *  first. */
  implementors(
    sessionId: number,
    selector: string,
    near: MethodSearchResult,
  ): Promise<MethodSearchResult[]>;
  /** A card for `method`, read from session `sessionId`; undefined when it is gone. */
  readCard(sessionId: number, method: MethodSearchResult): Promise<MethodCard | undefined>;
  /** What answers a question asked in the tab's Ask pop-up; undefined while the Jasper
   *  Assistant is off. */
  quickAsk?(): QuickAsk | undefined;
}

/** Method cards as the Assistant laid them out, with the session they were read from. */
export interface CardsToShow extends MethodCards {
  title: string;
  subtitle?: string;
  sessionId: number;
}

type Inbound =
  | { command: 'ready' }
  | { command: 'open'; card: number }
  | { command: 'follow'; card: number; selector: string; click?: number }
  | { command: 'pick'; card: number; selector: string; choice: number; click?: number }
  | (QuickMessage & { card?: number; shown?: unknown });

interface OpenCards {
  panel: vscode.WebviewPanel;
  shown: CardsToShow;
  source: string;
  when: string;
  /** Every card the tab has held, the Assistant's first; a card's id is its place here. */
  cards: MethodCard[];
  /** The methods last offered for a selector with several implementors, and the click they
   *  answer: a pick from an older list opens nothing. */
  offered: MethodSearchResult[];
  offeredFor?: number;
}

function sameMethod(a: MethodSearchResult, b: MethodSearchResult): boolean {
  return (
    a.dictName === b.dictName &&
    a.className === b.className &&
    a.isMeta === b.isMeta &&
    a.selector === b.selector &&
    a.environmentId === b.environmentId
  );
}

function methodName(m: MethodSearchResult): string {
  return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
}

/** What the page draws for card `id`. */
/** The cards a page says it shows, with the number each shows (none on a card shown alone). */
function shownCards(shown: unknown): { id: number; order?: number }[] | undefined {
  if (!Array.isArray(shown)) return undefined;
  return shown.flatMap((s: { id?: unknown; order?: unknown }) =>
    typeof s?.id === 'number'
      ? [{ id: s.id, order: typeof s.order === 'number' ? s.order : undefined }]
      : [],
  );
}

function cardView(card: MethodCard, id: number) {
  return {
    id,
    name: methodName(card.method),
    dict: card.method.dictName,
    note: card.note,
    source: card.source,
    sends: card.sends,
    focus: card.focus,
  };
}

/**
 * The Jasper Assistant's method cards, each set in an editor tab of its own, titled by it: the
 * methods as cards on a canvas, and the user's clicks on the messages in them opening more.
 * Showing cards of a title already open redraws that tab.
 */
export class CardPanels {
  private readonly open = new Map<string, OpenCards>();

  constructor(private readonly deps: CardPanelDeps) {}

  /** Show `shown`, `source` naming the session it was read from in the toolbar. */
  show(shown: CardsToShow, source: string): void {
    const when = new Date().toLocaleString();
    const found = this.open.get(shown.title);
    if (found) {
      Object.assign(found, { shown, source, when, cards: [...shown.cards], offered: [] });
      found.panel.reveal(undefined, true);
      this.post(found);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'jasperMethodCards',
      shown.title,
      { viewColumn: vscode.ViewColumn.One, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    const entry: OpenCards = { panel, shown, source, when, cards: [...shown.cards], offered: [] };
    this.open.set(shown.title, entry);
    panel.webview.html = cardsHtml();
    panel.webview.onDidReceiveMessage((m: Inbound) => void this.onMessage(entry, m));
    panel.onDidDispose(() => {
      this.deps.quickAsk?.()?.stop(entry);
      if (this.open.get(shown.title) === entry) this.open.delete(shown.title);
    });
  }

  /** Bring the cards titled `title` to the front; false when none are open. */
  reveal(title: string): boolean {
    const found = this.open.get(title);
    found?.panel.reveal(undefined, true);
    return !!found;
  }

  private post(entry: OpenCards): void {
    const { shown } = entry;
    void entry.panel.webview.postMessage({
      command: 'cards',
      title: shown.title,
      subtitle: shown.subtitle,
      source: entry.source,
      when: entry.when,
      cards: shown.cards.map(cardView),
      canAsk: this.deps.quickAsk?.() !== undefined,
      links: shown.links,
    });
  }

  private say(entry: OpenCards, text: string): void {
    void entry.panel.webview.postMessage({ command: 'say', text });
  }

  /** Put a card for `method` beside card `from`, joined to it by a line labelled `selector`:
   *  the card already there for it, if there is one. Looked for again after the read, which a
   *  second click on the same message, or the cards laid out anew, can overtake. */
  private async addCard(
    entry: OpenCards,
    from: number,
    selector: string,
    method: MethodSearchResult,
    click: number | undefined,
  ): Promise<void> {
    const shown = entry.shown;
    const existing = () => entry.cards.findIndex((c) => sameMethod(c.method, method));
    let id = existing();
    if (id < 0) {
      const card = await this.deps.readCard(shown.sessionId, method);
      if (entry.shown !== shown) return;
      if (!card) return this.say(entry, `${methodName(method)} is no longer there.`);
      id = existing();
      if (id < 0) id = entry.cards.push(card) - 1;
    }
    void entry.panel.webview.postMessage({
      command: 'addCard',
      from,
      selector,
      click,
      card: cardView(entry.cards[id], id),
    });
  }

  /** What Claude is told the tab shows, for a question asked about card `card`: the cards the page
   *  says it still shows (`shown`), under its numbers; every card if it doesn't say. */
  private about(
    entry: OpenCards,
    card: number | undefined,
    selection: string | undefined,
    shown: unknown,
  ): string {
    const onPage = shownCards(shown) ?? entry.cards.map((_, id) => ({ id, order: id + 1 }));
    const listed = onPage
      .flatMap(({ id, order }) => {
        const c = entry.cards[id];
        if (!c) return [];
        return `${order ? `${order}.` : '-'} ${methodName(c.method)}${c.note ? `: ${c.note}` : ''}`;
      })
      .join('\n');
    const subtitle = entry.shown.subtitle ? ` (${entry.shown.subtitle})` : '';
    let about = `The user is looking at method cards titled "${entry.shown.title}"${subtitle}, read from ${entry.source}. The cards:\n${listed}`;
    const c = card === undefined ? undefined : entry.cards[card];
    if (c) {
      about += `\nThey are asking about the card for ${methodName(c.method)} (in ${c.method.dictName}), whose code is:\n${c.source}`;
    }
    return about + selectedLine(selection);
  }

  private async onMessage(entry: OpenCards, m: Inbound): Promise<void> {
    if (isQuickMessage(m)) {
      const about =
        m.command === 'quickStop' ? '' : this.about(entry, m.card, m.selection, m.shown);
      return onQuickMessage(
        this.deps.quickAsk?.(),
        entry,
        m,
        about,
        entry.shown.title,
        (r) => void entry.panel.webview.postMessage(r),
      );
    }
    try {
      switch (m.command) {
        case 'ready':
          return this.post(entry);
        case 'open': {
          const card = entry.cards[m.card];
          if (card) await this.deps.openMethod(entry.shown.sessionId, card.method);
          return;
        }
        case 'follow': {
          const card = entry.cards[m.card];
          if (!card) return;
          const shown = entry.shown;
          const found = await this.deps.implementors(shown.sessionId, m.selector, card.method);
          if (entry.shown !== shown) return;
          if (found.length === 0) {
            return this.say(entry, `No method implements #${m.selector}.`);
          }
          if (found.length === 1) {
            return await this.addCard(entry, m.card, m.selector, found[0], m.click);
          }
          entry.offered = found;
          entry.offeredFor = m.click;
          void entry.panel.webview.postMessage({
            command: 'choices',
            from: m.card,
            selector: m.selector,
            click: m.click,
            more: found.length >= IMPLEMENTORS_OFFERED,
            methods: found.map((f) => ({ name: methodName(f), dict: f.dictName })),
          });
          return;
        }
        case 'pick': {
          if (m.click !== entry.offeredFor) return;
          const method = entry.offered[m.choice];
          if (method) await this.addCard(entry, m.card, m.selector, method, m.click);
          return;
        }
      }
    } catch (e: unknown) {
      this.say(entry, e instanceof Error ? e.message : String(e));
    }
  }
}
