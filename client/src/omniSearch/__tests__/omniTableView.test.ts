// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { loadOmniView, mountOmniView } from './omniViewHarness';

beforeAll(loadOmniView);

function tableRow(id: number, cells: string[]) {
  return { id, label: cells.join(' · '), cells, ranges: [], categoryId: 'classes' };
}

function table(title = 'Instances per class') {
  return {
    rows: [
      tableRow(0, ['Set', '1,200']),
      tableRow(1, ['Array', '']),
      tableRow(2, ['Bag', '30']),
      tableRow(3, ['Dictionary', '4']),
    ],
    shownCount: 4,
    truncations: [],
    pivot: true,
    pivotTitle: title,
    columns: ['Class', 'Instances'],
  };
}

const heading = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('#results .table-head .cell')].find((b) =>
    b.textContent.startsWith(name),
  )!;
const column = (i: number) =>
  [...document.querySelectorAll('#results .table-row')].map(
    (r) => r.querySelectorAll('.cell')[i].textContent,
  );

describe('a table in Assistant Results', () => {
  it('shows each row’s cells under the headings, in the order given', () => {
    const { view } = mountOmniView();

    view.renderResults(table());

    expect(
      [...document.querySelectorAll('#results .table-head .cell')].map((h) => h.textContent),
    ).toEqual(['Class', 'Instances']);
    expect(column(0)).toEqual(['Set', 'Array', 'Bag', 'Dictionary']);
    expect(view.rowCount()).toBe(4);
  });

  it('sorts numbers as numbers from a heading, and the other way on a second click', () => {
    const { view } = mountOmniView();
    view.renderResults(table());

    heading('Instances').click();
    const up = column(1);
    heading('Instances').click();

    expect(up).toEqual(['4', '30', '1,200', '']);
    expect(column(1)).toEqual(['1,200', '30', '4', '']);
    expect(heading('Instances').getAttribute('aria-sort')).toBe('descending');
  });

  it('sorts text by name, and keeps the sort when the rows come again', () => {
    const { view } = mountOmniView();
    view.renderResults(table());

    heading('Class').click();
    view.renderResults(table());

    expect(column(0)).toEqual(['Array', 'Bag', 'Dictionary', 'Set']);
  });

  it('opens the row double-clicked, wherever the sort put it', () => {
    const { view, posted } = mountOmniView();
    view.renderResults(table());
    heading('Class').click();

    document
      .querySelectorAll<HTMLElement>('#results .table-row')[0]
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(posted).toContainEqual({ command: 'activate', id: 1, side: false });
  });

  it('draws a list that is not a table as rows of labels again', () => {
    const { view } = mountOmniView();
    view.renderResults(table());

    view.renderResults({
      ...table(),
      columns: undefined,
      rows: [{ ...tableRow(0, []), label: 'Set', cells: undefined }],
    });

    expect(document.querySelector('#results.table')).toBeNull();
    expect(document.querySelector('#results .row .label')!.textContent).toBe('Set');
  });
});

describe('the divider between the list and the preview', () => {
  /** The share of the width the list asks for, in percent. */
  const flex = () => parseFloat(document.getElementById('results')!.style.flex.split(' ')[2]);
  const press = (key: string) =>
    document
      .getElementById('splitter')!
      .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  it('gives the list more or less room from the arrow keys, and resets on a double-click', () => {
    mountOmniView();

    press('ArrowRight');
    const wider = flex();
    document.getElementById('splitter')!.dispatchEvent(new MouseEvent('dblclick'));

    expect(wider).toBe(60);
    expect(flex()).toBe(55);
  });

  it('never squeezes either side away', () => {
    mountOmniView();

    for (let i = 0; i < 20; i++) press('ArrowLeft');

    expect(flex()).toBe(20);
  });
});
