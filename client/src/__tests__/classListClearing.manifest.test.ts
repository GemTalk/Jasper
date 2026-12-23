import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Where extension.ts clears the class-name list the hover and Go to Definition read. These calls
 * sit inside `activate()`, which no unit test can run without standing up the whole extension,
 * so this reads the source instead.
 */
const source = fs.readFileSync(path.join(__dirname, '..', 'extension.ts'), 'utf-8');

/** The body of `const <name> = async (` up to the first line that closes it. */
function bodyOf(name: string): string {
  const start = source.indexOf(`const ${name} = async (`);
  expect(start, `${name} not found in extension.ts`).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf('\n  };\n', start));
}

describe('the class-name list after a Commit or Abort', () => {
  // The commit resyncs inline; the abort's resync sits inside refreshAroundExport, between the
  // step that reads the stone and the one that reads the export folder, which begins with
  // SystemBrowser.refresh.
  it.each([
    ['refreshAfterCommit', 'await resyncExportFolder('],
    ['refreshAfterViewReplaced', 'SystemBrowser.refresh('],
  ])('is cleared before the export folder resync, which can take seconds (%s)', (name, resync) => {
    const body = bodyOf(name);
    const cleared = body.indexOf('completionProvider.invalidateNames()');
    expect(cleared).toBeGreaterThan(-1);
    expect(body.indexOf(resync)).toBeGreaterThan(-1);
    expect(cleared).toBeLessThan(body.indexOf(resync));
  });
});

describe('the class-name list after an Explorer change to classes or dictionaries', () => {
  it('is cleared when a dictionary changes, a class is removed or moved, and a class is reshaped', () => {
    const start = source.indexOf('const explorer = registerGemStoneExplorer(');
    const call = source.slice(start, source.indexOf('\n  );\n', start));
    expect(call.match(/completionProvider\?\.invalidateNames\(\)/g)).toHaveLength(3);
  });
});
