// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  PreviewCard,
  renderPreviewCard,
  renderPreviewPage,
  renderRenamePanelHtml,
} from '../renameInstVarPanelHtml';
import { RenameChange } from '../renameInstVarPreview';
import '../../webview/enterToApply.js';

// Evaluate renameInstVarPanel.js in jsdom so it registers the global
// RenameInstVarPanel, exactly as the webview does when it injects the file.
beforeAll(() => {
  const source = fs.readFileSync(path.resolve(__dirname, '../renameInstVarPanelView.js'), 'utf8');
  new Function(source)();
});

interface PanelApi {
  wire(
    doc: Document,
    vscode: { postMessage: (m: unknown) => void },
  ): {
    refresh: () => void;
    selectedIds: () => string[];
  };
}

function api(): PanelApi {
  return (globalThis as unknown as { RenameInstVarPanel: PanelApi }).RenameInstVarPanel;
}

const method = (over: Partial<RenameChange> = {}): RenameChange => ({
  id: '1',
  kind: 'methodRecompile',
  dictName: 'UserGlobals',
  className: 'Foo',
  isMeta: false,
  selector: 'bar',
  category: 'accessing',
  oldSource: 'bar\n\t^count',
  newSource: 'bar\n\t^tally',
  ...over,
});

const classDef: RenameChange = {
  id: '9',
  kind: 'classDefinitionEdit',
  dictName: 'UserGlobals',
  className: 'Foo',
  isMeta: false,
  selector: null,
  category: null,
  oldSource: "Object subclass: 'Foo' instVarNames: #( count )",
  newSource: "Object subclass: 'Foo' instVarNames: #( tally )",
};

function mount(changes: RenameChange[]): { vscode: { postMessage: ReturnType<typeof vi.fn> } } {
  const html = renderRenamePanelHtml({
    oldName: 'count',
    newName: 'tally',
    changes,
    nonce: 'test',
    script: '',
  });
  document.body.innerHTML = html.split(/<body[^>]*>/)[1].split('</body>')[0];
  const vscode = { postMessage: vi.fn() };
  api().wire(document, vscode);
  return { vscode };
}

describe('renderRenamePanelHtml', () => {
  it('renders one card per change, all checkboxes checked', () => {
    const html = renderRenamePanelHtml({
      oldName: 'count',
      newName: 'tally',
      changes: [method(), classDef],
      nonce: 'n',
      script: '',
    });

    const cards = html.match(/class="change"/g) ?? [];
    expect(cards).toHaveLength(2);
    expect(html).toContain('data-id="1"');
    expect(html).toContain('data-id="9"');
    expect(html.match(/class="sel" checked/g) ?? []).toHaveLength(2);
  });

  it('marks the class-definition edit as required — checked and disabled — while method recompiles stay deselectable', () => {
    const html = renderRenamePanelHtml({
      oldName: 'count',
      newName: 'tally',
      changes: [method(), classDef],
      nonce: 'n',
      script: '',
    });

    // exactly one disabled (required) checkbox — the class-definition card
    expect(html.match(/class="sel" checked disabled/g) ?? []).toHaveLength(1);
    // the method-recompile card stays plainly deselectable
    expect(html).toContain('class="sel" checked aria-label="Include');
  });

  it('collapses diffs by default and offers an expand-all toggle', () => {
    const html = renderRenamePanelHtml({
      oldName: 'count',
      newName: 'tally',
      changes: [method(), classDef],
      nonce: 'n',
      script: '',
    });

    expect(html.match(/class="diff hidden"/g) ?? []).toHaveLength(2);
    expect(html).toContain('id="toggleAll"');
    expect(html).toContain('Expand all');
  });

  it('shows the before/after diff lines for a change', () => {
    const html = renderRenamePanelHtml({
      oldName: 'count',
      newName: 'tally',
      changes: [method()],
      nonce: 'n',
      script: '',
    });

    expect(html).toContain('class="line del"');
    expect(html).toContain('class="line add"');
    expect(html).toContain('-\t^count');
    expect(html).toContain('+\t^tally');
  });

  it('escapes HTML in source so markup cannot break out', () => {
    const html = renderRenamePanelHtml({
      oldName: 'count',
      newName: 'tally',
      changes: [method({ newSource: 'bar\n\t^<script>' })],
      nonce: 'n',
      script: '',
    });

    expect(html).not.toContain('^<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('rename panel interactions', () => {
  it('starts with every change selected and the count reflecting that', () => {
    mount([method({ id: '1' }), method({ id: '2', selector: 'baz' }), classDef]);

    expect(document.getElementById('count')?.textContent).toBe('3');
    expect(document.getElementById('selcount')?.textContent).toBe('3');
  });

  it('renders the class-definition checkbox disabled so it cannot be deselected', () => {
    mount([method({ id: '1' }), classDef]);

    const defCb = document.querySelector('li.change[data-id="9"] .sel') as HTMLInputElement;
    const methodCb = document.querySelector('li.change[data-id="1"] .sel') as HTMLInputElement;

    expect(defCb.disabled).toBe(true);
    expect(defCb.checked).toBe(true);
    // a real click cannot toggle a disabled input, so it can never be deselected
    expect(methodCb.disabled).toBe(false);
  });

  it('drops a change from the count when unchecked', () => {
    mount([method({ id: '1' }), classDef]);

    const first = document.querySelector('li.change[data-id="1"] .sel') as HTMLInputElement;
    first.checked = false;
    first.dispatchEvent(new Event('change'));

    expect(document.getElementById('count')?.textContent).toBe('1');
    expect(document.querySelector('li.change[data-id="1"]')?.classList.contains('deselected')).toBe(
      true,
    );
  });

  it('applies only the still-checked change ids', () => {
    const { vscode } = mount([method({ id: '1' }), method({ id: '2', selector: 'baz' }), classDef]);

    const second = document.querySelector('li.change[data-id="2"] .sel') as HTMLInputElement;
    second.checked = false;
    second.dispatchEvent(new Event('change'));
    (document.getElementById('apply') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', ids: ['1', '9'] });
  });

  it('posts a cancel when Cancel is clicked', () => {
    const { vscode } = mount([method()]);

    (document.getElementById('cancel') as HTMLButtonElement).click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'cancel' });
  });

  it('disables Apply when nothing is selected', () => {
    mount([method({ id: '1' })]);

    const cb = document.querySelector('li.change[data-id="1"] .sel') as HTMLInputElement;
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));

    expect((document.getElementById('apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('starts with every diff collapsed for a scannable list', () => {
    mount([method({ id: '1' }), classDef]);

    document.querySelectorAll('li.change pre.diff').forEach((pre) => {
      expect(pre.classList.contains('hidden')).toBe(true);
    });
  });

  it('expands and collapses a diff when its header is clicked', () => {
    mount([method({ id: '1' })]);

    const head = document.querySelector('li.change[data-id="1"] .change-head') as HTMLElement;
    const pre = document.querySelector('li.change[data-id="1"] pre.diff') as HTMLElement;

    head.click();
    expect(pre.classList.contains('hidden')).toBe(false);
    head.click();
    expect(pre.classList.contains('hidden')).toBe(true);
  });

  it('does not expand the diff when the checkbox is clicked', () => {
    mount([method({ id: '1' })]);

    const cb = document.querySelector('li.change[data-id="1"] .sel') as HTMLInputElement;
    const pre = document.querySelector('li.change[data-id="1"] pre.diff') as HTMLElement;

    cb.click();

    expect(pre.classList.contains('hidden')).toBe(true);
  });

  it('expands all diffs then collapses them again via the header toggle', () => {
    mount([method({ id: '1' }), method({ id: '2', selector: 'baz' }), classDef]);

    const toggleAll = document.getElementById('toggleAll') as HTMLButtonElement;
    const hidden = () =>
      Array.from(document.querySelectorAll('li.change pre.diff')).filter((p) =>
        p.classList.contains('hidden'),
      ).length;

    expect(toggleAll.textContent).toBe('Expand all');
    toggleAll.click();
    expect(hidden()).toBe(0);
    expect(toggleAll.textContent).toBe('Collapse all');
    toggleAll.click();
    expect(hidden()).toBe(3);
    expect(toggleAll.textContent).toBe('Expand all');
  });

  it('a double-click on Apply posts exactly one apply and disables the button', () => {
    const { vscode } = mount([method({ id: '1' }), classDef]);
    const apply = document.getElementById('apply') as HTMLButtonElement;

    apply.click();
    apply.click();

    const applies = vscode.postMessage.mock.calls.filter(
      (c) => (c[0] as { command: string }).command === 'apply',
    );
    expect(applies).toHaveLength(1);
    expect(apply.disabled).toBe(true);
  });

  it('says Apply is running on the button from the click until the page is drawn again', () => {
    mount([method({ id: '1' }), classDef]);
    const apply = document.getElementById('apply') as HTMLButtonElement;
    const before = apply.textContent;

    apply.click();

    expect(before).toBe('Apply 2');
    expect(apply.textContent).toBe('Applying 2\u2026');
    expect(apply.getAttribute('aria-busy')).toBe('true');
  });

  it('names the change Apply is on, and counts them, while it runs', () => {
    mount([method({ id: '1' }), classDef]);
    const apply = document.getElementById('apply') as HTMLButtonElement;
    apply.click();

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { command: 'applying', step: 2, total: 2, name: 'Order>>total' },
      }),
    );

    expect(apply.textContent).toBe('Applying 2 of 2\u2026');
    expect(document.getElementById('applyingNow')!.textContent).toBe('Applying Order>>total');
  });

  it('a checkbox change while applying cannot re-enable Apply', () => {
    mount([method({ id: '1' }), method({ id: '2', selector: 'baz' })]);
    const apply = document.getElementById('apply') as HTMLButtonElement;
    apply.click();
    expect(apply.disabled).toBe(true);

    const cb = document.querySelector<HTMLInputElement>('li.change[data-id="2"] .sel')!;
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));

    expect(apply.disabled).toBe(true);
  });
});

describe('the preview page shared with other previews', () => {
  const card = {
    id: '4',
    label: 'Order>>total',
    badge: { text: 'changed' },
    note: 'rounds instead of cutting',
    oldSource: 'total\n\t^x',
    newSource: 'total\n\t^x rounded',
    required: false,
    openDiff: true,
    opens: true,
  };
  const mountPage = (cards: PreviewCard[] = [card], tickAll = false, reportTicks = false) => {
    const html = renderPreviewPage({
      pageTitle: 'Fix rounding',
      headingHtml: 'Fix rounding',
      cardsHtml: cards.map(renderPreviewCard).join('\n'),
      count: cards.length,
      nonce: 'test',
      script: '',
      tickAll,
      reportTicks,
    });
    document.body.innerHTML = html.split(/<body[^>]*>/)[1].split('</body>')[0];
    const vscode = { postMessage: vi.fn() };
    api().wire(document, vscode);
    return vscode;
  };

  it("shows a change's note, and its Open diff asks to open it without expanding the card", () => {
    const vscode = mountPage();

    document.querySelector<HTMLButtonElement>('.open-diff')!.click();

    expect(document.querySelector('.note')?.textContent).toBe('rounds instead of cutting');
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'openDiff', id: '4' });
    expect(document.querySelector('pre.diff')!.classList.contains('hidden')).toBe(true);
  });

  it('opens what a change is to from its name, without expanding the card', () => {
    const vscode = mountPage();

    document.querySelector<HTMLButtonElement>('.open-entity')!.click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'open', id: '4' });
    expect(document.querySelector('pre.diff')!.classList.contains('hidden')).toBe(true);
  });

  it('leaves a change already made out of Apply, with no tick box to put it back', () => {
    const vscode = mountPage([{ ...card, id: '2', done: true, openDiff: false }, card]);

    (document.getElementById('apply') as HTMLButtonElement).click();

    expect(document.querySelector('li.change[data-id="2"] .sel')).toBeNull();
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', ids: ['4'] });
  });

  it('offers no Cut, Copy and Paste menu, which a preview has nothing to use for', () => {
    const html = renderPreviewPage({
      pageTitle: 't',
      headingHtml: 't',
      cardsHtml: '',
      count: 0,
      nonce: 'n',
      script: '',
    });

    expect(html).toContain(`<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>`);
  });

  const many = (n: number): PreviewCard[] =>
    Array.from({ length: n }, (_, i) => ({ ...card, id: String(i), label: `Order>>m${i}` }));
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
  const offered = () => ['tickAll', 'untickAll'].filter((id) => !button(id).hidden);
  const tick = (id: string) =>
    (document.querySelector(`li.change[data-id="${id}"] .sel`) as HTMLInputElement).click();
  const apply = () => button('apply').click();

  it('offers only Untick all while every change is ticked', () => {
    mountPage(many(3), true);

    expect(offered()).toEqual(['untickAll']);
  });

  it('offers both Tick all and Untick all while some changes are ticked and some not', () => {
    mountPage(many(3), true);

    tick('0');

    expect(offered()).toEqual(['tickAll', 'untickAll']);
  });

  it('unticks every change at once, then offers only Tick all, with Apply off', () => {
    mountPage(many(40), true);

    button('untickAll').click();

    expect(document.querySelectorAll('li.change .sel:checked')).toHaveLength(0);
    expect(document.getElementById('selcount')!.textContent).toBe('0');
    expect(button('apply').disabled).toBe(true);
    expect(offered()).toEqual(['tickAll']);
  });

  it('applies only the few changes ticked again after unticking all', () => {
    const vscode = mountPage(many(40), true);
    button('untickAll').click();

    tick('3');
    tick('17');
    apply();

    expect(document.getElementById('count')!.textContent).toBe('2');
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', ids: ['3', '17'] });
  });

  it('ticks every change again from a mix, then offers only Untick all', () => {
    mountPage(many(3), true);
    tick('0');

    button('tickAll').click();

    expect(document.querySelectorAll('li.change .sel:checked')).toHaveLength(3);
    expect(offered()).toEqual(['untickAll']);
  });

  it('keeps a required change ticked when everything else is unticked, on any page that offers both', () => {
    const vscode = mountPage([{ ...card, id: 'r', required: true }, ...many(2)], true);

    button('untickAll').click();
    apply();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', ids: ['r'] });
    expect(offered()).toEqual(['tickAll']);
  });

  it('draws a change the user had unticked unticked, and counts only the ticked ones', () => {
    mountPage([{ ...card, id: '0', unticked: true }, ...many(3).slice(1)], true);

    expect(
      (document.querySelector('li.change[data-id="0"] .sel') as HTMLInputElement).checked,
    ).toBe(false);
    expect(document.getElementById('count')!.textContent).toBe('2');
    expect(offered()).toEqual(['tickAll', 'untickAll']);
  });

  it('tells the host which changes are unticked each time a tick changes', () => {
    const vscode = mountPage(many(3), true, true);

    tick('1');
    button('untickAll').click();

    expect(vscode.postMessage).toHaveBeenNthCalledWith(1, { command: 'ticks', ids: ['1'] });
    expect(vscode.postMessage).toHaveBeenNthCalledWith(2, {
      command: 'ticks',
      ids: ['0', '1', '2'],
    });
  });

  it('tells the host nothing about ticks on a page that does not ask', () => {
    const vscode = mountPage(many(3), true);

    tick('1');

    expect(vscode.postMessage).not.toHaveBeenCalled();
  });

  it('turns Tick all and Untick all off once Apply is pressed', () => {
    mountPage(many(3), true);
    tick('1');

    apply();

    expect(button('tickAll').disabled).toBe(true);
    expect(button('untickAll').disabled).toBe(true);
  });

  it('turns Cancel off once Apply is pressed, since the stone finishes the apply anyway', () => {
    const vscode = mountPage(many(3), true);

    apply();
    button('cancel').click();

    expect(button('cancel').disabled).toBe(true);
    expect(vscode.postMessage).not.toHaveBeenCalledWith({ command: 'cancel' });
  });

  it('moves the focus to the other button when the one pressed hides itself', () => {
    mountPage(many(3), true);

    button('untickAll').click();
    const afterUntick = document.activeElement;
    button('tickAll').click();

    expect(afterUntick).toBe(button('tickAll'));
    expect(document.activeElement).toBe(button('untickAll'));
  });

  it('offers no note, no hint, no Open diff and no Tick all on a refactoring preview', () => {
    mount([method(), method({ id: '2', selector: 'baz' })]);

    expect(document.getElementById('tickAll')).toBeNull();
    expect(document.getElementById('untickAll')).toBeNull();
    expect(document.querySelector('.note')).toBeNull();
    expect(document.querySelector('.hint')).toBeNull();
    expect(document.querySelector('.open-diff')).toBeNull();
    expect(document.querySelector('.open-entity')).toBeNull();
  });
});

describe('proposed changes listed under their classes', () => {
  const card = (id: string, group: string, over: Partial<PreviewCard> = {}): PreviewCard => ({
    id,
    group,
    label: `${group} ${id}`,
    oldSource: '',
    newSource: 'x',
    required: false,
    ...over,
  });
  // In the order they are applied: both definitions, then the methods.
  const changes = [card('0', 'Order'), card('1', 'Line'), card('2', 'Order'), card('3', 'Line')];
  const scrolled = vi.fn();

  function mountChanges(
    cards: PreviewCard[],
    over: Partial<Parameters<typeof renderPreviewPage>[0]> = {},
  ) {
    const html = renderPreviewPage({
      pageTitle: 't',
      headingHtml: 't',
      cardsHtml: cards.map(renderPreviewCard).join(''),
      count: cards.length,
      nonce: 'n',
      script: '',
      tickAll: true,
      reportTicks: true,
      groupable: { order: 'classes' },
      diagram: true,
      ...over,
    });
    document.body.innerHTML = html.slice(html.indexOf('<header>'), html.indexOf('<script'));
    Element.prototype.scrollIntoView = scrolled;
    scrolled.mockClear();
    const vscode = { postMessage: vi.fn() };
    api().wire(document, vscode);
    return vscode;
  }
  const order = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[data-order="${name}"]`)!.click();
  /** The list as read down the page, leaving out what is folded away. */
  const listed = () =>
    [...document.querySelectorAll('ul.changes > li:not(.folded)')].map(
      (li) => li.querySelector('.label, .class-name')!.textContent,
    );
  const heading = (name: string) =>
    [...document.querySelectorAll<HTMLLIElement>('li.class-group')].find(
      (li) => li.querySelector('.class-name')!.textContent === name,
    )!;
  const groupBox = (name: string) => heading(name).querySelector<HTMLInputElement>('.group-sel')!;

  it('lists classes first until By class is pressed, then each class folded, and tells the host', () => {
    const vscode = mountChanges(changes);
    const before = listed();

    order('byClass');
    const folded = listed();
    heading('Order').click();

    expect(before).toEqual(['Order 0', 'Line 1', 'Order 2', 'Line 3']);
    expect(folded).toEqual(['Order', 'Line']);
    expect(listed()).toEqual(['Order', 'Order 0', 'Order 2', 'Line']);
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'order', order: 'byClass' });
  });

  it('goes back to classes first with everything in its place', () => {
    mountChanges(changes, { groupable: { order: 'byClass' } });

    order('classes');

    expect(listed()).toEqual(['Order 0', 'Line 1', 'Order 2', 'Line 3']);
  });

  it('leaves out every change to a class from its heading, even folded', () => {
    const vscode = mountChanges(changes, { groupable: { order: 'byClass' } });

    groupBox('Order').click();
    document.getElementById('apply')!.click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'ticks', ids: ['0', '2'] });
    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', ids: ['1', '3'] });
  });

  it('shows a class as partly ticked when only some of its changes are', () => {
    mountChanges([card('0', 'Order', { unticked: true }), ...changes.slice(1)], {
      groupable: { order: 'byClass' },
    });

    expect(groupBox('Order').indeterminate).toBe(true);
    expect(heading('Order').querySelector('.of')!.textContent).toBe('2 changes, 1 ticked');
    expect([groupBox('Line').checked, groupBox('Line').indeterminate]).toEqual([true, false]);
  });

  it('offers no tick for a class whose changes are all applied', () => {
    mountChanges([card('0', 'Order', { done: true }), card('1', 'Line')], {
      groupable: { order: 'byClass' },
    });

    expect(groupBox('Order').disabled).toBe(true);
    expect(heading('Order').querySelector('.of')!.textContent).toBe('1 change, applied');
  });

  it('unfolds every class with Expand all, and folds them with Collapse all', () => {
    mountChanges(changes, { groupable: { order: 'byClass' } });
    const all = document.getElementById('toggleAll')!;

    all.click();
    const open = [listed().length, document.querySelectorAll('pre.diff:not(.hidden)').length];
    all.click();

    expect(open).toEqual([6, 4]);
    expect(listed()).toEqual(['Order', 'Line']);
  });

  it('brings a class asked for into view, unfolded', () => {
    mountChanges(changes, { groupable: { order: 'byClass' }, goTo: 'Line' });

    expect(listed()).toEqual(['Order', 'Line', 'Line 1', 'Line 3']);
    expect(scrolled.mock.contexts).toEqual([heading('Line')]);
  });

  describe('for changes that came in parts', () => {
    const inPart = (id: string, group: string, number: number, name: string) =>
      card(id, group, { part: { number, label: `Part ${number}: ${name}` } });
    // Applied classes first, so the second part's definition comes before the first's method.
    const parts = [
      inPart('0', 'Line', 2, 'lines'),
      inPart('1', 'Order', 1, 'orders'),
      inPart('2', 'Line', 1, 'orders'),
    ];

    it('lists each part folded, in the order of the parts, and tells the host', () => {
      const vscode = mountChanges(parts, { groupable: { order: 'classes', byPart: true } });

      order('byPart');
      const folded = listed();
      heading('Part 1: orders').click();

      expect(folded).toEqual(['Part 1: orders', 'Part 2: lines']);
      expect(listed()).toEqual(['Part 1: orders', 'Order 1', 'Line 2', 'Part 2: lines']);
      expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'order', order: 'byPart' });
    });

    it('leaves out a whole part from its heading', () => {
      const vscode = mountChanges(parts, { groupable: { order: 'byPart', byPart: true } });

      groupBox('Part 1: orders').click();
      document.getElementById('apply')!.click();

      expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'apply', ids: ['0'] });
    });

    it('unfolds the part a class asked for is in', () => {
      mountChanges(parts, { groupable: { order: 'byPart', byPart: true }, goTo: 'Order' });

      expect(listed()).toEqual(['Part 1: orders', 'Order 1', 'Line 2', 'Part 2: lines']);
    });

    it('names the list of parts after what each part does', () => {
      mountChanges(parts, { groupable: { order: 'classes', byPart: true } });

      expect(document.querySelector('[data-order="byPart"]')!.textContent).toBe('By functionality');
    });

    it('offers no list by part for changes that came at once', () => {
      mountChanges(changes);

      expect(document.querySelector('[data-order="byPart"]')).toBeNull();
    });
  });

  it('asks the host for the class diagram', () => {
    const vscode = mountChanges(changes);

    document.getElementById('diagram')!.click();

    expect(vscode.postMessage).toHaveBeenCalledWith({ command: 'diagram' });
  });

  it('offers the example only when asked to, and asks the host to open it', () => {
    const withExample = mountChanges(changes, { example: true });
    document.getElementById('example')!.click();
    const offered = withExample.postMessage;

    mountChanges(changes);

    expect(offered).toHaveBeenCalledWith({ command: 'example' });
    expect(document.getElementById('example')).toBeNull();
  });

  it('offers neither on a refactoring preview', () => {
    mount([method()]);

    expect(document.querySelector('[data-order]')).toBeNull();
    expect(document.getElementById('diagram')).toBeNull();
  });
});
