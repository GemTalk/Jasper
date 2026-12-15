import { describe, it, expect } from 'vitest';
import { renderMethodCards } from '../renameMethodPanelHtml';
import { renderMoveCards } from '../moveMethodPanelHtml';
import { renderPushCards } from '../pushMethodPanelHtml';
import { renderPreviewCard } from '../renameInstVarPanelHtml';
import { KERNEL_TAG_TITLE } from '../kernelTag';

const change = (dictName: string | null) => ({
  id: '1',
  dictName,
  className: 'Object',
  isMeta: false,
  selector: 'printOn:',
  category: 'printing',
  oldSource: 'printOn: s\n\ts foo',
  newSource: 'printOn: s\n\ts bar',
});

const previews: Array<[string, (dictName: string | null) => string]> = [
  [
    'rename method',
    (d) => renderMethodCards([{ ...change(d), kind: 'methodRecompile', newSelector: null }]),
  ],
  ['move', (d) => renderMoveCards([{ ...change(d), kind: 'methodAdd' }])],
  ['push', (d) => renderPushCards([{ ...change(d), kind: 'methodAdd', warning: null }])],
  [
    'instance variable rename',
    (d) => renderPreviewCard({ ...change(d), label: 'Object>>printOn:', required: false }),
  ],
];

describe('the kernel tag on refactoring previews', () => {
  it.each(previews)('the %s preview tags a change to a class in Globals', (_name, render) => {
    const html = render('Globals');

    expect(html).toContain('class="badge kernel"');
    expect(html).toContain(KERNEL_TAG_TITLE);
  });

  it.each(previews)('the %s preview leaves other classes untagged', (_name, render) => {
    for (const dictName of ['UserGlobals', null]) {
      expect(render(dictName)).not.toContain('kernel');
    }
  });
});
