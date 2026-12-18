/**
 * The page an undo shows before it runs.
 *
 * Deliberately built to look like the refactoring undo's panel -- same header, same button row,
 * same row cards -- because the whole point of showing it is that "Undo" should not look like two
 * different features depending on which machinery recorded the change (#396 review).
 *
 * Simpler than that panel in one way, and honestly so: the rows are fixed. The local reversers
 * apply a plan whole, so a tick the user could clear would be a lie. They are rendered ticked and
 * disabled, which is the same all-or-nothing the engine already reports for most of its own
 * reversals.
 *
 * A plan that touches more than one class is listed by class, folded, the same way the Apply tab
 * lists a proposal By class -- a big Apply's revert runs to well over a hundred rows. Classes it
 * puts back come before classes it removes, since the former are what a reader has to check, and
 * each lot is alphabetical. A heading
 * has no tick of its own, since nothing can be left out, so plain <details> folds it and the page
 * needs no script for it. The button still counts every row, the same count the reversal runs.
 *
 * Pure (no vscode), so it unit-tests directly.
 */
import { UndoPlan, UndoPlanRow } from './undoPlan';
import { diffLinesHtml, DIFF_LINES_CSS, escapeHtml } from '../diffLinesHtml';

/**
 * Why the change named may not be the last thing you did.
 *
 * True of every undo and worth knowing once, which is why it is a disclosure rather than a
 * banner: after the first few reversals it is text the reader already has, sitting above the one
 * thing they opened the panel to read. Collapsed it costs a line; open it says the same thing it
 * always did. A plan's own `note` stays prominent -- that one is specific to the reversal in
 * front of you and names something it will cost.
 */
const WHY_THIS_CHANGE =
  'Undo takes the most recent change Jasper RECORDED in this session, which is not necessarily ' +
  'the last thing you did: an action that cannot be reversed records nothing, so the change ' +
  'before it is what this reverses.';

function renderRowDiff(diff: NonNullable<UndoPlanRow['diff']>): string {
  return `\n      <pre class="diff">${diffLinesHtml(diff.now, diff.after)}</pre>`;
}

function renderRow(r: UndoPlanRow): string {
  return `    <li class="change" data-id="${escapeHtml(r.id)}">
      <div class="change-head">
        <input class="sel" type="checkbox" checked disabled aria-label="always applied">
        <span class="action">${escapeHtml(r.action)}</span>
        <span class="label">${escapeHtml(r.target)}</span>
      </div>${r.detail ? `\n      <div class="detail">${escapeHtml(r.detail)}</div>` : ''}${
        r.diff ? renderRowDiff(r.diff) : ''
      }
    </li>`;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One class's rows under a folded heading; a removed class's heading says so, row first. */
function renderClassGroup(name: string, rows: UndoPlanRow[]): string {
  const removal = rows.find((r) => r.removesClass);
  const ordered = removal ? [removal, ...rows.filter((r) => r !== removal)] : rows;
  const methods = rows.filter((r) => r.target.includes(' >> ')).length;
  const head = removal
    ? `<span class="action">remove</span> <span class="label">${escapeHtml(name)}</span>` +
      (methods > 0 ? ` <span class="action">and its ${plural(methods, 'method')}</span>` : '')
    : `<span class="label">${escapeHtml(name)}</span>`;
  return `    <li class="class-group"><details>
      <summary><span class="group-head">${head}<span class="of">${plural(rows.length, 'change')}</span></span></summary>
      <ul class="changes">
${ordered.map(renderRow).join('\n')}
      </ul>
    </details></li>`;
}

/** The rows by class when they span more than one, else flat; rows with no class go last. */
function renderRows(rows: UndoPlanRow[]): string {
  const byClass = new Map<string, UndoPlanRow[]>();
  for (const r of rows) {
    if (r.className) byClass.set(r.className, [...(byClass.get(r.className) ?? []), r]);
  }
  if (byClass.size < 2) return rows.map(renderRow).join('\n');
  const removes = (rows: UndoPlanRow[]): number => Number(rows.some((r) => r.removesClass));
  const classes = [...byClass].sort(
    ([nameA, a], [nameB, b]) => removes(a) - removes(b) || nameA.localeCompare(nameB),
  );
  return [
    ...classes.map(([name, group]) => renderClassGroup(name, group)),
    ...rows.filter((r) => !r.className).map(renderRow),
  ].join('\n');
}

export interface UndoPlanHtmlOptions {
  plan: UndoPlan;
  nonce: string;
  script: string;
}

export function renderUndoPlanHtml(opts: UndoPlanHtmlOptions): string {
  const { plan, nonce, script } = opts;
  const n = plan.rows.length;
  const rows = renderRows(plan.rows);
  const note = plan.note ? `  <div class="oos">${escapeHtml(plan.note)}</div>\n` : '';
  // Nothing left to reverse: the user put it all back by hand. Accepting only takes the entry off
  // the stack, so the button says that rather than offering to "Undo 0".
  const apply = n === 0 ? 'Remove from Undo' : `${plan.verb} ${n}`;
  const summary =
    n === 0
      ? 'Nothing to change — this is already as it was before the change'
      : `${n} change${n === 1 ? '' : 's'} — all applied together`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Undo</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 0; margin: 0;
    }
    header {
      position: sticky; top: 0; z-index: 1;
      background: var(--vscode-editor-background);
      border-bottom: 1px solid var(--vscode-panel-border, transparent);
      padding: 12px 16px;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
    }
    .title { font-size: 1.1em; }
    .title code {
      font-family: var(--vscode-editor-font-family, monospace);
      background: var(--vscode-textCodeBlock-background, rgba(127,127,127,0.15));
      padding: 1px 5px; border-radius: 3px;
    }
    .actions { display: flex; gap: 8px; flex: none; }
    button {
      padding: 5px 14px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; border-radius: 2px; cursor: pointer;
      font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    .oos {
      margin: 8px 16px 0; padding: 8px 12px;
      border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(200,160,0,0.6));
      background: var(--vscode-inputValidation-warningBackground, rgba(200,160,0,0.12));
      border-radius: 4px;
    }
    .summary { padding: 8px 16px; opacity: 0.85; display: flex; align-items: baseline; gap: 12px; }
    details.why { font-size: 0.95em; }
    details.why summary {
      cursor: pointer; opacity: 0.7;
      color: var(--vscode-textLink-foreground);
      list-style: none;
    }
    details.why summary::-webkit-details-marker { display: none; }
    details.why summary:hover { opacity: 1; text-decoration: underline; }
    details.why p { margin: 6px 0 0; opacity: 0.85; max-width: 70ch; }
    ul.changes { list-style: none; margin: 0; padding: 0 8px; }
    li.change {
      border: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.25));
      border-radius: 4px; margin: 8px; overflow: hidden;
    }
    .change-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; }
    .change-head .sel { cursor: default; }
    .change-head .action { opacity: 0.8; }
    .change-head .label { font-family: var(--vscode-editor-font-family, monospace); flex: 1; }
    .detail { padding: 0 10px 8px 34px; opacity: 0.75; }
    li.class-group summary {
      padding: 6px 10px; margin: 8px; cursor: pointer;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.25));
    }
    /* Flex on the summary itself would drop its disclosure triangle, so the row inside is. */
    li.class-group .group-head { display: inline-flex; align-items: baseline; gap: 8px; width: calc(100% - 2em); }
    li.class-group summary .action { opacity: 0.8; }
    li.class-group summary .label { font-family: var(--vscode-editor-font-family, monospace); }
    li.class-group summary .of { margin-left: auto; opacity: 0.7; }
    li.class-group ul.changes { padding-left: 16px; }${DIFF_LINES_CSS}
  </style>
</head>
<body>
  <header>
    <div class="title">${escapeHtml(plan.verb)} <code>${escapeHtml(plan.label)}</code></div>
    <div class="actions">
      <button id="apply">${escapeHtml(apply)}</button>
      <button id="cancel" class="secondary">Cancel</button>
    </div>
  </header>
${note}  <div class="summary">
    <span>${escapeHtml(summary)}</span>
    <details class="why">
      <summary>Why this change?</summary>
      <p>${escapeHtml(WHY_THIS_CHANGE)}</p>
    </details>
  </div>
  <ul class="changes">
${rows}
  </ul>
  <script nonce="${nonce}">${script}</script>
</body>
</html>`;
}
