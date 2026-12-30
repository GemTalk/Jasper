import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassSelectionReads(),
  getClassesWithCategory: vi.fn(() => []),
  getDictionaryNames: vi.fn(() => ['Globals']),
  getAllClassNames: vi.fn(() => []),
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassReads(),
  getDictionaryListingAsync: vi.fn((s: never, dict: number) =>
    import('./nonBlockingClassReads.js').then((m) => m.listingOfClassesWithCategory(s, dict)),
  ),
}));

import { ExplorerController } from '../../gemstoneExplorer';
import { getClassesWithCategory, getDictionaryNames, getAllClassNames } from '../../browserQueries';
import type { SessionManager, ActiveSession } from '../../sessionManager';

function makeController(): ExplorerController {
  const session = { id: 1 } as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.dictName = 'Globals';
  ctl.state.dictIndex = 1;
  return ctl;
}

const classesInDict = getClassesWithCategory as ReturnType<typeof vi.fn>;
const dictNames = getDictionaryNames as ReturnType<typeof vi.fn>;
const allClasses = getAllClassNames as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  classesInDict.mockReturnValue([]);
  dictNames.mockReturnValue(['Globals']);
  allClasses.mockReturnValue([]);
});

// Bug F: after a class is compiled, the explorer should reveal it — in the current
// dictionary when it lives there, otherwise it should JUMP to the dictionary the
// class was actually created in (e.g. a new class whose inDictionary: named a
// different dictionary than the selected one).
describe('onExternalClassCompiled reveals the compiled class in the right dictionary', () => {
  it('reveals in the current dictionary when the class lives there', async () => {
    const ctl = makeController();
    classesInDict.mockReturnValue([{ className: 'Foo', category: '' }]);
    const reveal = vi.spyOn(ctl as unknown as { revealClass: () => void }, 'revealClass');

    await ctl.onExternalClassCompiled(1, 'Foo');

    // With the listing just read, so the reveal doesn't read the dictionary a second time.
    expect(reveal).toHaveBeenCalledWith(
      'Globals',
      1,
      'Foo',
      expect.objectContaining({
        selectOwnCategory: false,
        listing: expect.objectContaining({ entries: [{ className: 'Foo', category: '' }] }),
      }),
    );
  });

  it('jumps to the dictionary the class was created in when it is not in the current one', async () => {
    const ctl = makeController();
    classesInDict.mockReturnValue([]); // not in the selected dictionary
    dictNames.mockReturnValue(['Globals', 'OtherDict']); // OtherDict → 1-based index 2
    const reveal = vi
      .spyOn(ctl as unknown as { revealClass: () => void }, 'revealClass')
      .mockImplementation(() => {});

    await ctl.onExternalClassCompiled(1, 'Foo', 'OtherDict');

    // Finding the other dictionary doesn't block, so the jump lands a moment later.
    await vi.waitFor(() =>
      expect(reveal).toHaveBeenCalledWith(
        'OtherDict',
        2,
        'Foo',
        expect.objectContaining({ selectOwnCategory: false }),
      ),
    );
  });

  it('does not reveal when the class cannot be resolved in any dictionary', async () => {
    const ctl = makeController();
    classesInDict.mockReturnValue([]);
    dictNames.mockReturnValue(['Globals']); // 'Nope' unresolved
    allClasses.mockReturnValue([]); // and no global match either
    const reveal = vi.spyOn(ctl as unknown as { revealClass: () => void }, 'revealClass');
    const titles = vi.spyOn(ctl as unknown as { syncTitles: () => void }, 'syncTitles');

    await ctl.onExternalClassCompiled(1, 'Foo', 'Nope');

    // The lookup has finished once the titles are put back.
    await vi.waitFor(() => expect(titles).toHaveBeenCalled());
    expect(reveal).not.toHaveBeenCalled();
  });
});
