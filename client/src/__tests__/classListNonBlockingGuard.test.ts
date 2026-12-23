// Loading every class name blocks VS Code until the stone answers, which on a large image is long
// enough to look hung. This check keeps the blocking load to the places still waiting their turn
// to move (docs/explanation/non-blocking-progress.md lists them), one call each. It counts calls
// only: matching the bare name would also count comments, imports and `typeof` references, so a
// function reference handed on uncalled (`.then(queries.getAllClassNames)`) would get past it.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const CLIENT_SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === '__mocks__' ? [] : sourceFiles(path);
    }
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
  });
}

// Forward slashes on every OS, so the paths below match on Windows too.
const rel = (path: string) => relative(CLIENT_SRC, path).split(sep).join('/');

const BLOCKING_LOAD = /\bgetAllClassNames\(/g;

// Each allowed file and how many blocking loads it holds, so a second one in the same file fails
// too.
const STILL_BLOCKING: Record<string, number> = {
  // Where the query is defined and wrapped.
  'queries/getAllClassNames.ts': 1,
  'browserQueries.ts': 1,
  // Hover, completion, Go to Definition and document symbols wait on faster non-blocking calls.
  // The hover and Go to Definition read completion's list; selectorProviders.ts holds the load
  // they fall back on when given none.
  'gemstoneCompletionProvider.ts': 1,
  'selectorProviders.ts': 1,
  'gemstoneSymbolProvider.ts': 1,
  // Moves with the MCP server's other queries.
  'mcpTools.ts': 1,
  // Omni Search has its own issue for this, #824.
  'omniSearch/omniSearchCommand.ts': 1,
};

describe('loading the class list', () => {
  it('never blocks VS Code in the Explorer or a class picker', () => {
    const blocking = Object.fromEntries(
      sourceFiles(CLIENT_SRC)
        .map((path) => [rel(path), readFileSync(path, 'utf8').match(BLOCKING_LOAD)?.length ?? 0])
        .filter(([, count]) => count !== 0),
    );

    expect(blocking).toEqual(STILL_BLOCKING);
  });
});
