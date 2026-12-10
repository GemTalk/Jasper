import { describe, it, expect, vi, beforeEach } from 'vitest';

const vscode = vi.hoisted(() => {
  const uri = (path: string) => ({ path, toString: () => `webview:${path}` });
  const panels: {
    webview: {
      html: string;
      cspSource: string;
      postMessage: ReturnType<typeof vi.fn>;
      asWebviewUri: (u: unknown) => unknown;
    };
    reveal: ReturnType<typeof vi.fn>;
    dispose: () => void;
  }[] = [];
  return {
    panels,
    Uri: {
      joinPath: (base: { path: string }, ...parts: string[]) =>
        uri([base.path, ...parts].join('/')),
    },
    ViewColumn: { Beside: -2 },
    commands: { registerCommand: vi.fn() },
    window: {
      showErrorMessage: vi.fn(),
      createWebviewPanel: vi.fn(() => {
        let onDispose = () => {};
        const panel = {
          webview: {
            html: '',
            cspSource: 'vscode-resource:',
            postMessage: vi.fn(),
            asWebviewUri: (u: unknown) => u,
          },
          reveal: vi.fn(),
          onDidDispose: (f: () => void) => {
            onDispose = f;
          },
          dispose: () => onDispose(),
        };
        panels.push(panel);
        return panel;
      }),
    },
  };
});
vi.mock('vscode', () => vscode);

import { showSymbolGuide } from '../showSymbolGuide';

const extensionUri = { path: '/ext' } as never;

beforeEach(() => {
  for (const p of vscode.panels.splice(0)) p.dispose();
  vi.clearAllMocks();
});

describe('opening the Symbol Guide', () => {
  it('opens a panel that draws VS Code icons, scrolled to the section asked for', () => {
    showSymbolGuide(extensionUri, 'databases');

    const html = vscode.panels[0].webview.html;
    expect(html).toContain('href="webview:/ext/node_modules/@vscode/codicons/dist/codicon.css"');
    expect(html).toContain('show("databases")');
  });

  it('lets the user search the panel with Find', () => {
    showSymbolGuide(extensionUri);

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ enableFindWidget: true }),
    );
  });

  it('brings back the open panel at the new section instead of opening another', () => {
    showSymbolGuide(extensionUri, 'databases');
    showSymbolGuide(extensionUri, 'debugger');

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(vscode.panels[0].reveal).toHaveBeenCalled();
    expect(vscode.panels[0].webview.postMessage).toHaveBeenCalledWith({
      command: 'show',
      area: 'debugger',
    });
  });

  it('opens a new panel after the old one was closed', () => {
    showSymbolGuide(extensionUri);
    vscode.panels[0].dispose();
    showSymbolGuide(extensionUri);

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(2);
  });

  it('tells the user when the panel cannot be opened', () => {
    vscode.window.createWebviewPanel.mockImplementationOnce(() => {
      throw new Error('no editor area');
    });
    showSymbolGuide(extensionUri);

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Could not open the Symbol Guide: no editor area',
    );
  });
});
