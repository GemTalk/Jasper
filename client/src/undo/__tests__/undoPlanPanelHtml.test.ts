// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderUndoPlanHtml } from '../undoPlanPanelHtml';
import type { UndoPlan } from '../undoPlan';
import '../../webview/enterToApply.js';

beforeAll(() => {
  const source = fs.readFileSync(path.resolve(__dirname, '../undoPlanPanelView.js'), 'utf8');
  new Function(source)();
});

function api(): { wire: (doc: Document, vscode: { postMessage: (m: unknown) => void }) => void } {
  return (globalThis as unknown as { UndoPlanPanel: ReturnType<typeof api> }).UndoPlanPanel;
}

const plan: UndoPlan = {
  verb: 'Undo',
  label: 'Add class variable Registry to Shadowed (DictionaryB)',
  rows: [
    { id: 'a0', action: 'remove', target: 'Shadowed class >> #registry' },
    { id: 'a1', action: 'remove', target: 'Shadowed class >> #registry:' },
    { id: 'var', action: 'remove class variable', target: 'Shadowed  Registry' },
  ],
};

const html = (p: UndoPlan = plan): string =>
  renderUndoPlanHtml({ plan: p, nonce: 'n', script: '' });

function mount(p: UndoPlan = plan): { posted: unknown[] } {
  document.documentElement.innerHTML = html(p);
  const posted: unknown[] = [];
  api().wire(document, { postMessage: (m) => posted.push(m) });
  return { posted };
}

/**
 * The panel every undo now opens (#396 review). Its job is to say what the reversal will do
 * before it does it, in the same shape the refactoring undo already used -- so that "Undo" is one
 * experience rather than two.
 */
describe('renderUndoPlanHtml', () => {
  it('titles itself with the verb and the recorded label, dictionary and all', () => {
    expect(html()).toContain(
      'Undo <code>Add class variable Registry to Shadowed (DictionaryB)</code>',
    );
  });

  it('uses the entry\u2019s own verb, so a class edit still calls itself a Revert', () => {
    const out = html({ ...plan, verb: 'Revert' });
    expect(out).toContain('Revert <code>');
    expect(out).toContain('>Revert 3<');
  });

  it('lists every row with its action and target', () => {
    mount();
    const rows = Array.from(document.querySelectorAll('li.change'));
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelector('.action')?.textContent).toBe('remove');
    expect(rows[2].querySelector('.label')?.textContent).toBe('Shadowed  Registry');
  });

  it('shows the rows ticked and fixed, because a reversal applies whole', () => {
    // A tick the user could clear would be a lie: the local reversers have no partial mode.
    mount();
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input.sel'));
    expect(boxes).toHaveLength(3);
    expect(boxes.every((b) => b.checked && b.disabled)).toBe(true);
    expect(document.body.textContent).toContain('all applied together');
  });

  describe('a plan that spans classes', () => {
    const big: UndoPlan = {
      verb: 'Revert',
      label: 'Apply "Library"',
      rows: [
        { id: '2-m0', action: 'remove', target: 'Book >> #isbn', className: 'Book' },
        { id: '2-m1', action: 'remove', target: 'Book class >> #new', className: 'Book' },
        { id: '1-comment', action: 'restore comment', target: 'Book', className: 'Book' },
        { id: '1-m2', action: 'restore', target: 'Loan >> #due', className: 'Loan' },
        { id: '0-c0', action: 'remove', target: 'Book', className: 'Book', removesClass: true },
        { id: '0-c1', action: 'rebind earlier version', target: 'Loan', className: 'Loan' },
        { id: 'd', action: 'remove from the symbol list', target: 'Library' },
      ],
    };
    const heads = (): string[] =>
      Array.from(document.querySelectorAll('li.class-group summary')).map((s) =>
        (s.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );

    it('lists the rows under their classes, folded, the classes put back first', () => {
      mount(big);

      expect(heads()).toEqual(['Loan2 changes', 'remove Book and its 2 methods4 changes']);
      expect(
        Array.from(document.querySelectorAll('li.class-group details')).every(
          (d) => !d.hasAttribute('open'),
        ),
      ).toBe(true);
    });

    it('lists a removed class first among its own rows, and rows with no class last', () => {
      mount(big);

      const ids = Array.from(document.querySelectorAll('li.change')).map((li) =>
        li.getAttribute('data-id'),
      );
      expect(ids).toEqual(['1-m2', '0-c1', '0-c0', '2-m0', '2-m1', '1-comment', 'd']);
    });

    it('lists the classes alphabetically within those put back and those removed, a class with no methods named alone', () => {
      const row = (id: string, cls: string, removesClass?: true) => ({
        id,
        action: removesClass ? 'remove' : 'rebind earlier version',
        target: cls,
        className: cls,
        ...(removesClass ? { removesClass } : {}),
      });
      mount({
        ...big,
        rows: [
          row('0', 'Zone', true),
          row('1', 'Shelf'),
          row('2', 'Author', true),
          row('3', 'Loan'),
        ],
      });

      expect(heads().map((h) => h.replace(/\d+ changes?$/, ''))).toEqual([
        'Loan',
        'Shelf',
        'remove Author',
        'remove Zone',
      ]);
    });

    it('still counts every row on the button, the count the reversal runs', () => {
      expect(html(big)).toContain('>Revert 7<');
    });

    it('stays a flat list when every row is on one class', () => {
      mount({ ...plan, rows: plan.rows.map((r) => ({ ...r, className: 'Shadowed' })) });

      expect(document.querySelector('li.class-group')).toBeNull();
      expect(document.querySelectorAll('li.change')).toHaveLength(3);
    });
  });

  // Informational, true of every undo, and worth knowing once -- so a disclosure rather than a
  // banner. Boxed at the top of every single reversal it is noise sitting above the one thing
  // the reader opened the panel for.
  describe('the standing caveat about which change is on top', () => {
    it('is present, and says what it always said', () => {
      expect(html()).toContain('not necessarily');
      expect(html()).toContain('an action that cannot be reversed records nothing');
    });

    it('is collapsed behind a disclosure rather than shown as a banner', () => {
      mount();
      const why = document.querySelector('details.why') as HTMLDetailsElement;

      expect(why).not.toBeNull();
      expect(why.open).toBe(false);
      expect(why.querySelector('summary')?.textContent).toBe('Why this change?');
      // not in the warning box -- that is reserved for what THIS reversal costs
      expect(document.querySelector('.oos')).toBeNull();
    });

    it('keeps the warning box for a reversal that really costs something', () => {
      document.documentElement.innerHTML = html({
        ...plan,
        note: 'anything written since is left behind',
      });

      expect(document.querySelector('.oos')?.textContent).toBe(
        'anything written since is left behind',
      );
      // the caveat is still its own disclosure, not merged into the box
      expect(document.querySelector('.oos')?.textContent).not.toContain('not necessarily');
      expect(document.querySelector('details.why')).not.toBeNull();
    });
  });

  it('shows a note above the rows when the reversal costs something', () => {
    const out = html({ ...plan, note: 'anything written since is left behind' });
    expect(out).toContain('anything written since is left behind');
  });

  it('shows a detail line only for the rows that have one', () => {
    const out = html({
      ...plan,
      rows: [
        { id: 'a', action: 'restore', target: 'A >> #b', detail: 'back to its earlier source' },
      ],
    });
    expect(out).toContain('back to its earlier source');
    expect(html()).not.toContain('class="detail"');
  });

  describe('a plan with nothing left to reverse', () => {
    // Everything was put back by hand since. The panel still opens -- accepting spends the entry,
    // so it has to name it -- but it must not offer to "Undo 0" or claim changes it won't make.
    const empty: UndoPlan = { ...plan, rows: [] };

    it('says so, and offers to take the entry off the stack rather than to undo nothing', () => {
      mount(empty);

      expect(document.querySelectorAll('li.change')).toHaveLength(0);
      expect(document.getElementById('apply')?.textContent).toBe('Remove from Undo');
      expect(document.querySelector('.summary span')?.textContent).toContain('already as it was');
      expect(document.body.textContent).not.toContain('all applied together');
    });

    it('still answers apply, so accepting spends the entry', () => {
      const { posted } = mount(empty);

      (document.getElementById('apply') as HTMLButtonElement).click();

      expect(posted).toEqual([{ command: 'apply' }]);
    });
  });

  it("shows a row's diff, what goes marked removed and what comes back marked added", () => {
    const doc = new DOMParser().parseFromString(
      html({
        verb: 'Revert',
        label: 'Redefine class Account',
        rows: [
          {
            id: 'c0',
            action: 'rebind earlier version',
            target: 'Account (UserGlobals)',
            diff: { now: 'x\n  ivars: #(a b)', after: 'x\n  ivars: #(a)' },
          },
        ],
      }),
      'text/html',
    );
    expect(doc.querySelector('pre.diff .line.del')?.textContent).toBe('-  ivars: #(a b)');
    expect(doc.querySelector('pre.diff .line.add')?.textContent).toBe('+  ivars: #(a)');
  });

  it('escapes a label rather than letting it reach the DOM as markup', () => {
    const out = html({ ...plan, label: '<img src=x>' });
    expect(out).not.toContain('<img src=x>');
    expect(out).toContain('&lt;img src=x&gt;');
  });

  // The script must wire ITSELF in the webview: exporting `wire` is enough for a test that calls
  // it, and nothing else ever would -- so the panel rendered with dead buttons.
  it('wires itself when the webview api is present, without anyone calling wire', () => {
    const posted: unknown[] = [];
    document.documentElement.innerHTML = html();
    (globalThis as unknown as { acquireVsCodeApi: unknown }).acquireVsCodeApi = () => ({
      postMessage: (m: unknown) => posted.push(m),
    });
    try {
      const source = fs.readFileSync(path.resolve(__dirname, '../undoPlanPanelView.js'), 'utf8');
      new Function(source)();

      (document.getElementById('apply') as HTMLButtonElement).click();

      expect(posted).toEqual([{ command: 'apply' }]);
    } finally {
      delete (globalThis as unknown as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
    }
  });

  it('asks the host to apply, and to cancel', () => {
    const { posted } = mount();

    (document.getElementById('apply') as HTMLButtonElement).click();
    (document.getElementById('cancel') as HTMLButtonElement).click();

    expect(posted).toEqual([{ command: 'apply' }, { command: 'cancel' }]);
  });

  // The same Enter-to-Enter flow as the refactoring panels: whatever opened this panel, Enter
  // runs it, so a keyboard user is not stranded at the last step.
  describe('Enter applies', () => {
    // A real, deliberate Enter: the key goes down and comes back up. A release (or the panel
    // being open a moment) arms it -- a held Enter carried over from the step that opened it
    // never releases.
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
      mount();

      expect(document.activeElement).toBe(document.getElementById('apply'));
    });

    it('applies on Enter from the page', () => {
      const { posted } = mount();

      press(document.body);

      expect(posted).toEqual([{ command: 'apply' }]);
    });

    it('ignores an Enter the page has not seen released, so a held key cannot undo', () => {
      // Undo reverses a refactoring. Applying one because a key was held down through the step
      // before is exactly the kind of thing the preview panel exists to prevent (#396).
      const { posted } = mount();

      const e = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        repeat: true,
      });
      document.getElementById('apply')!.dispatchEvent(e);
      down(document.body);

      expect(e.defaultPrevented).toBe(true);
      expect(posted).toEqual([]);
    });

    it('leaves Enter alone on a button, so Cancel with focus stays Cancel', () => {
      const { posted } = mount();

      press(document.getElementById('cancel')!);

      expect(posted).toEqual([]);
    });

    it('leaves Enter alone on the disclosure, which toggles itself', () => {
      const { posted } = mount();

      press(document.querySelector('details.why summary')!);

      expect(posted).toEqual([]);
    });
  });
});

describe('every field a class or dictionary name reaches is escaped', () => {
  /**
   * A row's `target` is built from a class name, a selector and a dictionary name; its `detail`
   * from a source value; the note from whatever the planner had to say. GemStone allows a `<` in
   * a class name, and the panel renders into a webview. Only the label was proven escaped, so
   * dropping `escapeHtml` from the others stayed green.
   */
  const nasty = '<img src=x onerror=alert(1)>';

  it('escapes the action, the target and the detail', () => {
    const out = html({
      verb: 'Undo',
      label: 'x',
      rows: [{ id: 'r', action: nasty, target: nasty, detail: nasty }],
    });
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img');
  });

  it('escapes the note', () => {
    const out = html({ verb: 'Undo', label: 'x', note: nasty, rows: [] });
    expect(out).not.toContain('<img');
  });

  it('escapes the row id, which becomes an attribute value', () => {
    const out = html({
      verb: 'Undo',
      label: 'x',
      rows: [{ id: '" onmouseover="alert(1)', action: 'remove', target: 'T' }],
    });
    // The quote is what would close `data-id="`; escaped, the rest is inert text.
    expect(out).toContain('data-id="&quot; onmouseover=&quot;alert(1)"');
  });

  it('escapes the verb, which reaches both the heading and the button', () => {
    const out = html({ verb: nasty as 'Undo', label: 'x', rows: [] });
    expect(out).not.toContain('<img');
  });
});
