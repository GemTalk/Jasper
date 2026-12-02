import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from '../__mocks__/vscode';
import { openLiveFilterBox } from '../liveFilterBox';

/**
 * What the shared filter box tells the user. How it applies, keeps and cancels
 * a filter is covered through the Explorer, which drives it in
 * explorer/explorerFilterCancel.test.ts and its neighbours.
 */
const lastInputBox = () => vi.mocked(vscode.window.createInputBox).mock.results.at(-1)!.value;

const open = (over: Partial<Parameters<typeof openLiveFilterBox>[0]> = {}) =>
  openLiveFilterBox({
    initial: undefined,
    placeholder: 'contains…',
    apply: vi.fn(),
    current: () => undefined,
    ...over,
  });

beforeEach(() => vi.clearAllMocks());

describe('what the filter box says', () => {
  it('says it filters as you type, and how to keep or cancel', () => {
    open();

    expect(lastInputBox().title).toBe('Filter');
    expect(lastInputBox().prompt).toBe(
      'Filters as you type — click a result to keep it, Escape to cancel',
    );
  });

  it('puts what the filter searches ahead of how to use it', () => {
    open({ scope: 'Only the rows loaded so far are searched, not the whole object.' });

    expect(lastInputBox().prompt).toBe(
      'Only the rows loaded so far are searched, not the whole object. ' +
        'Filters as you type — click a result to keep it, Escape to cancel',
    );
  });

  it('names the box by what it filters, when told', () => {
    open({ title: 'Filter Loaded Rows' });

    expect(lastInputBox().title).toBe('Filter Loaded Rows');
  });
});

describe('typing in the filter box', () => {
  it('ignores spaces around what is typed, and treats only spaces as no filter', () => {
    const apply = vi.fn();
    open({ apply });

    lastInputBox().__type('  smith ');
    lastInputBox().__type('   ');

    expect(apply.mock.calls).toEqual([['smith'], [undefined]]);
  });

  it('says when it has closed, whether the filter was kept or cancelled', async () => {
    const onClosed = vi.fn();
    open({ onClosed });
    await lastInputBox().__accept();

    open({ onClosed });
    lastInputBox().__hide();

    expect(onClosed).toHaveBeenCalledTimes(2);
  });
});
