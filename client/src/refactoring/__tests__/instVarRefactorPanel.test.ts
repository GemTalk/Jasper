// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderInstVarPanelHtml } from '../instVarRefactorPanelHtml';
import { InstVarChange, InstVarOutOfScope } from '../instVarRefactorPreview';
import '../../webview/enterToApply.js';

beforeAll(() => {
  const source = fs.readFileSync(path.resolve(__dirname, '../instVarRefactorPanelView.js'), 'utf8');
  new Function(source)();
});

interface PanelApi {
  wire(
    doc: Document,
    vscode: { postMessage: (m: unknown) => void },
  ): {
    appendChanges: (html: string, done: boolean) => void;
    handleMessage: (m: unknown) => void;
  };
}

const appended =
  '<li class="change" data-id="9"><div class="change-head"><span class="label">Sub</span>' +
  '<button class="toggle">▸</button></div><pre class="diff hidden">x</pre></li>';
function api(): PanelApi {
  return (globalThis as unknown as { InstVarRefactorPanel: PanelApi }).InstVarRefactorPanel;
}

const edit: InstVarChange = {
  id: '1',
  kind: 'classDefinitionEdit',
  dictName: 'UserGlobals',
  className: 'Foo',
  oldSource: 'a',
  newSource: 'b',
};

const oos: InstVarOutOfScope = {
  decline: null,
  willNotRecompile: [],
  actedOnClass: 'Foo',
  note: 'commit note',
  sessionHasUncommittedChanges: false,
};

function mount(done = true) {
  const full = renderInstVarPanelHtml({
    title: 'Add tally to Foo',
    total: 1,
    changes: [edit],
    done,
    outOfScope: oos,
    nonce: 'test',
    script: '',
  });
  const m = full.match(/<body([^>]*)>([\s\S]*)<\/body>/)!;
  document.body.setAttribute('data-total', '1');
  document.body.innerHTML = m[2];
  const vscode = { postMessage: vi.fn() };
  const handle = api().wire(document, vscode);
  return { handle, vscode };
}

describe('instance-variable refactor panel view', () => {
  it('apply keeps the class options (sends null) with both commit flags off by default', () => {
    const { vscode } = mount();
    (document.getElementById('apply') as HTMLButtonElement).click();
    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'apply',
      deselected: [],
      options: null,
      migrate: false,
      deleteHistory: false,
    });
  });

  it('apply reflects the migrate and delete-history checkboxes', () => {
    const { vscode } = mount();
    (document.getElementById('migrate') as HTMLInputElement).checked = true;
    (document.getElementById('deleteHistory') as HTMLInputElement).checked = true;
    (document.getElementById('apply') as HTMLButtonElement).click();
    const msg = vscode.postMessage.mock.calls[0][0] as {
      options: string[] | null;
      migrate: boolean;
      deleteHistory: boolean;
    };
    expect(msg.options).toBeNull();
    expect(msg.migrate).toBe(true);
    expect(msg.deleteHistory).toBe(true);
  });

  it('a double-click on Apply posts exactly one apply and disables the button', () => {
    const { vscode } = mount();
    const apply = document.getElementById('apply') as HTMLButtonElement;

    apply.click();
    apply.click();

    const applies = vscode.postMessage.mock.calls.filter(
      (c) => (c[0] as { command: string }).command === 'apply',
    );
    expect(applies).toHaveLength(1);
    expect(apply.disabled).toBe(true);
  });

  it('busyDone re-enables Apply so a declined commit can be retried', () => {
    const { handle, vscode } = mount();
    const apply = document.getElementById('apply') as HTMLButtonElement;
    apply.click();
    expect(apply.disabled).toBe(true);

    handle.handleMessage({ command: 'busyDone' });
    expect(apply.disabled).toBe(false);

    apply.click();

    const applies = vscode.postMessage.mock.calls.filter(
      (c) => (c[0] as { command: string }).command === 'apply',
    );
    expect(applies).toHaveLength(2);
  });

  it('shows an "Apply & Commit" hint when a committing option is checked', () => {
    mount();
    const apply = document.getElementById('apply') as HTMLButtonElement;
    expect(apply.textContent).toBe('Apply');
    const migrate = document.getElementById('migrate') as HTMLInputElement;
    migrate.checked = true;
    migrate.dispatchEvent(new Event('change'));
    expect(apply.textContent).toBe('Apply & Commit');
    expect(apply.classList.contains('commits')).toBe(true);
  });

  it('cancel posts a cancel message', () => {
    const { vscode } = mount();
    (document.getElementById('cancel') as HTMLButtonElement).click();
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'cancel' });
  });

  it('More requests another page', () => {
    const { vscode } = mount(false);
    (document.getElementById('more') as HTMLButtonElement).click();
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'loadMore' });
  });

  it('appendChanges adds rows and wires their diff toggle', () => {
    const { handle } = mount(false);
    handle.appendChanges(appended, true);
    expect(document.querySelectorAll('li.change').length).toBe(2);
  });

  it('Load all requests every remaining page and disables the pager while loading', () => {
    const { vscode } = mount(false);
    const loadAll = document.getElementById('loadAll') as HTMLButtonElement;

    loadAll.click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'loadAll' });
    expect(loadAll.disabled).toBe(true);
    expect((document.getElementById('more') as HTMLButtonElement).disabled).toBe(true);
  });

  it('busyDone re-enables the pager buttons after a load settles', () => {
    const { handle } = mount(false);
    const more = document.getElementById('more') as HTMLButtonElement;
    const loadAll = document.getElementById('loadAll') as HTMLButtonElement;
    more.click();
    expect(more.disabled).toBe(true);

    handle.handleMessage({ command: 'busyDone' });

    expect(more.disabled).toBe(false);
    expect(loadAll.disabled).toBe(false);
  });

  it('toggle-all expands then collapses every change', () => {
    const { handle } = mount(false);
    handle.appendChanges(appended, true);
    const toggleAll = document.getElementById('toggleAll') as HTMLButtonElement;

    toggleAll.click();
    expect(toggleAll.textContent).toBe('Collapse all');
    expect(document.querySelectorAll('li.change pre.diff.hidden').length).toBe(0);

    toggleAll.click();
    expect(toggleAll.textContent).toBe('Expand all');
    const diffs = document.querySelectorAll('li.change pre.diff');
    expect(document.querySelectorAll('li.change pre.diff.hidden').length).toBe(diffs.length);
  });

  it('clicking a change head toggles just that diff', () => {
    mount(false);
    const li = document.querySelector('li.change') as HTMLElement;
    const head = li.querySelector('.change-head') as HTMLElement;
    const pre = li.querySelector('pre.diff') as HTMLElement;
    const wasHidden = pre.classList.contains('hidden');

    head.click();

    expect(pre.classList.contains('hidden')).toBe(!wasHidden);
  });

  it('a failed apply raises the failure banner with its message and offers an abort', () => {
    const { handle } = mount();
    const banner = document.getElementById('failBanner') as HTMLElement;
    const abort = document.getElementById('abort') as HTMLButtonElement;

    handle.handleMessage({
      command: 'applyFailed',
      message: 'Failed: Sub: boom. 1 class was already versioned and remains in your transaction.',
      canAbort: true,
    });

    expect(banner.classList.contains('hidden')).toBe(false);
    expect((document.getElementById('failMsg') as HTMLElement).textContent).toContain(
      'already versioned',
    );
    expect(abort.classList.contains('hidden')).toBe(false);
  });

  it('keeps the abort button hidden when nothing is left to abort', () => {
    const { handle } = mount();

    handle.handleMessage({
      command: 'applyFailed',
      message: 'preview session expired',
      canAbort: false,
    });

    expect(
      (document.getElementById('failBanner') as HTMLElement).classList.contains('hidden'),
    ).toBe(false);
    expect(
      (document.getElementById('abort') as HTMLButtonElement).classList.contains('hidden'),
    ).toBe(true);
  });

  it('the abort button posts an abort and disables itself so it cannot fire twice', () => {
    const { handle, vscode } = mount();
    handle.handleMessage({ command: 'applyFailed', message: 'x', canAbort: true });
    const abort = document.getElementById('abort') as HTMLButtonElement;

    abort.click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'abort' });
    expect(abort.disabled).toBe(true);
  });

  it('a completed abort replaces the notice with a confirmation and drops the abort button', () => {
    const { handle } = mount();
    handle.handleMessage({ command: 'applyFailed', message: 'x', canAbort: true });

    handle.handleMessage({ command: 'aborted' });

    expect((document.getElementById('failMsg') as HTMLElement).textContent).toContain(
      'Transaction aborted',
    );
    expect(
      (document.getElementById('abort') as HTMLButtonElement).classList.contains('hidden'),
    ).toBe(true);
  });

  it('a failed abort explains it and re-enables the abort button for a retry', () => {
    const { handle } = mount();
    handle.handleMessage({ command: 'applyFailed', message: 'x', canAbort: true });
    const abort = document.getElementById('abort') as HTMLButtonElement;
    abort.click();

    handle.handleMessage({ command: 'abortFailed', message: 'gci down' });

    expect((document.getElementById('failMsg') as HTMLElement).textContent).toContain(
      'Abort failed: gci down',
    );
    expect(abort.disabled).toBe(false);
  });

  it('the close button dismisses the panel', () => {
    const { vscode } = mount();

    (document.getElementById('failClose') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'cancel' });
  });

  it('keeps Apply dead after a failure even if a stale busyDone arrives later', () => {
    const { handle } = mount(false);
    handle.handleMessage({ command: 'applyFailed', message: 'x', canAbort: true });
    const apply = document.getElementById('apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    handle.handleMessage({ command: 'busyDone' });

    expect(apply.disabled).toBe(true);
  });
});

describe('Cancel while an instance-variable refactoring applies', () => {
  it('is disabled while the apply runs', () => {
    mount();
    (document.getElementById('apply') as HTMLButtonElement).click();

    expect((document.getElementById('cancel') as HTMLButtonElement).disabled).toBe(true);
  });

  it('turns More and Load all off too, since a page load would be refused mid-apply', () => {
    mount(false);
    (document.getElementById('apply') as HTMLButtonElement).click();

    expect((document.getElementById('more') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('loadAll') as HTMLButtonElement).disabled).toBe(true);
  });

  it('comes back when the commit is declined', () => {
    const { handle } = mount();
    (document.getElementById('apply') as HTMLButtonElement).click();

    handle.handleMessage({ command: 'busyDone' });

    expect((document.getElementById('cancel') as HTMLButtonElement).disabled).toBe(false);
  });

  it('comes back under the failure banner, so the panel can still be closed', () => {
    const { handle } = mount();
    (document.getElementById('apply') as HTMLButtonElement).click();

    handle.handleMessage({ command: 'applyFailed', message: 'x', canAbort: true });

    expect((document.getElementById('cancel') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Apply while a page loads', () => {
  const apply = (): HTMLButtonElement => document.getElementById('apply') as HTMLButtonElement;

  it('is off until the page More asked for arrives, since the apply would be refused', () => {
    const { handle } = mount(false);
    (document.getElementById('more') as HTMLButtonElement).click();
    expect(apply().disabled).toBe(true);

    handle.appendChanges(appended, false);

    expect(apply().disabled).toBe(false);
  });

  it('stays off through Load all until its last page arrives', () => {
    const { handle } = mount(false);
    (document.getElementById('loadAll') as HTMLButtonElement).click();

    handle.appendChanges(appended, false);
    expect(apply().disabled).toBe(true);
    expect((document.getElementById('more') as HTMLButtonElement).disabled).toBe(true);

    handle.appendChanges(appended, true);
    expect(apply().disabled).toBe(false);
  });

  it('comes back when a page load fails', () => {
    const { handle } = mount(false);
    (document.getElementById('loadAll') as HTMLButtonElement).click();

    handle.handleMessage({ command: 'busyDone' });

    expect(apply().disabled).toBe(false);
  });
});
