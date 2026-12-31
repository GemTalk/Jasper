import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { escapeHtml } from './diffLinesHtml';

export const METHOD_PREVIEW_VIEW_ID = 'gemstoneClassMethodSource';

/** What the Source view beside the side-by-side method panes shows. */
export type MethodPreviewContent =
  | { kind: 'empty' }
  | { kind: 'reading'; title: string }
  | { kind: 'source'; title: string; source: string }
  | { kind: 'problem'; title: string; message: string };

const HINT = 'Click a method to see its source here. Double-click to open it for editing.';

// Read-only, like GemStone Search's preview pane. The page is rebuilt for each method rather
// than patched by messages, which also puts a newly shown method back at its top.
export function renderMethodPreviewHtml(
  content: MethodPreviewContent,
  nonce = crypto.randomBytes(16).toString('hex'),
): string {
  let body: string;
  switch (content.kind) {
    case 'empty':
      body = `<p class="hint">${escapeHtml(HINT)}</p>`;
      break;
    case 'reading':
      body = `<div class="title">${escapeHtml(content.title)}</div><p class="hint">Reading…</p>`;
      break;
    case 'problem':
      body = `<div class="title">${escapeHtml(content.title)}</div><p class="hint">${escapeHtml(content.message)}</p>`;
      break;
    case 'source':
      body =
        `<div class="title" title="Double-click to open it for editing">${escapeHtml(content.title)}</div>` +
        `<pre>${escapeHtml(content.source)}</pre>`;
      break;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Class Method Source</title>
  <style>
    body {
      margin: 0; padding: 4px 8px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: transparent;
    }
    .title { font-weight: 600; margin-bottom: 4px; }
    .hint { color: var(--vscode-descriptionForeground); }
    pre {
      margin: 0;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      white-space: pre;
    }
  </style>
</head>
<body>
${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('dblclick', () => vscode.postMessage({ kind: 'open' }));
</script>
</body>
</html>`;
}

/** The Source view beside the side-by-side method panes. A double-click in it calls `onOpen`. */
export class MethodPreviewViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private content: MethodPreviewContent = { kind: 'empty' };

  constructor(private readonly onOpen: () => void) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    // Hidden or closed, the view is disposed and VS Code resolves a new one when it comes back;
    // the content is kept for that, and writing to the old one would throw.
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.onDidReceiveMessage((raw: unknown) => {
      if ((raw as { kind?: unknown } | undefined)?.kind === 'open') this.onOpen();
    });
    view.webview.html = renderMethodPreviewHtml(this.content);
  }

  show(content: MethodPreviewContent): void {
    this.content = content;
    if (this.view) this.view.webview.html = renderMethodPreviewHtml(content);
  }
}
