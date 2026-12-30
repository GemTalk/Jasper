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
  | { command: 'follow'; card: number; selector: string }
  | { command: 'pick'; card: number; selector: string; choice: number }
  | (QuickMessage & { card?: number });

interface OpenCards {
  panel: vscode.WebviewPanel;
  shown: CardsToShow;
  source: string;
  when: string;
  /** Every card the tab has held, the Assistant's first; a card's id is its place here. */
  cards: MethodCard[];
  /** The methods last offered for a selector with several implementors. */
  offered: MethodSearchResult[];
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
      links: shown.links,
    });
  }

  private say(entry: OpenCards, text: string): void {
    void entry.panel.webview.postMessage({ command: 'say', text });
  }

  /** Put a card for `method` beside card `from`, joined to it by a line labelled `selector`:
   *  the card already there for it, if there is one. */
  private async addCard(
    entry: OpenCards,
    from: number,
    selector: string,
    method: MethodSearchResult,
  ): Promise<void> {
    let id = entry.cards.findIndex((c) => sameMethod(c.method, method));
    if (id < 0) {
      const card = await this.deps.readCard(entry.shown.sessionId, method);
      if (!card) return this.say(entry, `${methodName(method)} is no longer there.`);
      id = entry.cards.length;
      entry.cards.push(card);
    }
    void entry.panel.webview.postMessage({
      command: 'addCard',
      from,
      selector,
      card: cardView(entry.cards[id], id),
    });
  }

  /** What Claude is told the tab shows, for a question asked about card `card`. */
  private about(entry: OpenCards, card: number | undefined, selection?: string): string {
    const listed = entry.cards
      .map((c, k) => `${k + 1}. ${methodName(c.method)}${c.note ? `: ${c.note}` : ''}`)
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
      const about = m.command === 'quickStop' ? '' : this.about(entry, m.card, m.selection);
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
          const found = await this.deps.implementors(
            entry.shown.sessionId,
            m.selector,
            card.method,
          );
          if (found.length === 0) {
            return this.say(entry, `No method implements #${m.selector}.`);
          }
          if (found.length === 1) return await this.addCard(entry, m.card, m.selector, found[0]);
          entry.offered = found;
          void entry.panel.webview.postMessage({
            command: 'choices',
            from: m.card,
            selector: m.selector,
            more: found.length >= IMPLEMENTORS_OFFERED,
            methods: found.map((f) => ({ name: methodName(f), dict: f.dictName })),
          });
          return;
        }
        case 'pick': {
          const method = entry.offered[m.choice];
          if (method) await this.addCard(entry, m.card, m.selector, method);
          return;
        }
      }
    } catch (e: unknown) {
      this.say(entry, e instanceof Error ? e.message : String(e));
    }
  }
}
