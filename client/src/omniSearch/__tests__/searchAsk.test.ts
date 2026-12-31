import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { type QuickAsk, setQuickAsk } from '../../assistant/quickAsk';
import { onSearchQuestion, stopSearchQuestion } from '../searchAsk';
import type { OmniResult } from '../omniTypes';

const row = {
  label: '_utfPath:forClient:',
  action: {
    kind: 'openMethod',
    className: 'GsFile',
    isMeta: true,
    selector: '_utfPath:forClient:',
  },
} as unknown as OmniResult;

describe('asking about text selected in a search view', () => {
  afterEach(() => setQuickAsk(undefined));

  it('tells Claude the view, the row the text is in with its source, and the selection', async () => {
    const quick = { ask: vi.fn(), stop: vi.fn() };
    setQuickAsk(quick as unknown as QuickAsk);

    await onSearchQuestion(
      {},
      { command: 'quickAsk', id: 4, question: 'What is it?', selection: 'utf', row: 9 },
      'The user is looking at GemStone Search, searching for "utf".',
      'GemStone Search',
      (id) => (id === 9 ? row : undefined),
      () => '_utfPath: aPath forClient: c\n\t^aPath encodeAsUTF8',
      vi.fn(),
    );

    const [, id, question, about] = quick.ask.mock.calls[0];
    expect([id, question]).toEqual([4, 'What is it?']);
    expect(about).toContain('looking at GemStone Search, searching for "utf".');
    expect(about).toContain('the row for GsFile class>>_utfPath:forClient:, whose source is:');
    expect(about).toContain('^aPath encodeAsUTF8');
    expect(about).toContain('They selected this text in it: "utf"');
  });

  it('says the Assistant is off when nothing can answer', async () => {
    const post = vi.fn();

    await onSearchQuestion(
      {},
      { command: 'quickAsk', id: 1, question: 'Why?' },
      'GemStone Search',
      'GemStone Search',
      () => undefined,
      () => '',
      post,
    );

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'quickDone',
        id: 1,
        error: expect.stringContaining('off'),
      }),
    );
  });

  it('names the rows asked about, with the source of a single one', async () => {
    const quick = { ask: vi.fn(), stop: vi.fn() };
    setQuickAsk(quick as unknown as QuickAsk);
    const other = { ...row, label: 'other', action: { ...row.action, selector: 'other' } };
    const results = [row, other] as OmniResult[];

    await onSearchQuestion(
      {},
      { command: 'quickAsk', id: 1, question: 'Compare?', rows: [0, 1] },
      'Search.',
      'GemStone Search',
      (id) => results[id],
      () => 'never read',
      vi.fn(),
    );
    await onSearchQuestion(
      {},
      { command: 'quickAsk', id: 2, question: 'What?', rows: [0] },
      'Search.',
      'GemStone Search',
      (id) => results[id],
      () => '^aPath',
      vi.fn(),
    );

    expect(quick.ask.mock.calls[0][3]).toContain(
      'They are asking about these rows:\n- GsFile class>>_utfPath:forClient:\n- GsFile class>>other',
    );
    expect(quick.ask.mock.calls[0][3]).not.toContain('never read');
    expect(quick.ask.mock.calls[1][3]).toContain(
      'They are asking about the row for GsFile class>>_utfPath:forClient:, whose source is:\n^aPath',
    );
  });

  it('moves a question and its answer to the chat', async () => {
    const { commands } = await import('vscode');

    await onSearchQuestion(
      {},
      { command: 'quickToChat', question: 'Why?', answer: 'Because.' },
      'The user is looking at GemStone Search.',
      'GemStone Search',
      () => undefined,
      () => '',
      vi.fn(),
    );

    expect(commands.executeCommand).toHaveBeenCalledWith('jasper.carryQuickAnswer', {
      label: 'GemStone Search',
      context: 'The user is looking at GemStone Search.',
      question: 'Why?',
      answer: 'Because.',
    });
  });

  describe('while the code of the row asked about is still being read', () => {
    function slowRead() {
      let finish: (source: string) => void = () => undefined;
      const source = new Promise<string>((r) => (finish = r));
      return { source, finish: (s = 'code') => finish(s) };
    }
    const ask = (page: object, id: number, sourceOf: () => Promise<string>) =>
      onSearchQuestion(
        page,
        { command: 'quickAsk', id, question: 'What?', selection: 'utf', row: 9 },
        'Search.',
        'GemStone Search',
        () => row,
        sourceOf,
        vi.fn(),
      );

    it('starts nothing for a question stopped meanwhile', async () => {
      const quick = { ask: vi.fn(), stop: vi.fn() };
      setQuickAsk(quick as unknown as QuickAsk);
      const page = {};
      const read = slowRead();
      const asking = ask(page, 1, () => read.source);

      await onSearchQuestion(
        page,
        { command: 'quickStop' },
        '',
        '',
        () => undefined,
        () => '',
        vi.fn(),
      );
      read.finish();
      await asking;

      expect(quick.ask).not.toHaveBeenCalled();
    });

    it('starts nothing for a view closed meanwhile', async () => {
      const quick = { ask: vi.fn(), stop: vi.fn() };
      setQuickAsk(quick as unknown as QuickAsk);
      const page = {};
      const read = slowRead();
      const asking = ask(page, 1, () => read.source);

      stopSearchQuestion(page);
      read.finish();
      await asking;

      expect(quick.ask).not.toHaveBeenCalled();
    });

    it('keeps only the newest question when an older one finishes reading last', async () => {
      const quick = { ask: vi.fn(), stop: vi.fn() };
      setQuickAsk(quick as unknown as QuickAsk);
      const page = {};
      const slow = slowRead();
      const first = ask(page, 1, () => slow.source);

      await ask(page, 2, () => Promise.resolve('fast'));
      slow.finish();
      await first;

      expect(quick.ask.mock.calls.map((c) => c[1])).toEqual([2]);
    });
  });
});
