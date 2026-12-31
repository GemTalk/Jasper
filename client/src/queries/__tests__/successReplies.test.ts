import { describe, it, expect } from 'vitest';
import { deleteMethod } from '../deleteMethod';
import { deleteClass } from '../deleteClass';
import { removeDictionary } from '../removeDictionary';
import { moveClass } from '../moveClass';
import { recategorizeClass } from '../recategorizeClass';
import { checksNoReplyPasses, successReplyChecks } from './successReplyChecks';

/**
 * The client decides that a delete, move, recategorize or dictionary removal worked by reading the
 * start of the stone's reply, and those replies are written in the queries' own Smalltalk. The
 * checks are in the Explorer, the Assistant's proposals, File In, editing a class definition, the
 * MCP tools and Undo; a failure here names each one by file and line. Reword either side and a real
 * success reads as a failure: the user sees an error, Undo records nothing, views don't refresh. The
 * integration test beside this file checks the same thing against the replies a real stone sends.
 */

/** The query's Smalltalk, captured instead of run. */
const smalltalkOf = (run: (execute: (code: string) => string) => string): string => {
  let sent = '';
  run((code) => {
    sent = code;
    return '';
  });
  return sent;
};

/** The reply a success sends: the literal its last statement starts its answer with, then a name. */
const successReplyOf = (smalltalk: string): string => {
  const last = smalltalk.trim().split('\n').at(-1) ?? '';
  const literal = /'([^']+)' ,/.exec(last);
  if (!literal) throw new Error(`no success reply in: ${last}`);
  return `${literal[1]}Fixture`;
};

const QUERIES: Record<string, string> = {
  'deleting a method': successReplyOf(smalltalkOf((x) => deleteMethod(x, 'Fixture', false, 'm'))),
  'deleting a class': successReplyOf(smalltalkOf((x) => deleteClass(x, 1, 'Fixture'))),
  'removing a dictionary': successReplyOf(smalltalkOf((x) => removeDictionary(x, 1))),
  'moving a class': successReplyOf(smalltalkOf((x) => moveClass(x, 1, 2, 'Fixture'))),
  'recategorizing a class': successReplyOf(
    smalltalkOf((x) => recategorizeClass(x, 'Fixture', 'Cat')),
  ),
};

describe('the success replies the client reads', () => {
  const checks = successReplyChecks();

  // A check reworded past recognition ('Done:') drops out of the scan, and so out of every other
  // test here; these counts are what notice. When a check is added or removed on purpose, update them.
  it('finds every check the source is known to make, file by file', () => {
    const perFile: Record<string, number> = {};
    for (const c of checks) {
      const file = c.where.replace(/:\d+$/, '');
      perFile[file] = (perFile[file] ?? 0) + 1;
    }

    expect(perFile).toEqual({
      'assistant/proposalApply.ts': 6,
      'fileInManager.ts': 2,
      'gemstoneExplorer.ts': 5,
      'gemstoneFileSystemProvider.ts': 1,
      'mcpTools.ts': 3,
      'undo/recordClassMove.ts': 1,
      'undo/reverseClassCategoryEdit.ts': 1,
      'undo/reverseDictionaryEdit.ts': 1,
    });
  });

  it('has every check match the reply its query sends on success', () => {
    expect(checksNoReplyPasses(checks, Object.values(QUERIES))).toEqual([]);
  });

  it.each(Object.entries(QUERIES))('has some check read the reply to %s', (_query, reply) => {
    expect(checks.filter((c) => reply.startsWith(c.prefix)).length).toBeGreaterThan(0);
  });
});
