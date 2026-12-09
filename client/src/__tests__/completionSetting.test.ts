import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { __setConfig, __resetConfig } from '../__mocks__/vscode';
import { completionEnabled, provideCompletionItem } from '../completionSetting';

const document = { uri: vscode.Uri.parse('file:///x/foo.gs') } as vscode.TextDocument;
const position = {} as vscode.Position;
const context = {} as vscode.CompletionContext;
const token = {} as vscode.CancellationToken;
const serverItems = [{ label: 'ifTrue:' }] as vscode.CompletionItem[];

describe('the autocomplete setting', () => {
  afterEach(() => {
    __resetConfig();
  });

  it('is on when nobody has set it', () => {
    expect(completionEnabled()).toBe(true);
  });

  it('passes completion requests through to the language server while on', () => {
    const next = vi.fn(() => serverItems);

    expect(provideCompletionItem(document, position, context, token, next)).toBe(serverItems);
    expect(next).toHaveBeenCalledWith(document, position, context, token);
  });

  it('keeps completion requests from the language server while off', () => {
    __setConfig('gemstone', 'autoCompletion.enabled', false);
    const next = vi.fn(() => serverItems);

    expect(provideCompletionItem(document, position, context, token, next)).toEqual([]);
    expect(next).not.toHaveBeenCalled();
  });
});
