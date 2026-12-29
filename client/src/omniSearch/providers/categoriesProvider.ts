/**
 * Class-categories provider: match the class-category names (Kernel-Objects, MyApp-Model, …) by
 * name. Building the corpus is a whole-image scan (`getAllClassCategoriesAsync`), so unlike the classes
 * provider this loads LAZILY — on the first search, not in prime() — and its category is
 * `explicitOnly`, so that first load happens only when the user scopes to Categories, never on a
 * plain picker open. Activating a hit selects the category's home dictionary, then selects + reveals
 * the category node and filters the classes pane to it (via the revealCategory handler →
 * `gemstone.explorer.revealCategory`) — a precise category reveal, not just landing in the dictionary.
 *
 * Staleness: the category set is derived from classes, so a class compile can introduce a brand-new
 * category. Both `reprime` (a session sync or an explicit refresh) and `applyChange` (a class
 * compile) just drop the lazy
 * cache, so the next Categories search re-scans — cheap, since the scan only reruns when that scope
 * is actually used again.
 */
import { ClassCategoryNameEntry } from '../../queries/getAllClassCategories';
import {
  CATEGORY_BY_ID,
  OmniConfig,
  OmniCorpusChange,
  OmniProvider,
  OmniResult,
  OmniCancel,
} from '../omniTypes';
import { rankAndLimit } from '../rank';

export function createCategoriesProvider(
  sessionId: number,
  loadEntries: (token?: OmniCancel) => ClassCategoryNameEntry[] | Promise<ClassCategoryNameEntry[]>,
): OmniProvider {
  let entries: readonly ClassCategoryNameEntry[] | null = null;
  // Counts the cache drops, so a load a drop raced is not cached.
  let drops = 0;
  const drop = (): void => {
    entries = null;
    drops++;
  };
  return {
    category: CATEGORY_BY_ID.categories,
    reprime() {
      drop(); // the next search re-scans the image
    },
    applyChange(change: OmniCorpusChange): boolean {
      // A new class can bring a new category; we can't know which cheaply, so just invalidate and let
      // the next Categories search reload. Return false: nothing visible changed *now* (the reload is
      // lazy), so the engine shouldn't redraw off this alone.
      if (change.kind === 'class') drop();
      return false;
    },
    async search(query: string, cfg: OmniConfig, token?: OmniCancel): Promise<OmniResult[]> {
      let list = entries;
      if (list === null) {
        // Lazy: pay the scan only when first used. A drop during it may have made it stale: answer
        // with it, but scan again next time.
        const before = drops;
        list = await loadEntries(token);
        if (drops === before) entries = list;
      }
      return rankAndLimit(
        query,
        list,
        cfg,
        (e) => e.category,
        (e, m) => ({
          categoryId: 'categories',
          label: e.category,
          description: e.dictName,
          score: m.score,
          ranges: m.ranges,
          action: {
            kind: 'revealCategory',
            sessionId,
            dictName: e.dictName,
            dictIndex: e.dictIndex,
            category: e.category,
          },
        }),
      );
    },
  };
}
