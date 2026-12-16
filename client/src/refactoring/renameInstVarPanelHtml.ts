/**
 * Pure HTML rendering for the rename-instance-variable preview panel, and the
 * preview page and change card it is built from, which the Jasper Assistant's
 * proposed changes (assistant/proposalPanel.ts) draw too. Kept free of any
 * `vscode` dependency so it unit-tests directly; the panel plumbing that creates
 * the webview and handles messages lives in renameInstVarPanel.ts, which imports
 * renderRenamePanelHtml from here.
 */
import { RenameChange, changeLabel, isStructuralChange } from './renameInstVarPreview';
import { lineDiff, DiffLine } from '../lineDiff';
import { SYMBOLS } from '../symbolGuide/symbolGuide';
import { kernelTag } from './kernelTag';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderDiff(diff: DiffLine[]): string {
  const prefix = { context: ' ', add: '+', del: '-' };
  return diff
    .map((l) => `<div class="line ${l.type}">${escapeHtml(prefix[l.type] + l.text)}</div>`)
    .join('');
}

/** One change in a preview: a tick box (disabled when `required`), a label, an optional badge
 *  and note, and its before/after diff. The refactorings' changes and the Jasper Assistant's
 *  proposed changes are both drawn as these. */
export interface PreviewCard {
  id: string;
  label: string;
  badge?: { text: string; dashed?: boolean };
  /** The dictionary of the class it changes: a kernel class (in Globals) is tagged. */
  dictName?: string | null;
  /** Why the change is made, under its label. */
  note?: string;
  oldSource: string;
  newSource: string;
  required: boolean;
  /** Offer a button that opens the change in VS Code's diff editor. */
  openDiff?: boolean;
  /** The label opens what the change is to, as it is now. */
  opens?: boolean;
  /** Already made: shown with a mark instead of a tick box, so Apply leaves it out. */
  done?: boolean;
  /** Drawn unticked, as the user left it before the page was drawn again. */
  unticked?: boolean;
}

export function renderPreviewCard(card: PreviewCard): string {
  const label = escapeHtml(card.label);
  const badge = card.badge
    ? `<span class="badge${card.badge.dashed ? ' def' : ''}">${escapeHtml(card.badge.text)}</span>`
    : '';
  const diff = renderDiff(lineDiff(card.oldSource, card.newSource));
  const cb = card.done
    ? `<span class="done-mark" title="applied" aria-label="applied">${SYMBOLS.done.glyph}</span>`
    : card.required
      ? `<input type="checkbox" class="sel" checked disabled title="required" aria-label="${label} (required)">`
      : `<input type="checkbox" class="sel"${card.unticked ? '' : ' checked'} aria-label="Include ${label}">`;
  const openDiff = card.openDiff
    ? '<button class="open-diff linkish" title="Open it in the diff editor, to edit it and apply it there">Open diff in new tab</button>'
    : '';
  const note = card.note ? `\n  <div class="note">${escapeHtml(card.note)}</div>` : '';
  // Diffs start collapsed so the list is a scannable set of change headers;
  // click a row (or its chevron) to expand its before/after.
  return `<li class="change${card.done ? ' done' : ''}" data-id="${escapeHtml(card.id)}">
  <div class="change-head">
    ${cb}
    ${
      card.opens
        ? `<span class="label"><button class="open-entity linkish" title="Open ${label}">${label}</button></span>`
        : `<span class="label">${label}</span>`
    }
    ${badge}${kernelTag(card.dictName)}${openDiff}
    <button class="toggle" title="Show/hide diff" aria-expanded="false">${SYMBOLS.collapsed.glyph}</button>
  </div>${note}
  <pre class="diff hidden">${diff}</pre>
</li>`;
}

function renderCard(change: RenameChange): string {
  return renderPreviewCard({
    id: change.id,
    label: changeLabel(change),
    badge:
      change.kind === 'classDefinitionEdit'
        ? { text: 'class definition', dashed: true }
        : change.category
          ? { text: change.category }
          : undefined,
    dictName: change.dictName,
    oldSource: change.oldSource,
    newSource: change.newSource,
    // A structural change is checked and DISABLED so it can't be deselected; see
    // isStructuralChange for why. (Mirrors the class-rename panel.)
    required: isStructuralChange(change),
  });
}

export interface RenamePanelHtmlOptions {
  oldName: string;
  newName: string;
  changes: RenameChange[];
  nonce: string;
  script: string;
}

/** Build the panel's HTML. Pure (no vscode) so it unit-tests directly. */
export function renderRenamePanelHtml(opts: RenamePanelHtmlOptions): string {
  const { oldName, newName, changes, nonce, script } = opts;
  return renderPreviewPage({
    pageTitle: 'Rename Instance Variable',
    headingHtml: `Rename <code>${escapeHtml(oldName)}</code> &rarr; <code>${escapeHtml(newName)}</code>`,
    cardsHtml: changes.map(renderCard).join('\n'),
    count: changes.length,
    nonce,
    script,
  });
}

/** A preview page: a heading, Apply and Cancel, and the change cards, wired by
 *  renameInstVarPanelView.js. `headingHtml` is already escaped. */
export function renderPreviewPage(opts: {
  pageTitle: string;
  headingHtml: string;
  cardsHtml: string;
  count: number;
  nonce: string;
  script: string;
  /** A line under the count, such as how to see a change's diff. */
  hint?: string;
  /** Offer Tick all and Untick all, for the changes the user may leave out. */
  tickAll?: boolean;
  /** Tell the host which changes are unticked whenever that changes, so it can draw the page
   *  again without ticking them. */
  reportTicks?: boolean;
}): string {
  const { pageTitle, headingHtml, cardsHtml: cards, count: n, nonce, script, hint } = opts;
  const { tickAll, reportTicks } = opts;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>${escapeHtml(pageTitle)}</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 0;
      margin: 0;
    }
    header {
      position: sticky;
      top: 0;
      /* Above the cards: a note's opacity puts it in a layer of its own, painted over an unraised header. */
      z-index: 1;
      background: var(--vscode-editor-background);
      border-bottom: 1px solid var(--vscode-panel-border, transparent);
      padding: 12px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .title { font-size: 1.1em; }
    .title code {
      font-family: var(--vscode-editor-font-family, monospace);
      background: var(--vscode-textCodeBlock-background, rgba(127,127,127,0.15));
      padding: 1px 5px;
      border-radius: 3px;
    }
    .actions { display: flex; gap: 8px; flex: none; }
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
    button.toggle {
      background: none;
      color: var(--vscode-foreground);
      padding: 0 4px;
      opacity: 0.7;
    }
    button.toggle:hover { background: none; opacity: 1; }
    .summary {
      padding: 8px 16px;
      opacity: 0.85;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    button.linkish {
      background: none;
      color: var(--vscode-textLink-foreground);
      padding: 0;
      font-size: 0.95em;
    }
    button.linkish:hover {
      background: none;
      text-decoration: underline;
      color: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground));
    }
    ul.changes { list-style: none; margin: 0; padding: 0 8px 24px; }
    li.change {
      border: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.25));
      border-radius: 4px;
      margin: 8px;
      overflow: hidden;
    }
    li.change.deselected { opacity: 0.5; }
    .change-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      background: var(--vscode-sideBar-background, transparent);
      cursor: pointer;
      user-select: none;
    }
    .change-head:hover { background: var(--vscode-list-hoverBackground, transparent); }
    .change-head .sel { cursor: default; }
    .change-head .label {
      font-family: var(--vscode-editor-font-family, monospace);
      flex: 1;
    }
    button.open-entity {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: inherit;
      color: var(--vscode-foreground);
    }
    button.open-entity:hover { color: var(--vscode-textLink-foreground); }
    .done-mark { width: 13px; text-align: center; color: var(--vscode-testing-iconPassed, #388a34); }
    li.change.done .label { opacity: 0.8; }
    .badge {
      font-size: 0.8em;
      opacity: 0.75;
      border: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.4));
      border-radius: 10px;
      padding: 1px 8px;
    }
    .badge.def { border-style: dashed; }
    .hint { padding: 0 16px 4px; font-size: 0.9em; opacity: 0.75; }
    .note { padding: 0 12px 8px 36px; opacity: 0.85; }
    .reason { font-size: 0.85em; opacity: 0.85; margin-top: 4px; }
    pre.diff {
      margin: 0;
      padding: 6px 0;
      overflow-x: auto;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-editor-font-size, var(--vscode-font-size));
      border-top: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.2));
    }
    pre.diff.hidden { display: none; }
    .line { padding: 0 12px; white-space: pre; }
    .line.add {
      background: var(--vscode-diffEditor-insertedTextBackground, rgba(0,180,0,0.15));
      color: var(--vscode-gitDecoration-addedResourceForeground, inherit);
    }
    .line.del {
      background: var(--vscode-diffEditor-removedTextBackground, rgba(220,0,0,0.15));
      color: var(--vscode-gitDecoration-deletedResourceForeground, inherit);
    }
  </style>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
  <header>
    <div class="title">${headingHtml}</div>
    <div class="actions">
      <button id="apply">Apply <span id="count">${n}</span></button>
      <button id="cancel" class="secondary">Cancel</button>
    </div>
  </header>
  <div class="summary">
    <span id="selcount">${n}</span> of ${n} change${n === 1 ? '' : 's'} selected${
      tickAll
        ? '\n    <button id="tickAll" class="linkish" hidden>Tick all</button>' +
          '\n    <button id="untickAll" class="linkish">Untick all</button>'
        : ''
    }
    <button id="toggleAll" class="linkish" aria-expanded="false">Expand all</button>
  </div>${hint ? `\n  <div class="hint">${escapeHtml(hint)}</div>` : ''}
  <ul class="changes"${reportTicks ? ' data-report-ticks' : ''}>
${cards}
  </ul>
  <script nonce="${nonce}">${script}</script>
</body>
</html>`;
}
