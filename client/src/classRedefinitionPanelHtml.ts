/**
 * The page a class-definition save opens when it left something on the earlier class version:
 * the definition change as a diff, each method that would not compile with its error marked in
 * its source, and Revert, so the decision does not depend on catching a transient notice.
 *
 * Styled like the refactoring previews. Pure (no vscode), so it unit-tests directly.
 */
import { lineDiff } from './lineDiff';
import { escapeHtml } from './undo/undoPlanPanelHtml';
import type { ClassRedefinition, MethodNotCopied } from './queries/redefineClass';

/** Whether the panel's Revert can run, and if not, why. */
export type RevertState = { kind: 'available' } | { kind: 'unavailable'; why: string };

export function revertStatusText(state: RevertState): string {
  if (state.kind === 'unavailable') return state.why;
  return '';
}

function methodName(m: MethodNotCopied): string {
  return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function renderDefinitionDiff(r: ClassRedefinition): string {
  const prefix = { context: ' ', add: '+', del: '-' };
  return lineDiff(r.oldDefinition, r.newDefinition)
    .map((l) => `<div class="line ${l.type}">${escapeHtml(prefix[l.type] + l.text)}</div>`)
    .join('');
}

/** The method's source, with a caret under the place the compiler stopped and its error. */
export function renderSourceWithError(m: MethodNotCopied): string {
  const lines = m.source.split('\n');
  let start = 0;
  const out: string[] = [];
  let marked = m.offset <= 0;
  for (const line of lines) {
    const end = start + line.length;
    out.push(`<div class="line">${escapeHtml(line) || ' '}</div>`);
    if (!marked && m.offset - 1 <= end) {
      const column = Math.max(0, m.offset - 1 - start);
      out.push(`<div class="line error-mark">${' '.repeat(column)}^ ${escapeHtml(m.reason)}</div>`);
      marked = true;
    }
    start = end + 1;
  }
  if (!marked || m.offset <= 0) {
    out.push(`<div class="line error-mark">${escapeHtml(m.reason)}</div>`);
  }
  return out.join('');
}

function renderMethodCard(m: MethodNotCopied): string {
  return `    <li class="change">
      <div class="change-head">
        <span class="label">${escapeHtml(methodName(m))}</span>
        <span class="badge error">${escapeHtml(m.reason)}</span>
      </div>
      <pre class="code">${renderSourceWithError(m)}</pre>
    </li>`;
}

function summary(r: ClassRedefinition): string {
  const parts = [
    `Saving the definition changed the shape of <code>${escapeHtml(r.className)}</code>, so GemStone made a new version, and its methods were copied to it.`,
  ];
  const n = r.notCopied.length;
  if (n > 0) {
    parts.push(
      `${n} ${plural(n, 'method does', 'methods do')} not compile on the new version, so ` +
        `${plural(n, 'it is', 'they are')} still only on the earlier one. Fix ` +
        `${plural(n, 'it', 'them')} on the new class to keep this change, or Revert to put ` +
        `every earlier version back.`,
    );
  }
  return parts.join(' ');
}

export interface ClassRedefinitionHtmlOptions {
  redefinition: ClassRedefinition;
  revert: RevertState;
  nonce: string;
  script: string;
}

export function renderClassRedefinitionHtml(opts: ClassRedefinitionHtmlOptions): string {
  const { redefinition: r, revert, nonce, script } = opts;
  const methods = r.notCopied.map(renderMethodCard).join('\n');
  const subclasses =
    r.reversionedSubclasses.length > 0
      ? `  <h2>Subclasses given new versions, with their methods</h2>
  <div class="chips">${r.reversionedSubclasses.map((s) => `<code>${escapeHtml(s)}</code>`).join(' ')}</div>`
      : '';
  const stranded =
    r.notReversioned.length > 0
      ? `  <h2>Subclasses still under the earlier ${escapeHtml(r.className)}</h2>
  <ul class="plain">${r.notReversioned
    .map((s) => `<li><code>${escapeHtml(s.className)}</code>: ${escapeHtml(s.reason)}</li>`)
    .join('')}</ul>`
      : '';
  const methodsSection =
    r.notCopied.length > 0
      ? `  <h2>Left on the earlier version (${r.notCopied.length})</h2>
  <ul class="changes">
${methods}
  </ul>`
      : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>New version of ${escapeHtml(r.className)}</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 0 0 24px;
      margin: 0;
    }
    header {
      position: sticky;
      top: 0;
      background: var(--vscode-editor-background);
      border-bottom: 1px solid var(--vscode-panel-border, transparent);
      padding: 12px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .title { font-size: 1.1em; }
    code {
      font-family: var(--vscode-editor-font-family, monospace);
      background: var(--vscode-textCodeBlock-background, rgba(127,127,127,0.15));
      padding: 1px 5px;
      border-radius: 3px;
    }
    .actions { display: flex; gap: 8px; align-items: center; flex: none; }
    #status { opacity: 0.8; }
    button {
      padding: 5px 14px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      border-radius: 2px;
      cursor: pointer;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button:disabled { opacity: 0.5; cursor: default; }
    .summary { padding: 10px 16px 0; line-height: 1.5; max-width: 60em; }
    h2 { font-size: 1em; font-weight: 600; margin: 18px 16px 6px; }
    ul.changes { list-style: none; margin: 0; padding: 0 8px; }
    ul.plain { margin: 0 16px; }
    .chips { margin: 0 16px; display: flex; flex-wrap: wrap; gap: 6px; }
    li.change, .card {
      border: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.25));
      border-radius: 4px;
      margin: 8px;
      overflow: hidden;
    }
    .change-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      background: var(--vscode-sideBar-background, transparent);
    }
    .change-head .label { font-family: var(--vscode-editor-font-family, monospace); flex: 1; }
    .badge {
      font-size: 0.85em;
      border: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.4));
      border-radius: 10px;
      padding: 1px 8px;
    }
    .badge.error {
      color: var(--vscode-errorForeground);
      border-color: var(--vscode-errorForeground);
    }
    pre.diff, pre.code {
      margin: 0;
      padding: 6px 0;
      overflow-x: auto;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-editor-font-size, var(--vscode-font-size));
      border-top: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.2));
    }
    .line { padding: 0 12px; white-space: pre; }
    .line.add {
      background: var(--vscode-diffEditor-insertedTextBackground, rgba(0,180,0,0.15));
      color: var(--vscode-gitDecoration-addedResourceForeground, inherit);
    }
    .line.del {
      background: var(--vscode-diffEditor-removedTextBackground, rgba(220,0,0,0.15));
      color: var(--vscode-gitDecoration-deletedResourceForeground, inherit);
    }
    .line.error-mark { color: var(--vscode-errorForeground); }
  </style>
</head>
<body>
  <header>
    <div class="title">New version of <code>${escapeHtml(r.className)}</code></div>
    <div class="actions">
      <span id="status">${escapeHtml(revertStatusText(revert))}</span>
      <button id="revert"${revert.kind === 'available' ? '' : ' disabled'}>Revert</button>
      <button id="close" class="secondary">Close</button>
    </div>
  </header>
  <div class="summary">${summary(r)}</div>
  <h2>Definition</h2>
  <div class="card"><pre class="diff">${renderDefinitionDiff(r)}</pre></div>
${methodsSection}
${subclasses}
${stranded}
  <script nonce="${nonce}">${script}</script>
</body>
</html>`;
}
