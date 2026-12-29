// @vitest-environment node
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { JSDOM } from 'jsdom';

const SOURCE = fs.readFileSync(path.resolve(__dirname, '../hoverTip.js'), 'utf8');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page with the shared tooltip installed on its body, and two elements that carry tips. */
function page() {
  const dom = new JSDOM(
    `<body><button id="a" data-tip="Go to Array&gt;&gt;at:">a</button>` +
      `<button id="b" data-tip="Open the backups folder">b</button><span id="plain">x</span></body>`,
    { runScripts: 'outside-only' },
  );
  const win = dom.window as unknown as Window & { eval: (s: string) => void };
  win.eval(SOURCE);
  win.eval('GsHoverTip.install(document.body)');
  const doc = dom.window.document;
  const el = (id: string) => doc.getElementById(id)!;
  return {
    doc,
    el,
    hover: (target: Element) =>
      target.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true })),
    focus: (target: Element) =>
      target.dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })),
    key: (key: string) =>
      doc.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })),
    tip: () => doc.querySelector('[role="tooltip"]'),
    scroll: () => dom.window.dispatchEvent(new dom.window.Event('scroll')),
    resize: () => dom.window.dispatchEvent(new dom.window.Event('resize')),
    hide: () => win.eval('GsHoverTip.hide()'),
  };
}

describe('the shared hover tip', () => {
  it('shows an element’s data-tip a moment after the pointer stops on it, as plain text', async () => {
    const p = page();

    p.hover(p.el('a'));
    expect(p.tip()).toBeNull();
    await pause(250);

    expect(p.tip()?.textContent).toBe('Go to Array>>at:');
    expect(p.tip()?.children).toHaveLength(0);
  });

  it('drops the tip when the pointer moves to something without one', async () => {
    const p = page();
    p.hover(p.el('a'));
    await pause(250);

    p.hover(p.el('plain'));

    expect(p.tip()).toBeNull();
  });

  it('shows the tip at once on keyboard focus', () => {
    const p = page();

    p.focus(p.el('b'));

    expect(p.tip()?.textContent).toBe('Open the backups folder');
  });

  it('drops the tip on Escape, and when asked to', () => {
    const p = page();
    p.focus(p.el('a'));
    p.key('Escape');
    expect(p.tip()).toBeNull();

    p.focus(p.el('b'));
    p.hide();
    expect(p.tip()).toBeNull();
  });

  it('drops the tip when the element under it is redrawn away', async () => {
    const p = page();
    p.focus(p.el('a'));

    p.el('a').remove();
    await pause(0);

    expect(p.tip()).toBeNull();
  });

  it('drops the tip when the text it shows changes', async () => {
    const p = page();
    p.focus(p.el('a'));

    p.el('a').dataset.tip = 'Go to Set>>add:';
    await pause(0);

    expect(p.tip()).toBeNull();
  });

  it('drops the tip when the page scrolls or is resized, which would leave it pointing at nothing', () => {
    const p = page();
    p.focus(p.el('a'));
    p.scroll();
    expect(p.tip()).toBeNull();

    p.focus(p.el('b'));
    p.resize();
    expect(p.tip()).toBeNull();
  });

  it("draws the tip in VS Code's hover colours", () => {
    const p = page();
    p.focus(p.el('a'));
    const css = Array.from(p.doc.querySelectorAll('style'))
      .map((s) => s.textContent)
      .join('\n');

    expect(p.tip()?.className).toBe('gs-hover-tip');
    expect(css).toContain('var(--vscode-editorHoverWidget-background');
    expect(css).toContain('var(--vscode-editorHoverWidget-foreground');
  });
});

describe('who uses the shared hover tip', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', '..', rel), 'utf8');

  it.each([
    ['the Databases panel', 'manager/databasesPanel.ts', 'manager/databasesView.js'],
    ['the Actions & Navigation pane', 'explorerNavigationView.ts', 'explorerNavigationView.ts'],
  ])('%s loads it, and keeps no tooltip code of its own', (_name, host, script) => {
    expect(read(host)).toContain("readWebviewScript('hoverTip.js', 'webview')");
    expect(read(script)).not.toMatch(/function showTip|TIP_DELAY_MS/);
  });
});
