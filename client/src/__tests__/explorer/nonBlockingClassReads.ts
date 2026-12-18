import { vi } from 'vitest';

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
