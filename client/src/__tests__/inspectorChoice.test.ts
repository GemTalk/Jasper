import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import {
  __configUpdates,
  __resetConfig,
  __setConfig,
  __setConfigLayers,
} from '../__mocks__/vscode';
import { chooseInspector, toggleInspector } from '../inspectorChoice';

beforeEach(() => {
  __resetConfig();
  vi.mocked(vscode.window.setStatusBarMessage).mockClear();
});

const lastUpdate = () => __configUpdates.at(-1);

describe('choosing the Inspector Inspect It opens', () => {
  it('sends the next Inspect It to the Enhanced Inspector wherever the session has it', async () => {
    await chooseInspector('auto');

    expect(lastUpdate()).toMatchObject({
      section: 'gemstone',
      key: 'inspector.preferred',
      value: 'auto',
      target: vscode.ConfigurationTarget.Global,
    });
  });

  it('sends the next Inspect It to the basic Inspector', async () => {
    __setConfig('gemstone', 'inspector.preferred', 'auto');

    await chooseInspector('basic');

    expect(lastUpdate()).toMatchObject({ key: 'inspector.preferred', value: 'basic' });
  });

  it('says which Inspector the next Inspect It opens', async () => {
    await chooseInspector('auto');

    expect(vscode.window.setStatusBarMessage).toHaveBeenCalledWith(
      expect.stringMatching(/Enhanced Inspector/),
      expect.any(Number),
    );
  });

  it('flips from the basic Inspector to the Enhanced one and back', async () => {
    await toggleInspector();
    const first = lastUpdate()?.value;
    __setConfig('gemstone', 'inspector.preferred', first);

    await toggleInspector();

    expect([first, lastUpdate()?.value]).toEqual(['auto', 'basic']);
  });

  it('changes the setting in force when the workspace sets one of its own', async () => {
    __setConfigLayers('gemstone', 'inspector.preferred', { global: 'auto', workspace: 'basic' });

    await chooseInspector('auto');

    expect(lastUpdate()).toMatchObject({
      value: 'auto',
      target: vscode.ConfigurationTarget.Workspace,
    });
    expect(vscode.workspace.getConfiguration('gemstone').get('inspector.preferred')).toBe('auto');
  });

  it('flips the setting in force when the workspace sets one of its own', async () => {
    __setConfigLayers('gemstone', 'inspector.preferred', { global: 'basic', workspace: 'auto' });

    await toggleInspector();

    expect(vscode.workspace.getConfiguration('gemstone').get('inspector.preferred')).toBe('basic');
  });
});
