// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderClassRedefinitionHtml, RevertState } from '../classRedefinitionPanelHtml';
import type { ClassRedefinition, MethodNotCopied } from '../../queries/redefineClass';

beforeAll(() => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '../classRedefinitionPanelView.js'),
    'utf8',
  );
  new Function(source)();
});

type Wire = (doc: Document, vscode: { postMessage: (m: unknown) => void }, win: Window) => void;
const wire = (): Wire =>
  (globalThis as unknown as { ClassRedefinitionPanel: { wire: Wire } }).ClassRedefinitionPanel.wire;

const fnoodle: MethodNotCopied = {
  className: 'DemoClient',
  isMeta: false,
  selector: 'fnoodle',
  offset: 13,
  reason: 'variable has already been declared',
  source: 'fnoodle\n  | fnoodle |\n  ^fnoodle + 1',
};

const redefinition: ClassRedefinition = {
  className: 'DemoClient',
  newVersion: true,
  oldDefinition:
    "Object subclass: 'DemoClient'\n  instVarNames: #( name)\n  inDictionary: UserGlobals",
  newDefinition:
    "Object subclass: 'DemoClient'\n  instVarNames: #( name fnoodle)\n  inDictionary: UserGlobals",
  reversionedSubclasses: [
    {
      slot: { dict: 3, className: 'DemoVipClient' },
      before: { bound: true, oop: '5', selectors: [] },
      stashKey: null,
    },
  ],
  notCopied: [fnoodle],
  notReversioned: [],
};

const render = (
  changes: Partial<ClassRedefinition> = {},
  revert: RevertState = { kind: 'available' },
): Document => {
  const html = renderClassRedefinitionHtml({
    redefinition: { ...redefinition, ...changes },
    revert,
    nonce: 'n',
    script: '',
  });
  return new DOMParser().parseFromString(html, 'text/html');
};

const lines = (doc: Document, selector: string): string[] =>
  Array.from(doc.querySelectorAll(`${selector} .line`)).map((l) => l.textContent ?? '');

describe('the page a class definition save opens when it left methods behind', () => {
  it('shows the definition change as a diff, the changed line removed and added', () => {
    const doc = render();
    expect(doc.querySelector('pre.diff .line.del')?.textContent).toBe('-  instVarNames: #( name)');
    expect(doc.querySelector('pre.diff .line.add')?.textContent).toBe(
      '+  instVarNames: #( name fnoodle)',
    );
  });

  it('marks where each method stopped compiling, under that line, with the error', () => {
    expect(lines(render(), 'pre.code')).toEqual([
      'fnoodle',
      '  | fnoodle |',
      '    ^ variable has already been declared',
      '  ^fnoodle + 1',
    ]);
  });

  it('lines the mark up under the error on a tab-indented line', () => {
    const tabbed = { ...fnoodle, offset: 12, source: 'fnoodle\n\t| fnoodle |\n\t^fnoodle + 1' };
    expect(lines(render({ notCopied: [tabbed] }), 'pre.code')[2]).toBe(
      '\t  ^ variable has already been declared',
    );
  });

  it('puts the error after the source when the compiler did not say where it stopped', () => {
    const doc = render({ notCopied: [{ ...fnoodle, offset: 0 }] });
    expect(lines(doc, 'pre.code').at(-1)).toBe('variable has already been declared');
    expect(doc.querySelectorAll('pre.code .error-mark')).toHaveLength(1);
  });

  it('names the method and its error in the card heading', () => {
    const doc = render();
    expect(doc.querySelector('.change-head .label')?.textContent).toBe('DemoClient>>fnoodle');
    expect(doc.querySelector('.badge.error')?.textContent).toBe(
      'variable has already been declared',
    );
  });

  it('lists the subclasses that were given new versions', () => {
    expect(render().querySelector('.chips')?.textContent).toContain('DemoVipClient');
  });

  it('offers Revert only when it can run, and otherwise says why', () => {
    expect(render().querySelector<HTMLButtonElement>('#revert')?.disabled).toBe(false);
    const doc = render({}, { kind: 'unavailable', why: 'Select session 2 to revert this save.' });
    expect(doc.querySelector<HTMLButtonElement>('#revert')?.disabled).toBe(true);
    expect(doc.getElementById('status')?.textContent).toBe('Select session 2 to revert this save.');
  });
});

describe('the page’s buttons', () => {
  const wired = (): { doc: Document; post: ReturnType<typeof vi.fn> } => {
    document.documentElement.innerHTML = render().documentElement.innerHTML;
    const post = vi.fn();
    wire()(document, { postMessage: post }, window);
    return { doc: document, post };
  };

  it('asks the host to revert, once, and disables Revert while it runs', () => {
    const { doc, post } = wired();
    const revert = doc.getElementById('revert') as HTMLButtonElement;
    revert.click();
    expect(post).toHaveBeenCalledWith({ command: 'revert' });
    expect(revert.disabled).toBe(true);
  });

  it('follows the host’s word on whether Revert can still run', () => {
    const { doc } = wired();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'revertState',
          available: false,
          status: 'A later change is on top of the undo stack; undo it first.',
        },
      }),
    );
    expect((doc.getElementById('revert') as HTMLButtonElement).disabled).toBe(true);
    expect(doc.getElementById('status')?.textContent).toBe(
      'A later change is on top of the undo stack; undo it first.',
    );
  });

  it('asks the host to close the page', () => {
    const { doc, post } = wired();
    (doc.getElementById('close') as HTMLButtonElement).click();
    expect(post).toHaveBeenCalledWith({ command: 'close' });
  });
});
