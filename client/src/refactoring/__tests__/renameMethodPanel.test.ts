// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderMethodPanelHtml, renderMethodCards } from '../renameMethodPanelHtml';
import { MethodRenameChange } from '../renameMethodPreview';
import '../../webview/enterToApply.js';

beforeAll(() => {
  const source = fs.readFileSync(path.resolve(__dirname, '../renameMethodPanelView.js'), 'utf8');
  new Function(source)();
});

interface PanelApi {
  wire(
    doc: Document,
    vscode: { postMessage: (m: unknown) => void },
  ): {
    refresh: () => void;
    deselectedIds: () => string[];
    appendChanges: (html: string, done: boolean) => void;
    handleMessage: (m: unknown) => void;
  };
}
function api(): PanelApi {
  return (globalThis as unknown as { RenameMethodPanel: PanelApi }).RenameMethodPanel;
}

const change = (id: string, selector: string): MethodRenameChange => ({
  id,
  kind: 'methodRename',
  dictName: 'UserGlobals',
  className: 'Foo',
  isMeta: false,
  selector,
  newSelector: `${selector}X`,
  category: 'accessing',
  oldSource: `${selector}\n\t^1`,
  newSource: `${selector}X\n\t^1`,
});

function mount(changes: MethodRenameChange[], total: number, done: boolean) {
  const full = renderMethodPanelHtml({
    oldSelector: 'a',
    newSelector: 'b',
    total,
    changes,
    done,
    outOfScope: { implementors: 0, senders: 0, skipped: 0 },
    skippedMethods: [],
    nonce: 'test',
    script: '',
  });
  const m = full.match(/<body([^>]*)>([\s\S]*)<\/body>/)!;
  document.body.setAttribute('data-total', String(total));
  document.body.innerHTML = m[2];
  const vscode = { postMessage: vi.fn() };
  const handle = api().wire(document, vscode);
  return { handle, vscode };
}

describe('paginated rename-method panel', () => {
  it('starts with every change selected, counted against the total', () => {
    const { handle } = mount([change('1', 'a'), change('2', 'c')], 10, false);

    expect(handle.deselectedIds()).toEqual([]);
    expect(document.getElementById('count')?.textContent).toBe('10');
  });

  it('tracks deselected ids and lowers the selected count', () => {
    const { handle } = mount([change('1', 'a'), change('2', 'c')], 10, false);
    const cb = document.querySelector<HTMLInputElement>('li.change[data-id="2"] .sel')!;

    cb.checked = false;
    cb.dispatchEvent(new Event('change'));

    expect(handle.deselectedIds()).toEqual(['2']);
    expect(document.getElementById('count')?.textContent).toBe('9');
  });

  it('appends a fetched page and updates the loaded status', () => {
    const { handle } = mount([change('1', 'a')], 3, false);

    handle.appendChanges(renderMethodCards([change('2', 'c'), change('3', 'd')]), true);

    expect(document.querySelectorAll('li.change')).toHaveLength(3);
    expect(document.getElementById('pagerStatus')?.textContent).toBe('3 of 3 loaded');
    expect(document.getElementById('pager')?.classList.contains('hidden')).toBe(true);
  });

  it('asks the host for more pages', () => {
    const { vscode } = mount([change('1', 'a')], 5, false);

    (document.getElementById('more') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'loadMore' });
  });

  it('applies by reporting only the deselected ids', () => {
    const { vscode } = mount([change('1', 'a'), change('2', 'c')], 2, true);
    const cb = document.querySelector<HTMLInputElement>('li.change[data-id="1"] .sel')!;
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));

    (document.getElementById('apply') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', deselected: ['1'] });
  });

  it('omits an options key when the panel has no apply-option checkboxes', () => {
    const { vscode } = mount([change('1', 'a')], 1, true);

    (document.getElementById('apply') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', deselected: [] });
  });

  it('collects apply-option checkbox states into the apply message when present', () => {
    const { vscode } = mount([change('1', 'a')], 1, true);
    const fieldset = document.createElement('div');
    fieldset.innerHTML =
      '<input type="checkbox" class="apply-option" data-opt="migrateInstances" checked>' +
      '<input type="checkbox" class="apply-option" data-opt="removeOldFromHistory">';
    document.body.appendChild(fieldset);

    (document.getElementById('apply') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: 'apply',
      deselected: [],
      options: { migrateInstances: true, removeOldFromHistory: false },
    });
  });

  // This view script is shared by every paginated preview panel (rename-method,
  // move/push, extract/inline, change-signature, rename-class/class-var/temporary,
  // instVar-structure), so the guard below covers all of them.
  it('a double-click on Apply posts exactly one apply and disables the button', () => {
    const { vscode } = mount([change('1', 'a')], 1, true);
    const apply = document.getElementById('apply') as HTMLButtonElement;

    apply.click();
    apply.click();

    const applies = vscode.postMessage.mock.calls.filter(
      (c) => (c[0] as { command: string }).command === 'apply',
    );
    expect(applies).toHaveLength(1);
    expect(apply.disabled).toBe(true);
  });

  it('a checkbox change while applying cannot re-enable Apply', () => {
    const { handle } = mount([change('1', 'a'), change('2', 'c')], 2, true);
    const apply = document.getElementById('apply') as HTMLButtonElement;
    apply.click();
    expect(apply.disabled).toBe(true);

    // refresh() recomputes `disabled` from the selection — it must keep honouring `applying`.
    const cb = document.querySelector<HTMLInputElement>('li.change[data-id="2"] .sel')!;
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));
    handle.refresh();

    expect(apply.disabled).toBe(true);
  });

  it('an appended page while applying cannot re-enable Apply', () => {
    const { handle } = mount([change('1', 'a')], 3, false);
    const apply = document.getElementById('apply') as HTMLButtonElement;
    apply.click();

    handle.appendChanges(renderMethodCards([change('2', 'c')]), true);

    expect(apply.disabled).toBe(true);
  });

  it('busyDone re-enables Apply so a failed apply can be retried', () => {
    const { handle, vscode } = mount([change('1', 'a')], 1, true);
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

  // The editor's Enter opens the preview; the preview's Enter applies it. Without this the flow
  // stopped dead at the panel, which offers no other keyboard route to its primary action.
  describe('Enter applies, so a refactoring can be driven Enter-to-Enter', () => {
    // A real, deliberate Enter: the key goes down and comes back up. A release (or the panel
    // being open a moment) arms it -- a held Enter carried over from an earlier step never
    // releases.
    const release = (): void => {
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    };
    const down = (target: Element | Document): void => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    };
    const press = (target: Element | Document): void => {
      release();
      down(target);
    };

    it('focuses Apply when the panel opens, making it the default button', () => {
      // A webview opens with nothing focused, so the keydown handler never fires: the keystroke
      // goes to the editor chrome and Enter looks dead. Focusing Apply also makes Enter and Space
      // activate it natively -- the same thing the editor step gets by focusing its name field.
      mount([change('1', 'A')], 1, true);

      expect(document.activeElement).toBe(document.getElementById('apply'));
    });

    it('applies on Enter from the page', () => {
      const { vscode } = mount([change('1', 'A')], 1, true);

      press(document.body);

      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    it('applies on Enter from a change row’s checkbox, which does not use Enter itself', () => {
      const { vscode } = mount([change('1', 'A')], 1, true);

      press(document.querySelector('input[type="checkbox"]')!);

      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    it('ignores an Enter the page has not seen released, so a held key cannot apply', () => {
      // Apply is focused on open, so Enter activates it NATIVELY -- the document handler never
      // sees it, because it returns early for a BUTTON. A held Enter therefore auto-repeated
      // straight through the rename editor, the shadowing modal's default button, and into
      // Apply, applying a preview nobody had looked at (#396).
      const { vscode } = mount([change('1', 'A')], 1, true);

      const e = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        repeat: true,
      });
      document.getElementById('apply')!.dispatchEvent(e);

      expect(e.defaultPrevented).toBe(true);
      expect(vscode.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    it('ignores an unreleased Enter from the page too, not only from Apply', () => {
      const { vscode } = mount([change('1', 'A')], 1, true);

      down(document.body);

      expect(vscode.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    it('applies once the key has been released and pressed again', () => {
      const { vscode } = mount([change('1', 'A')], 1, true);

      down(document.body); // the tail of the held key: ignored
      release();
      down(document.body); // a new, deliberate press

      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    /**
     * The panel is built after a round trip to the stone, so the Enter that opened it was
     * released while there was no page to hear the keyup — and opening it with the mouse leaves
     * nothing to hear either. Waiting for a keyup therefore ate the first DELIBERATE press, and
     * the Enter-to-Enter flow needed two. A short idle arms it instead, which separates the two
     * cases by the only thing that actually differs: an auto-repeat cascade lands within tens of
     * milliseconds, a person reading a preview does not.
     */
    describe('a panel that never saw a keyup', () => {
      const advance = (ms: number): void => {
        vi.setSystemTime(new Date(Date.now() + ms));
      };

      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('still ignores an Enter arriving at once, which is what a held key does', () => {
        const { vscode } = mount([change('1', 'A')], 1, true);

        down(document.body);

        expect(vscode.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ command: 'apply' }),
        );
      });

      it('applies a press made after the panel has been open a moment', () => {
        const { vscode } = mount([change('1', 'A')], 1, true);

        advance(350);
        down(document.body);

        expect(vscode.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ command: 'apply' }),
        );
      });

      it('stops a held key activating Apply natively before that', () => {
        mount([change('1', 'A')], 1, true);

        const e = new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          repeat: true,
        });
        document.getElementById('apply')!.dispatchEvent(e);

        expect(e.defaultPrevented).toBe(true);
      });

      it('lets Enter activate Apply natively once it is armed', () => {
        mount([change('1', 'A')], 1, true);

        advance(350);
        const e = new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        });
        document.getElementById('apply')!.dispatchEvent(e);

        expect(e.defaultPrevented).toBe(false);
      });

      it('refuses a held key that outlasts the window, from the page', () => {
        // The gap in arming on a clock alone: the window opens whether or not the key came up,
        // so a key still down when it elapses auto-repeats into Apply. Raised in review.
        const { vscode } = mount([change('1', 'A')], 1, true);

        advance(350);
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
            repeat: true,
          }),
        );

        expect(vscode.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ command: 'apply' }),
        );
      });

      it('refuses a held key that outlasts the window, on Apply itself', () => {
        mount([change('1', 'A')], 1, true);

        advance(350);
        const e = new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          repeat: true,
        });
        document.getElementById('apply')!.dispatchEvent(e);

        expect(e.defaultPrevented).toBe(true);
      });

      it('refuses a repeat even once a keyup has armed it', () => {
        // Auto-repeat should never activate the primary action, whatever armed the panel.
        const { vscode } = mount([change('1', 'A')], 1, true);

        release();
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
            repeat: true,
          }),
        );

        expect(vscode.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ command: 'apply' }),
        );
      });

      it('arms on a keyup without waiting, when there is one to hear', () => {
        const { vscode } = mount([change('1', 'A')], 1, true);

        release();
        down(document.body);

        expect(vscode.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ command: 'apply' }),
        );
      });
    });

    it('leaves Enter alone on a button, so Cancel with focus stays Cancel', () => {
      const { vscode } = mount([change('1', 'A')], 1, true);

      press(document.getElementById('cancel')!);

      expect(vscode.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    it('replaces its handler rather than stacking one, so a re-wire cannot double-fire', () => {
      // The listener is on the DOCUMENT so Enter works from anywhere on the page, and a document
      // outlives a re-render. A stale handler would fire first, act on a detached button, and its
      // preventDefault would stop the live one.
      mount([change('1', 'A')], 1, true);
      const { vscode } = mount([change('1', 'A')], 1, true);

      press(document.body);

      expect(vscode.postMessage).toHaveBeenCalledTimes(1);
      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'apply' }),
      );
    });

    it('does nothing when Apply is disabled, so an in-flight apply is not repeated', () => {
      const { vscode } = mount([change('1', 'A')], 1, true);
      (document.getElementById('apply') as HTMLButtonElement).disabled = true;

      press(document.body);

      expect(vscode.postMessage).not.toHaveBeenCalled();
    });
  });
});

describe('Cancel while a refactoring applies', () => {
  it('is disabled while the apply runs, since the stone finishes it anyway', () => {
    const { vscode } = mount([change('1', 'a')], 1, true);
    const cancel = document.getElementById('cancel') as HTMLButtonElement;

    (document.getElementById('apply') as HTMLButtonElement).click();
    expect(cancel.disabled).toBe(true);

    cancel.click();
    const cancels = vscode.postMessage.mock.calls.filter(
      (c) => (c[0] as { command: string }).command === 'cancel',
    );
    expect(cancels).toHaveLength(0);
  });

  it('turns More and Load all off too, since a page load would be refused mid-apply', () => {
    mount([change('1', 'a')], 3, false);

    (document.getElementById('apply') as HTMLButtonElement).click();

    expect((document.getElementById('more') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('loadAll') as HTMLButtonElement).disabled).toBe(true);
  });

  it('comes back when a failed apply leaves the panel open', () => {
    const { handle } = mount([change('1', 'a')], 1, true);
    const cancel = document.getElementById('cancel') as HTMLButtonElement;
    (document.getElementById('apply') as HTMLButtonElement).click();

    handle.handleMessage({ command: 'busyDone' });

    expect(cancel.disabled).toBe(false);
  });
});

describe('Apply while a page loads', () => {
  const apply = (): HTMLButtonElement => document.getElementById('apply') as HTMLButtonElement;

  it('is off until the page More asked for arrives, since the apply would be refused', () => {
    const { handle } = mount([change('1', 'a')], 5, false);
    (document.getElementById('more') as HTMLButtonElement).click();
    expect(apply().disabled).toBe(true);

    handle.appendChanges(renderMethodCards([change('2', 'c')]), false);

    expect(apply().disabled).toBe(false);
  });

  it('stays off through Load all until its last page arrives', () => {
    const { handle } = mount([change('1', 'a')], 5, false);
    (document.getElementById('loadAll') as HTMLButtonElement).click();

    handle.appendChanges(renderMethodCards([change('2', 'c')]), false);
    expect(apply().disabled).toBe(true);
    expect((document.getElementById('more') as HTMLButtonElement).disabled).toBe(true);

    handle.appendChanges(renderMethodCards([change('3', 'd')]), true);
    expect(apply().disabled).toBe(false);
  });

  it('comes back when a page load fails', () => {
    const { handle } = mount([change('1', 'a')], 5, false);
    (document.getElementById('loadAll') as HTMLButtonElement).click();

    handle.handleMessage({ command: 'busyDone' });

    expect(apply().disabled).toBe(false);
  });
});
