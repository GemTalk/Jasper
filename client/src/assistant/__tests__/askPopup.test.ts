// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

interface AskApi {
  onMessage(msg: unknown): boolean;
  openAbout(context: object, name: string, x: number, y: number): void;
}
interface AskGlobal {
  wire(
    doc: Document,
    vscode: { postMessage(m: unknown): void },
    opts?: { scope?: Element | null; context?: (node: Node | null) => object; button?: boolean },
  ): AskApi;
}
const askPopup = () => (globalThis as unknown as { JasperAskPopup: AskGlobal }).JasperAskPopup;

beforeAll(() => {
  new Function(fs.readFileSync(path.resolve(__dirname, '../askPopup.js'), 'utf8'))();
});

let posted: Record<string, unknown>[];
let api: AskApi;

beforeEach(() => {
  document.body.innerHTML =
    '<div id="toolbar"></div><div id="plot"><pre data-card="2">self _utfPath: name</pre></div>';
  posted = [];
  api = askPopup().wire(
    document,
    { postMessage: (m) => posted.push(m as Record<string, unknown>) },
    {
      scope: document.getElementById('plot'),
      context: (node) => (node && document.querySelector('pre')!.contains(node) ? { card: 2 } : {}),
    },
  );
});

const pop = () => document.querySelector<HTMLElement>('.ask-pop')!;
const box = () => document.querySelector<HTMLTextAreaElement>('.ask-box')!;
const answer = () => document.querySelector<HTMLElement>('.ask-answer')!;

function selectInCode(text: string): void {
  const node = document.querySelector('pre')!.firstChild!;
  const start = node.textContent!.indexOf(text);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + text.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

function askWithEnter(): void {
  box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

describe('the Ask pop-up in a diagram', () => {
  it('offers to ask about text selected in the diagram, naming it in the question', async () => {
    selectInCode('_utfPath:');
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const chip = document.querySelector<HTMLButtonElement>('.ask-chip')!;
    expect(chip.hidden).toBe(false);

    chip.click();

    expect(pop().hidden).toBe(false);
    expect(box().value).toBe('What is "_utfPath:"?');
  });

  it('sends the question with the selection and what the page knows about where it is', async () => {
    selectInCode('_utfPath:');
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.querySelector<HTMLButtonElement>('.ask-chip')!.click();

    askWithEnter();

    expect(posted).toEqual([
      {
        command: 'quickAsk',
        id: 1,
        question: 'What is "_utfPath:"?',
        selection: '_utfPath:',
        card: 2,
      },
    ]);
  });

  it('opens from the toolbar, and shows the answer as it streams, with code marked', () => {
    document.querySelector<HTMLButtonElement>('.ask-open')!.click();
    box().value = 'What does it encode?';
    askWithEnter();

    api.onMessage({ command: 'quickText', id: 1, text: 'It encodes `name` as **UTF-8**.' });

    expect(answer().hidden).toBe(false);
    expect(answer().querySelector('code')!.textContent).toBe('name');
    expect(answer().querySelector('strong')!.textContent).toBe('UTF-8');
  });

  it('shows the final answer, and moves the question and answer to the chat', () => {
    document.querySelector<HTMLButtonElement>('.ask-open')!.click();
    box().value = 'Why?';
    askWithEnter();

    api.onMessage({ command: 'quickDone', id: 1, text: 'Because.' });
    document.querySelector<HTMLButtonElement>('.ask-chat')!.click();

    expect(answer().textContent).toBe('Because.');
    expect(posted.at(-1)).toEqual({
      command: 'quickToChat',
      question: 'Why?',
      answer: 'Because.',
      selection: '',
    });
    expect(pop().hidden).toBe(true);
    expect(posted.filter((m) => m.command === 'quickStop')).toEqual([]);
  });

  it('shows why there is no answer', () => {
    document.querySelector<HTMLButtonElement>('.ask-open')!.click();
    box().value = 'Why?';
    askWithEnter();

    api.onMessage({ command: 'quickDone', id: 1, text: '', error: 'Claude Code was not found.' });

    expect(document.querySelector('.ask-status')!.textContent).toBe('Claude Code was not found.');
  });

  it('ignores the answer to a question it has moved on from, and stops it on close', () => {
    document.querySelector<HTMLButtonElement>('.ask-open')!.click();
    box().value = 'First?';
    askWithEnter();
    document.querySelector<HTMLButtonElement>('.ask-send')!.click();
    box().value = 'Second?';
    askWithEnter();

    api.onMessage({ command: 'quickText', id: 1, text: 'old answer' });
    document.querySelector<HTMLButtonElement>('.ask-close')!.click();

    expect(answer().textContent).toBe('');
    expect(posted.filter((m) => m.command === 'quickStop')).toHaveLength(2);
  });

  it('offers no way to ask while the Assistant is off, and offers it again once it is on', async () => {
    api.onMessage({ command: 'cards', canAsk: false });
    selectInCode('_utfPath:');
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    api.openAbout({ card: 2 }, 'Order>>total', 10, 10);

    expect(document.querySelector<HTMLElement>('.ask-chip')!.hidden).toBe(true);
    expect(pop().hidden).toBe(true);
    expect(document.body.classList.contains('ask-off')).toBe(true);

    api.onMessage({ command: 'askState', canAsk: true });

    expect(document.body.classList.contains('ask-off')).toBe(false);
  });

  it('closes the pop-up and stops its question when the Assistant goes off', () => {
    document.querySelector<HTMLButtonElement>('.ask-open')!.click();
    box().value = 'What is it?';
    askWithEnter();

    api.onMessage({ command: 'askState', canAsk: false });

    expect(pop().hidden).toBe(true);
    expect(posted.at(-1)).toEqual({ command: 'quickStop' });
  });

  it('opens with the ? key, unless the user is typing', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(pop().hidden).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));

    expect(pop().hidden).toBe(false);
  });

  it('leaves out the Ask button and the ? key on a page where ? is typed', () => {
    document.body.innerHTML = '<div id="toolbar"></div><div id="plot"></div>';
    askPopup().wire(document, { postMessage: () => {} }, { button: false });

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));

    expect(document.querySelector('#toolbar .ask-open')).toBeNull();
    expect([...document.querySelectorAll<HTMLElement>('.ask-pop')].every((p) => p.hidden)).toBe(
      true,
    );
  });

  it('offers to move to the chat only once a question is asked, the one asked', () => {
    document.querySelector<HTMLButtonElement>('.ask-open')!.click();
    const move = document.querySelector<HTMLButtonElement>('.ask-chat')!;
    expect(move.hidden).toBe(true);
    box().value = 'Asked?';
    askWithEnter();
    box().value = 'Edited after';

    move.click();

    expect(posted.at(-1)).toMatchObject({ command: 'quickToChat', question: 'Asked?', answer: '' });
  });
});
