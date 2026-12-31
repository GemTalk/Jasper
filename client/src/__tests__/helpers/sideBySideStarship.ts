/**
 * The Explorer on the Starship play class with the side-by-side method lists open, shared by the
 * suites for expanding a method in place and for the Source view beside the lists. One copy, so
 * the two describe the same class the same way.
 *
 * Each suite still mocks `browserQueries` itself: `vi.mock` only works in the test file.
 */
import { vi } from 'vitest';
import { ExplorerController, MethodItem } from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { EnvCategoryLine } from '../../browserQueries';

/** A Starship controller, the lists open unless `open` is false, with `openMethod` stubbed. */
export function starshipController(open = true) {
  const session = { id: 1, connection: {} } as unknown as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.className = 'Starship';
  ctl.state.dictIndex = 1;
  (ctl as unknown as { envLines: EnvCategoryLine[] }).envLines = [
    { isMeta: false, envId: 0, category: 'accessing', selectors: ['name'] },
    { isMeta: true, envId: 0, category: 'instance creation', selectors: ['new', 'named:'] },
  ];
  void ctl.setSideBySideOpen(open);
  const openMethod = vi.fn(async () => {});
  (ctl as unknown as { openMethod: typeof openMethod }).openMethod = openMethod;
  return { ctl, openMethod };
}

/** A method row of a side-by-side list; `inExplorer` makes it a row of the Methods pane. */
export function sideRow(
  isMeta: boolean,
  selector: string,
  category = 'instance creation',
  inExplorer = false,
): MethodItem {
  const item = new MethodItem(
    isMeta,
    { selector, category, overrideBits: 0, sessionBit: 0 },
    category,
  );
  item.inSideBySidePane = !inExplorer;
  return item;
}
