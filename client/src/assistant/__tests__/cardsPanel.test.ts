import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { CardPanels, type CardPanelDeps, type CardsToShow } from '../cardsPanel';
import type { MethodSearchResult } from '../../queries/methodSearch';
import type { MethodCard } from '../queries/methodCards';
import type { QuickAsk } from '../quickAsk';

const method = (className: string, selector: string): MethodSearchResult => ({
  dictName: 'UserGlobals',
  className,
  isMeta: false,
  selector,
  category: 'accessing',
  environmentId: 0,
});
const card = (m: MethodSearchResult, sends: string[] = []): MethodCard => ({
  method: m,
  source: `${m.selector}\n\t^1`,
  sends,
});

const receive = method('Order', 'receive');
const price = method('OrderLine', 'price');
const fee = method('Fee', 'price');

const shown: CardsToShow = {
  title: 'Receiving an order',
  sessionId: 7,
  cards: [card(receive, ['price'])],
  links: [],
};

function lastPanel() {
  const panel = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value;
  const handler = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
    m: Record<string, unknown>,
  ) => Promise<void>;
  const posted = (): Record<string, unknown>[] =>
    vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map((c: unknown[]) => c[0] as Record<string, unknown>);
  return { panel, send: handler, posted };
}

describe('the method cards tab', () => {
  let deps: {
    [K in keyof Required<CardPanelDeps>]: ReturnType<typeof vi.fn<NonNullable<CardPanelDeps[K]>>>;
  };
  let quick: { ask: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
  let panels: CardPanels;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = {
      openMethod: vi.fn(async () => {}),
      implementors: vi.fn(async () => [price]),
      readCard: vi.fn(async (_s: number, m: MethodSearchResult) => card(m)),
      quickAsk: vi.fn(() => quick as unknown as QuickAsk),
    };
    quick = { ask: vi.fn(), stop: vi.fn() };
    panels = new CardPanels(deps);
  });

  it('opens the cards in an editor tab named by their title, and sends them once the page is ready', async () => {
    panels.show(shown, 'DataCurator on gs64stone');
    const { send, posted } = lastPanel();

    await send({ command: 'ready' });

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      'jasperMethodCards',
      'Receiving an order',
      expect.anything(),
      expect.anything(),
    );
    await vi.waitFor(() =>
      expect(posted()).toContainEqual(
        expect.objectContaining({
          command: 'cards',
          source: 'DataCurator on gs64stone',
          cards: [expect.objectContaining({ id: 0, name: 'Order>>receive', sends: ['price'] })],
        }),
      ),
    );
  });

  it("opens a card's method in an editor, from the session the cards came from", async () => {
    panels.show(shown, '');
    const { send } = lastPanel();

    await send({ command: 'open', card: 0 });

    expect(deps.openMethod).toHaveBeenCalledWith(7, receive);
  });

  it('opens the one method a followed message runs as a new card, read from that session', async () => {
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'price' });

    expect(deps.implementors).toHaveBeenCalledWith(7, 'price', receive);
    expect(deps.readCard).toHaveBeenCalledWith(7, price);
    await vi.waitFor(() =>
      expect(posted()).toContainEqual(
        expect.objectContaining({
          command: 'addCard',
          from: 0,
          selector: 'price',
          card: expect.objectContaining({ id: 1, name: 'OrderLine>>price' }),
        }),
      ),
    );
  });

  it('points at the card already open for a method rather than reading it again', async () => {
    deps.implementors.mockResolvedValue([receive]);
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'receive' });

    await vi.waitFor(() =>
      expect(posted()).toContainEqual(
        expect.objectContaining({ command: 'addCard', card: expect.objectContaining({ id: 0 }) }),
      ),
    );
    expect(deps.readCard).not.toHaveBeenCalled();
  });

  it('adds one card for a method, however fast its message is clicked twice', async () => {
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await Promise.all([
      send({ command: 'follow', card: 0, selector: 'price' }),
      send({ command: 'follow', card: 0, selector: 'price' }),
    ]);

    const added = posted().filter((m) => m.command === 'addCard');
    expect(added.map((m) => (m.card as { id: number }).id)).toEqual([1, 1]);
  });

  it('adds nothing to cards laid out again while a clicked method was being read', async () => {
    let read: (c: ReturnType<typeof card>) => void = () => {};
    deps.readCard.mockReturnValue(new Promise((r) => (read = r)));
    panels.show(shown, '');
    const { send, posted } = lastPanel();
    const clicked = send({ command: 'follow', card: 0, selector: 'price' });
    await vi.waitFor(() => expect(deps.readCard).toHaveBeenCalled());

    panels.show({ ...shown, cards: [card(receive), card(fee)] }, '');
    read(card(price));
    await clicked;

    expect(posted().filter((m) => m.command === 'addCard')).toEqual([]);
  });

  it('offers nothing for cards laid out again while the implementors were being looked up', async () => {
    let answer: (m: MethodSearchResult[]) => void = () => {};
    deps.implementors.mockReturnValue(new Promise((r) => (answer = r)));
    panels.show(shown, '');
    const { send, posted } = lastPanel();
    const clicked = send({ command: 'follow', card: 0, selector: 'price' });
    await vi.waitFor(() => expect(deps.implementors).toHaveBeenCalled());

    panels.show({ ...shown, cards: [card(fee)] }, '');
    answer([price, fee]);
    await clicked;

    expect(posted().filter((m) => m.command === 'choices' || m.command === 'addCard')).toEqual([]);
  });

  it('offers the methods when several implement a message, and opens the one picked', async () => {
    deps.implementors.mockResolvedValue([price, fee]);
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'price' });
    await send({ command: 'pick', card: 0, selector: 'price', choice: 1 });

    await vi.waitFor(() =>
      expect(posted()).toContainEqual(
        expect.objectContaining({
          command: 'choices',
          methods: [
            { name: 'OrderLine>>price', dict: 'UserGlobals' },
            { name: 'Fee>>price', dict: 'UserGlobals' },
          ],
        }),
      ),
    );
    expect(deps.readCard).toHaveBeenCalledWith(7, fee);
  });

  it('answers a click with its own id, so the page knows which click a card or a list is for', async () => {
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'price', click: 5 });

    await vi.waitFor(() =>
      expect(posted()).toContainEqual(expect.objectContaining({ command: 'addCard', click: 5 })),
    );
  });

  it('opens nothing for a pick from a list a later click has replaced', async () => {
    deps.implementors.mockResolvedValueOnce([price, fee]).mockResolvedValueOnce([fee, price]);
    panels.show(shown, '');
    const { send } = lastPanel();
    await send({ command: 'follow', card: 0, selector: 'price', click: 1 });
    await send({ command: 'follow', card: 0, selector: 'price', click: 2 });

    await send({ command: 'pick', card: 0, selector: 'price', choice: 1, click: 1 });

    expect(deps.readCard).not.toHaveBeenCalled();
  });

  it('says so when no method implements a message', async () => {
    deps.implementors.mockResolvedValue([]);
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'price' });

    await vi.waitFor(() =>
      expect(posted()).toContainEqual({ command: 'say', text: 'No method implements #price.' }),
    );
  });

  it('says so when the method went away before its card was read', async () => {
    deps.readCard.mockResolvedValue(undefined);
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'price' });

    await vi.waitFor(() =>
      expect(posted()).toContainEqual({
        command: 'say',
        text: 'OrderLine>>price is no longer there.',
      }),
    );
  });

  it('says what went wrong when the stone cannot be read', async () => {
    deps.implementors.mockRejectedValue(
      new Error('The session these cards came from has logged out.'),
    );
    panels.show(shown, '');
    const { send, posted } = lastPanel();

    await send({ command: 'follow', card: 0, selector: 'price' });

    await vi.waitFor(() =>
      expect(posted()).toContainEqual({
        command: 'say',
        text: 'The session these cards came from has logged out.',
      }),
    );
  });

  it('redraws the open tab for cards of the same title, and brings it to the front', () => {
    panels.show(shown, '');
    const { panel } = lastPanel();

    panels.show({ ...shown, cards: [card(price)] }, '');

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(panel.reveal).toHaveBeenCalled();
    expect(panels.reveal('Receiving an order')).toBe(true);
    expect(panels.reveal('Something else')).toBe(false);
  });

  it('answers a question asked in the tab, telling Claude the cards and the code it was asked about', async () => {
    panels.show(shown, 'DataCurator on gs64stone');
    const { send } = lastPanel();

    await send({
      command: 'quickAsk',
      id: 3,
      question: 'What is price?',
      selection: 'price',
      card: 0,
    });

    const [, id, question, about] = quick.ask.mock.calls[0];
    expect([id, question]).toEqual([3, 'What is price?']);
    expect(about).toContain('method cards titled "Receiving an order"');
    expect(about).toContain('1. Order>>receive');
    expect(about).toContain('the card for Order>>receive');
    expect(about).toContain('receive\n\t^1');
    expect(about).toContain('They selected this text in it: "price"');
  });

  it('tells Claude only the cards still shown, under the numbers the tab shows', async () => {
    panels.show({ ...shown, cards: [card(receive), card(price), card(fee)] }, '');
    const { send } = lastPanel();

    await send({
      command: 'quickAsk',
      id: 1,
      question: 'What does card 3 do?',
      shown: [
        { id: 0, order: 1 },
        { id: 2, order: 3 },
      ],
    });

    const about: string = quick.ask.mock.calls[0][3];
    expect(about).toContain('1. Order>>receive');
    expect(about).toContain('3. Fee>>price');
    expect(about).not.toContain('OrderLine>>price');
  });

  it("stops the tab's question when it is closed", () => {
    panels.show(shown, 'DataCurator on gs64stone');
    const { panel } = lastPanel();
    const dispose = vi.mocked(panel.onDidDispose).mock.calls[0][0] as () => void;

    dispose();

    expect(quick.stop).toHaveBeenCalled();
  });

  it('moves a question and its answer to the chat, with what the cards show', async () => {
    panels.show(shown, 'DataCurator on gs64stone');
    const { send } = lastPanel();

    await send({ command: 'quickToChat', question: 'What is price?', answer: 'A total.', card: 0 });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'jasper.carryQuickAnswer',
      expect.objectContaining({
        label: 'Receiving an order',
        question: 'What is price?',
        answer: 'A total.',
        context: expect.stringContaining('the card for Order>>receive'),
      }),
    );
  });

  it('tells the page whether it may ask the Assistant, which it may not while nothing can answer', async () => {
    const canAsk = async (title: string) => {
      panels.show({ ...shown, title }, '');
      const { send, posted } = lastPanel();
      await send({ command: 'ready' });
      return posted().find((m) => m.command === 'cards')?.canAsk;
    };

    const on = await canAsk('With the Assistant');
    deps.quickAsk.mockReturnValue(undefined);
    const off = await canAsk('Without it');

    expect([on, off]).toEqual([true, false]);
  });

  it('says the Assistant is off when nothing can answer', async () => {
    deps.quickAsk.mockReturnValue(undefined);
    panels.show(shown, 'DataCurator on gs64stone');
    const { send, posted } = lastPanel();

    await send({ command: 'quickAsk', id: 1, question: 'Why?' });

    expect(posted()).toContainEqual(
      expect.objectContaining({
        command: 'quickDone',
        id: 1,
        error: expect.stringContaining('off'),
      }),
    );
  });
});
