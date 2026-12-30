import { vi } from 'vitest';
import type { DictionaryListing } from '../../queries/getDictionaryListing';

/**
 * Non-blocking class-list reads for a mocked `browserQueries`, answering whatever its blocking
 * `getAllClassNames` and `getDictionaryNames` mocks are set to answer, so a test keeps driving
 * both through the blocking mocks. Spread into the factory:
 * `...(await import('./nonBlockingClassReads.js')).nonBlockingClassReads()`.
 */
export function nonBlockingClassReads() {
  const mocked = () => import('../../browserQueries.js');
  return {
    getAllClassNamesAsync: vi.fn(async (s: never) => (await mocked()).getAllClassNames(s)),
    getClassNameEntriesForAsync: vi.fn(async (s: never, name: string) =>
      (await mocked()).getAllClassNames(s).filter((e) => e.className === name),
    ),
    getDictionaryNamesAsync: vi.fn(async (s: never) => (await mocked()).getDictionaryNames(s)),
  };
}

/**
 * A `getDictionaryListingAsync` mock answer listing what the blocking `getClassesWithCategory`
 * mock answers, with the row details given (none by default), so a refusal from that mock
 * refuses the whole listing, as the one real query would.
 */
export async function listingOfClassesWithCategory(
  session: never,
  dict: number,
  details: Partial<Omit<DictionaryListing, 'entries'>> = {},
): Promise<DictionaryListing> {
  const q = await import('../../browserQueries.js');
  return {
    entries: q.getClassesWithCategory(session, dict),
    definedIvarCounts: details.definedIvarCounts ?? new Map(),
    definedClassVarCounts: details.definedClassVarCounts ?? new Map(),
    classVersions: details.classVersions ?? new Map(),
  };
}

/**
 * Non-blocking reads of one class's methods and hierarchy for a mocked `browserQueries`,
 * answering whatever its blocking `getClassEnvironments` and `getClassHierarchy` mocks answer.
 * Spread into the factory as `nonBlockingClassReads` is.
 */
export function nonBlockingClassSelectionReads() {
  const mocked = () => import('../../browserQueries.js');
  return {
    getClassEnvironmentsAsync: vi.fn(
      async (s: never, dict: number, className: string, maxEnv: number) =>
        (await mocked()).getClassEnvironments(s, dict, className, maxEnv),
    ),
    getClassHierarchyAsync: vi.fn(async (s: never, className: string, dict?: number) =>
      (await mocked()).getClassHierarchy(s, className, dict),
    ),
  };
}
