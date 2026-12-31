// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { cardsHtml } from '../cardsPage';

interface Token {
  kind: string;
  text: string;
  start: number;
}
interface CardsApi {
  onMessage(event: { data: unknown }): void;
  state(): {
    cards: { id: number; name: string; x: number; y: number }[];
    links: { from: number; to: number; followed: boolean; selector?: string; step?: number }[];
  };
}
interface CardsGlobal {
  wire(doc: Document, vscode: { postMessage(m: unknown): void }): CardsApi;
  wireAsk(doc: Document, vscode: { postMessage(m: unknown): void }): unknown;
  tokenize(src: string): Token[];
  sendsAt(tokens: Token[], sends: string[]): (string[] | null)[];
  columns(count: number, links: { from: number; to: number }[]): number[];
}
const cardsView = () => (globalThis as unknown as { JasperCardsView: CardsGlobal }).JasperCardsView;

beforeAll(() => {
  new Function(fs.readFileSync(path.resolve(__dirname, '../askPopup.js'), 'utf8'))();
  new Function(fs.readFileSync(path.resolve(__dirname, '../cardsView.js'), 'utf8'))();
});

/** The texts of `src` that a click can follow, each with the selectors it may stand for. */
function clickable(src: string, sends: string[]): [string, string[]][] {
  const tokens = cardsView().tokenize(src);
  const marks = cardsView().sendsAt(tokens, sends);
  return tokens.flatMap((t, k): [string, string[]][] => (marks[k] ? [[t.text, marks[k]]] : []));
}

let posted: Record<string, unknown>[];
let api: CardsApi;

const receive = {
  id: 0,
  name: 'Order>>receive',
  dict: 'UserGlobals',
  note: 'takes the order in',
  source:
    'receive\n\t"check it first"\n\tself check.\n\t^lines inject: 0 into: [:a :l | a + l price]',
  sends: ['check', 'inject:into:', 'price'],
  focus: { start: 27, end: 37 },
};
const check = {
  id: 1,
  name: 'Order>>check',
  dict: 'UserGlobals',
  source: 'check\n\t^true',
  sends: [],
};

/** The cards tab's page, as cardsPanel.ts serves it, showing `cards`. */
function mount(cards = [receive, check], links = [{ from: 0, to: 1, found: true }]): void {
  const html = cardsHtml();
  const body = html.indexOf('>', html.indexOf('<body')) + 1;
  document.body.innerHTML = html.slice(body, html.indexOf('<script'));
  posted = [];
  api = cardsView().wire(document, {
    postMessage: (m) => posted.push(m as Record<string, unknown>),
  });
  api.onMessage({ data: { command: 'cards', title: 'Receiving an order', cards, links } });
}

const sendSpan = (card: number, text: string) =>
  [...document.querySelectorAll(`[data-card="${card}"] .send`)].find(
    (s) => s.textContent === text,
  )!;

describe('the messages a card lets the user follow', () => {
  it('offers each keyword of a message the selectors that hold it', () => {
    expect(clickable('fill\n\ta at: 1 put: 2', ['at:put:'])).toEqual([
      ['at:', ['at:put:']],
      ['put:', ['at:put:']],
    ]);
  });

  it("never offers the method's own pattern", () => {
    expect(clickable('at: key put: value\n\tself at: key put: value', ['at:put:'])).toEqual([
      ['at:', ['at:put:']],
      ['put:', ['at:put:']],
    ]);
    expect(clickable('+ other\n\t^self + other', ['+'])).toEqual([['+', ['+']]]);
  });

  it('offers a name only where it is a message sent to a value, never where it is a variable', () => {
    expect(clickable('count\n\tsize := list size. ^size', ['size'])).toEqual([['size', ['size']]]);
  });

  it('never offers what is in a comment, a string or a symbol, or a block argument', () => {
    expect(clickable('"size" \'size\' #size. [:size | size] value', ['size', 'value'])).toEqual([
      ['value', ['value']],
    ]);
  });

  it('never offers a temporary named like a message', () => {
    expect(clickable('| list size | ^list size', ['size'])).toEqual([['size', ['size']]]);
  });

  it('offers a binary message only between two values', () => {
    expect(clickable('sum\n\t^a + b. -1', ['+', '-'])).toEqual([['+', ['+']]]);
  });
});

describe('cards laid out on the canvas', () => {
  it('puts a card the Assistant links to in the column after the card linking to it', () => {
    expect(
      cardsView().columns(4, [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ]),
    ).toEqual([0, 1, 2, 0]);
  });

  it('keeps the first card in the first column when a later card links back to it', () => {
    expect(
      cardsView().columns(3, [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
        { from: 2, to: 0 },
      ]),
    ).toEqual([0, 1, 2]);
  });

  it('puts every card a card links to in the column after it, however many there are', () => {
    expect(
      cardsView().columns(5, [
        { from: 0, to: 1 },
        { from: 0, to: 2 },
        { from: 0, to: 3 },
        { from: 3, to: 0 },
        { from: 3, to: 4 },
      ]),
    ).toEqual([0, 1, 1, 1, 2]);
  });

  it("shows each method's name, note and code, with the noted code marked", () => {
    mount();

    const card = document.querySelector('[data-card="0"]')!;

    expect(card.querySelector('.card-class')!.textContent).toBe('Order');
    expect(card.querySelector('.card-selector')!.textContent).toBe('receive');
    expect(card.querySelector('.card-note')!.textContent).toBe('takes the order in');
    expect(card.querySelector('.card-code')!.textContent).toBe(receive.source);
    expect([...card.querySelectorAll('.focus')].map((s) => s.textContent).join('')).toBe(
      'self check',
    );
    expect(document.getElementById('title')!.textContent).toBe('Receiving an order');
  });

  it("draws the Assistant's lines between its cards", () => {
    mount();

    expect(api.state().links).toEqual([{ from: 0, to: 1, followed: false, selector: 'check' }]);
    expect(document.querySelectorAll('#lines g.link.muted')).toHaveLength(1);
  });

  it("dashes a line Jasper did not find in its sender's code, and says so", () => {
    mount([receive, check], [{ from: 1, to: 0, found: false }]);

    const line = document.querySelector('#lines g.link')!;

    expect(line.classList.contains('unfound')).toBe(true);
    expect(line.querySelector('.link-selector')!.textContent).toBe('#receive (not in its code)');
  });
});

describe('what the tab says it shows', () => {
  it('says how many methods and classes it shows, and how to read it', () => {
    mount();

    expect(document.getElementById('reading')!.textContent).toBe(
      '2 methods in 1 class, numbered in reading order. An arrow is a message one sends to the next.',
    );
  });

  it('names each class once in the key, in the colour of its cards', () => {
    mount([receive, check, { ...check, id: 2, name: 'OrderLine>>price' }], []);

    const chips = [...document.querySelectorAll<HTMLElement>('#classes .class-chip')];
    const card = document.querySelector<HTMLElement>('[data-card="2"]')!;

    expect(chips.map((c) => c.textContent)).toEqual(['Order', 'OrderLine']);
    expect(chips[1].style.getPropertyValue('--class-colour')).toBe(
      card.style.getPropertyValue('--class-colour'),
    );
  });

  it('reads the class of a binary method whose selector starts with >', () => {
    mount(
      [
        { ...check, id: 0, name: 'Magnitude>>>=' },
        { ...check, id: 1, name: 'Integer>>>>' },
      ],
      [],
    );

    const chips = [...document.querySelectorAll<HTMLElement>('#classes .class-chip')];

    expect(chips.map((c) => c.textContent)).toEqual(['Magnitude', 'Integer']);
  });

  it('numbers the cards in the order the Assistant gave them, marking where to start', () => {
    mount();

    const numbers = [...document.querySelectorAll('.card-order')].map((n) => n.textContent);

    expect(numbers).toEqual(['1', '2']);
    expect(document.querySelector('.card.start')!.getAttribute('data-card')).toBe('0');
  });

  it('adds the class of a card the user opens to the key', () => {
    mount();
    sendSpan(0, 'price').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    api.onMessage({
      data: {
        command: 'addCard',
        from: 0,
        selector: 'price',
        card: { id: 2, name: 'OrderLine>>price', dict: 'UserGlobals', source: 'price', sends: [] },
      },
    });

    expect(
      [...document.querySelectorAll('#classes .class-chip')].map((c) => c.textContent),
    ).toEqual(['Order', 'OrderLine']);
    expect(document.getElementById('reading')!.textContent).toMatch(/^3 methods in 2 classes/);
  });
});

describe('following a message from a card', () => {
  it('asks for the method a clicked message runs', () => {
    mount();

    sendSpan(0, 'price').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(posted).toContainEqual({ command: 'follow', card: 0, selector: 'price', click: 1 });
  });

  it('opens the method as a new card to the right, numbered next, with a line from the click', () => {
    mount();
    sendSpan(0, 'price').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const price = {
      id: 2,
      name: 'OrderLine>>price',
      dict: 'UserGlobals',
      source: 'price\n\t^1',
      sends: [],
    };
    api.onMessage({ data: { command: 'addCard', from: 0, selector: 'price', card: price } });

    const { cards, links } = api.state();
    const from = cards.find((c) => c.id === 0)!;
    const added = cards.find((c) => c.id === 2)!;
    expect(added.x).toBeGreaterThan(from.x);
    expect(links).toContainEqual({ from: 0, to: 2, followed: true, selector: 'price', step: 1 });
    expect(document.querySelector('#lines g.link.followed .link-label')).toBeNull();
    expect(document.querySelector('[data-card="2"] .card-order')!.textContent).toBe('3');
    expect(document.querySelector('#lines g.link.followed .link-selector')!.textContent).toBe(
      '#price',
    );
  });

  it('draws a line to a method already on the canvas rather than a second card', () => {
    mount();
    sendSpan(0, 'check').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    api.onMessage({ data: { command: 'addCard', from: 0, selector: 'check', card: check } });

    expect(api.state().cards.map((c) => c.id)).toEqual([0, 1]);
    expect(api.state().links).toContainEqual({
      from: 0,
      to: 1,
      followed: true,
      selector: 'check',
      step: 1,
    });
  });

  it('lists the methods implementing a message, and asks for the one picked', () => {
    mount();
    sendSpan(0, 'price').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    api.onMessage({
      data: {
        command: 'choices',
        from: 0,
        selector: 'price',
        click: 1,
        methods: [
          { name: 'OrderLine>>price', dict: 'UserGlobals' },
          { name: 'Fee>>price', dict: 'UserGlobals' },
        ],
      },
    });
    const items = [...document.querySelectorAll<HTMLButtonElement>('#menu button')];
    items[1].click();

    expect(items.map((b) => b.textContent)).toEqual(['OrderLine>>price', 'Fee>>price']);
    expect(posted).toContainEqual({
      command: 'pick',
      card: 0,
      selector: 'price',
      choice: 1,
      click: 1,
    });
    expect(document.getElementById('menu')!.hidden).toBe(true);
  });

  it('numbers a new card after every card shown, even after one was closed', () => {
    mount([receive, check, { ...check, id: 2, name: 'OrderLine>>price' }], []);
    document.querySelector<HTMLButtonElement>('[data-card="1"] .card-close')!.click();
    sendSpan(0, 'price').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    api.onMessage({
      data: {
        command: 'addCard',
        from: 0,
        selector: 'price',
        click: 1,
        card: { ...check, id: 3, name: 'Fee>>price' },
      },
    });

    const numbers = [...document.querySelectorAll('.card-order')].map((n) => n.textContent);
    expect(numbers).toEqual(['1', '3', '4']);
  });

  it('places the methods offered for a click where that click was, when a later click answers first', () => {
    mount();
    sendSpan(0, 'price').dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 50 }),
    );
    sendSpan(0, 'check').dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 300, clientY: 90 }),
    );

    api.onMessage({
      data: {
        command: 'choices',
        from: 0,
        selector: 'price',
        click: 1,
        methods: [
          { name: 'OrderLine>>price', dict: 'UserGlobals' },
          { name: 'Fee>>price', dict: 'UserGlobals' },
        ],
      },
    });
    document.querySelectorAll<HTMLButtonElement>('#menu button')[0].click();

    const menu = document.getElementById('menu')!;
    expect([menu.style.left, menu.style.top]).toEqual(['100px', '50px']);
    expect(posted.at(-1)).toEqual({
      command: 'pick',
      card: 0,
      selector: 'price',
      choice: 0,
      click: 1,
    });
  });

  it('says why nothing opened', () => {
    mount();

    api.onMessage({ data: { command: 'say', text: 'No method implements #price.' } });

    expect(document.getElementById('status')!.textContent).toBe('No method implements #price.');
  });
});

describe("clicking a card's name", () => {
  /** Presses the mouse on card `id`'s name and lets go `dx` pixels to the right. */
  function clickName(id: number, dx = 0): void {
    const title = document.querySelector(`[data-card="${id}"] .card-title`)!;
    title.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10 }));
    if (dx) document.dispatchEvent(new MouseEvent('mousemove', { clientX: 10 + dx }));
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: 10 + dx }));
  }
  const marked = () => [...document.querySelectorAll('.sender-hit')].map((s) => s.textContent);

  it('marks the message in each card that sends it, and picks out its line', () => {
    mount();

    clickName(1);

    expect(marked()).toEqual(['check']);
    expect(document.querySelector('#lines g.link.lit')!.getAttribute('data-to')).toBe('1');
    expect(document.getElementById('status')!.textContent).toContain('#check is sent from receive');
  });

  it('clears the marks on a second click, or on Escape', () => {
    mount();
    clickName(1);
    clickName(1);
    expect(marked()).toEqual([]);
    expect(document.querySelector('#lines g.link.lit')).toBeNull();

    clickName(1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(marked()).toEqual([]);
  });

  it('says so when no card on the canvas sends it', () => {
    mount();

    clickName(0);

    expect(marked()).toEqual([]);
    expect(document.getElementById('status')!.textContent).toBe(
      'No card on the canvas sends #receive.',
    );
  });

  it('marks nothing when the name is dragged', () => {
    mount();

    clickName(1, 40);

    expect(marked()).toEqual([]);
  });
});

describe('clicking a line', () => {
  const line = () => document.querySelector<SVGGElement>('#lines g.link')!;
  const clickLine = () => line().dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const marked = () => [...document.querySelectorAll('.sender-hit')].map((s) => s.textContent);
  const status = () => document.getElementById('status')!.textContent;

  it('marks the message it leaves from and the card it arrives at, and lights the line', () => {
    mount(undefined, [{ from: 0, to: 1, found: true }]);

    clickLine();

    expect(marked()).toEqual(['check']);
    expect(document.querySelector('[data-card="1"]')!.classList.contains('called')).toBe(true);
    expect(line().classList.contains('lit')).toBe(true);
    expect(status()).toBe(
      '#check is sent from receive (marked in its code) and runs check. Click the line again to clear.',
    );
  });

  it('clears on a second click, or on Escape', () => {
    mount();
    clickLine();
    clickLine();
    expect(marked()).toEqual([]);
    expect(line().classList.contains('lit')).toBe(false);

    clickLine();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(marked()).toEqual([]);
    expect(document.querySelector('.card.called')).toBeNull();
  });

  it('says so when the message is not in the code it leaves from', () => {
    mount(undefined, [{ from: 1, to: 0, found: false }]);

    clickLine();

    expect(marked()).toEqual([]);
    expect(status()).toContain('from check, though not found in its code and runs receive');
  });

  it('can be clicked anywhere near it, not only on its thin stroke', () => {
    mount();

    expect(line().querySelector('.link-hit')).not.toBeNull();
  });
});

describe('resizing a card by its corner', () => {
  function dragCorner(id: number, dx: number, dy: number): void {
    const grip = document.querySelector(`[data-card="${id}"] .card-resize`)!;
    grip.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
    );
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100 + dx, clientY: 100 + dy }));
    document.dispatchEvent(new MouseEvent('mouseup', {}));
  }
  const card = (id: number) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
  const code = (id: number) => card(id).querySelector<HTMLElement>('.card-code')!;

  it('widens the card and lengthens its code past the size it opened with, at full size', () => {
    mount();
    const zoom = document.querySelector<HTMLInputElement>('#zoomLevel')!;
    zoom.value = '100';
    zoom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

    dragCorner(0, 200, 150);

    expect(card(0).style.width).toBe('580px');
    expect(card(0).style.maxWidth).toBe('none');
    expect(code(0).style.maxHeight).toBe('420px');
  });

  it('never shrinks a card below a readable size', () => {
    mount();

    dragCorner(0, -1000, -1000);

    expect(card(0).style.width).toBe('300px');
    expect(code(0).style.maxHeight).toBe('60px');
  });

  it('redraws the lines as the card changes size, and moves nothing else', () => {
    mount();
    const before = api.state();
    document.getElementById('lines')!.innerHTML = '';

    dragCorner(0, 50, 50);

    expect(document.querySelectorAll('#lines g.link')).toHaveLength(1);
    expect(api.state().cards).toEqual(before.cards);
  });
});

describe('right-clicking in the tab', () => {
  it("shows no Cut, Copy and Paste menu of VS Code's own", () => {
    const body = cardsHtml().match(/<body[^>]*>/)![0];

    expect(body).toContain('"preventDefaultContextMenuItems": true');
  });
});

describe("a card's buttons", () => {
  it('asks the Assistant about the whole method, naming its card', () => {
    mount();
    cardsView().wireAsk(document, {
      postMessage: (m) => posted.push(m as Record<string, unknown>),
    });
    document.querySelector<HTMLButtonElement>('[data-card="1"] .card-ask')!.click();
    const box = document.querySelector<HTMLTextAreaElement>('.ask-box')!;
    expect(box.placeholder).toBe('Ask about Order>>check, then press Enter');
    box.value = 'What does it check?';

    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(posted).toContainEqual({
      command: 'quickAsk',
      id: 1,
      question: 'What does it check?',
      selection: '',
      card: 1,
      shown: [
        { id: 0, order: 1 },
        { id: 1, order: 2 },
      ],
    });
  });

  it('leaves a closed card out of the cards a question says are shown', () => {
    mount();
    cardsView().wireAsk(document, {
      postMessage: (m) => posted.push(m as Record<string, unknown>),
    });
    document.querySelector<HTMLButtonElement>('[data-card="0"] .card-close')!.click();
    document.querySelector<HTMLButtonElement>('[data-card="1"] .card-ask')!.click();
    const box = document.querySelector<HTMLTextAreaElement>('.ask-box')!;
    box.value = 'Why?';

    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(posted.at(-1)).toEqual(expect.objectContaining({ shown: [{ id: 1, order: 2 }] }));
  });

  it('opens its method in an editor', () => {
    mount();

    document.querySelector<HTMLButtonElement>('[data-card="1"] .card-open')!.click();

    expect(posted).toContainEqual({ command: 'open', card: 1 });
  });

  it('takes a card off the canvas, with its lines', () => {
    mount();

    document.querySelector<HTMLButtonElement>('[data-card="1"] .card-close')!.click();

    expect(api.state().cards.map((c) => c.id)).toEqual([0]);
    expect(api.state().links).toEqual([]);
  });
});
