import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';

/**
 * The build that turns the vendored GLASS Regex into the shipped payload
 * (gs-src/regex/build/). The adapter applies every change with an expected count,
 * so a re-vendor that no longer fits a change stops the build; these tests check
 * that it does, and that the committed payload is what the build produces today.
 */
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const VENDOR = path.join(REPO, 'gs-src', 'regex', 'vendor', 'glass-regex');
const ADAPTER = path.join(REPO, 'gs-src', 'regex', 'build', 'adapt-glass-regex.js');
const CONVERTER = path.join(REPO, 'gs-src', 'refactoring', 'build', 'tonel-to-gs.js');
const CORE_PKG = 'Regex-Core.package';

interface VendorFiles {
  readdir(dir: string): string[];
  read(file: string): string;
  exists(file: string): boolean;
}
const { adapt: adaptInProcess, AdaptError } = createRequire(__filename)(ADAPTER) as {
  adapt(vendorDir: string, options: { files: VendorFiles; log: (line: string) => void }): unknown;
  AdaptError: new (message: string) => Error;
};

let scratch: string;
let ok: ReturnType<typeof adapt>;
let okStage: string;
beforeAll(() => {
  // On the Windows CI runners, os.tmpdir() is on C:, where writing new files stalls for
  // seconds under load; RUNNER_TEMP is on D:, which did not.
  scratch = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'regex-build-'));
  okStage = path.join(scratch, 'ok');
  ok = adapt(VENDOR, okStage);
});
afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

function adapt(vendorDir: string, stage: string) {
  return spawnSync(process.execPath, [ADAPTER, vendorDir, stage], { encoding: 'utf8' });
}

const vendorText = (relative: string) =>
  fs.readFileSync(path.join(VENDOR, CORE_PKG, relative), 'utf8');

/**
 * Runs the adapter on the vendored packages with some files of Regex-Core replaced or
 * added in memory, and returns the drift it stops on. Copying the tree to tamper with it
 * stalled for seconds on Windows CI. An added file must go in a folder that exists.
 */
function driftFrom(changes: Record<string, string>): Error {
  const changed = new Map(
    Object.entries(changes).map(([relative, text]) => [
      path.join(VENDOR, CORE_PKG, relative),
      text,
    ]),
  );
  const added = (dir: string) =>
    [...changed.keys()].filter((f) => path.dirname(f) === dir).map((f) => path.basename(f));
  const files: VendorFiles = {
    readdir: (dir) => [...new Set([...fs.readdirSync(dir), ...added(dir)])],
    read: (file) => changed.get(file) ?? fs.readFileSync(file, 'utf8'),
    exists: (file) => changed.has(file) || fs.existsSync(file),
  };
  try {
    adaptInProcess(VENDOR, { files, log: () => {} });
  } catch (e) {
    expect(e).toBeInstanceOf(AdaptError);
    return e as Error;
  }
  throw new Error('the adapter accepted the change');
}

describe('adapt-glass-regex.js', () => {
  it('adapts the vendored packages: 26 library classes and 2 test classes, all prefixed Gs', () => {
    expect(ok.status, ok.stderr).toBe(0);
    const core = fs.readdirSync(path.join(okStage, 'Regex-Core'));
    const tests = fs.readdirSync(path.join(okStage, 'Regex-Tests-Core'));
    expect(core).toHaveLength(26);
    expect(tests.sort()).toEqual(['GsRxMatcherTest.class.st', 'GsRxParserTest.class.st']);
    expect([...core, ...tests].every((f) => f.startsWith('Gs'))).toBe(true);
  });

  it('writes no extension of String or any other kernel class', () => {
    const all = fs.readdirSync(path.join(okStage, 'Regex-Core'));

    expect(all.some((f) => f.endsWith('.extension.st'))).toBe(false);
  });

  it("removes the :name: branch from the parser's atom", () => {
    const parser = fs.readFileSync(path.join(okStage, 'Regex-Core', 'GsRxParser.class.st'), 'utf8');
    const atom = parser.slice(parser.indexOf('GsRxParser >> atom ['));

    expect(atom.slice(0, atom.indexOf('\n]\n'))).not.toContain('messagePredicate');
  });

  it("keeps the library's documentation as written: comments still name RxParser", () => {
    const parser = fs.readFileSync(path.join(okStage, 'Regex-Core', 'GsRxParser.class.st'), 'utf8');

    expect(parser).toContain('(C) 1996, 1999 Vassili Bykov');
    expect(parser).toContain('RxParser');
  });

  it('stops the build when a port finds more sites than it expects', () => {
    const initialize = 'RxParser.class/class/initialize.st';

    expect(
      driftFrom({ [initialize]: vendorText(initialize) + '.\n\tCharacter escape' }).message,
    ).toContain('expected 1 site(s), found 2');
  });

  it('stops the build when upstream adds an extension method', () => {
    const added = path.join('String.extension', 'instance', 'asRegexNew.st');

    expect(driftFrom({ [added]: '*Regex-Core\nasRegexNew\n\t^self asRegex' }).message).toContain(
      'expected one extension (String, 12 methods)',
    );
  });

  it('stops the build when a library class is no longer a plain class', () => {
    const props = path.join('RxParser.class', 'properties.json');

    expect(
      driftFrom({ [props]: vendorText(props).replace('"normal"', '"variable"') }).message,
    ).toContain('RxParser: unsupported class type variable');
  });

  it('stops the command-line build with exit status 1 and says what drifted', () => {
    const empty = path.join(scratch, 'empty-vendor');
    fs.mkdirSync(path.join(empty, CORE_PKG), { recursive: true });
    fs.mkdirSync(path.join(empty, 'Regex-Tests-Core.package'), { recursive: true });

    const run = adapt(empty, path.join(scratch, 'empty-out'));

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('ERROR: expected one extension (String, 12 methods), found none');
  });

  it('makes word boundaries count _ as part of a word', () => {
    const matcher = fs.readFileSync(
      path.join(okStage, 'Regex-Core', 'GsRxMatcher.class.st'),
      'utf8',
    );

    expect(matcher).toContain('aCharacterOrNil isAlphaNumeric or: [aCharacterOrNil == $_]');
  });

  it('stops the build when the word-character test is no longer what it was', () => {
    const isWordChar = path.join('RxMatcher.class', 'instance', 'isWordChar..st');

    expect(
      driftFrom({
        [isWordChar]: vendorText(isWordChar).replace('isAlphaNumeric]', 'isLetter]'),
      }).message,
    ).toContain('isWordChar:');
  });

  it('stops the build when the :name: branch is no longer where it was', () => {
    const atom = path.join('RxParser.class', 'instance', 'atom.st');

    expect(
      driftFrom({
        [atom]: vendorText(atom).replace('lookahead = $: ifTrue: ', 'lookahead = $; ifTrue: '),
      }).message,
    ).toContain(':name: branch');
  });
});

describe('the committed payload', () => {
  // A changed source with a stale payload would ship the old behaviour while the
  // source reads as the new one.
  it('is what build-regex.sh produces from the current source', () => {
    expect(ok.status, ok.stderr).toBe(0);
    const out = path.join(scratch, 'fresh-out.gs');
    const convert = spawnSync(
      process.execPath,
      [
        CONVERTER,
        '--dict',
        'GsRegexLibrary',
        '--header',
        path.join(REPO, 'gs-src', 'regex', 'build', 'regex-provenance-header.gs'),
        '--out',
        out,
        path.join(okStage, 'Regex-Core'),
      ],
      { encoding: 'utf8' },
    );
    expect(convert.status, convert.stderr).toBe(0);

    expect(fs.readFileSync(out, 'utf8')).toBe(
      fs.readFileSync(path.join(REPO, 'resources', 'regex', 'regex-core.gs'), 'utf8'),
    );
  });
});
