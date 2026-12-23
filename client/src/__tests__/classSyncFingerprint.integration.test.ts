import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { GciLibrary } from '../gciLibrary';
import type { ActiveSession } from '../sessionManager';
import * as queries from '../browserQueries';
import { boundLimitExecutorAsync, executeFetchStringWithLimitAsync } from '../browserQueries';
import { fetchBlob, type LimitExecutor } from '../sync/syncTransport';
import {
  MANIFEST_BUILD_EXPR,
  SYNC_BLOB_KEY,
  SYNC_CHUNK_CHARS,
  maxResultBytesFor,
  prepareCode,
  releaseCode,
  syncClassBuildExpr,
} from '../sync/syncProtocol';
import { parseManifest } from '../sync/syncFraming';
import { ExportManager } from '../exportManager';
import { useIntegrationTest } from './useIntegrationTest';
import { testActiveSession } from './testActiveSession';

/**
 * The class mirror's change check against a real stone. The manifest gives each
 * class a fingerprint instead of an md5 of its whole file-out, so these check
 * that every kind of change to a class that changes its file-out also changes
 * its fingerprint, and that the mirror then has the change. A change the
 * fingerprint missed would leave the mirror stale with no error anywhere.
 */
describe('class mirror change check (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let transient: (callback: (other: unknown) => void) => void;

  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
      transient = testContext.withTransientSession;
    },
    { sessions: 2, allowedCommits: 1 },
  );

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const run = (code: string): string => queries.executeFetchString(session(), code);

  const PROBE = 'JasperFingerprintProbe';
  const SUPER = 'JasperFingerprintSuper';

  /** A modifiable class with a method on each side, so in-place changes are possible. */
  const makeProbe = (): void => {
    run(`| sup cls |
sup := Object subclass: '${SUPER}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals options: #(#modifiable).
cls := sup subclass: '${PROBE}' instVarNames: #(a) classVars: #(CV) classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals options: #(#modifiable).
cls compileMethod: 'foo ^1' dictionaries: System myUserProfile symbolList category: 'one' environmentId: 0.
cls class compileMethod: 'cfoo ^1' dictionaries: System myUserProfile symbolList category: 'cone' environmentId: 0.
'ok'`);
  };

  const fileOutHash = (): string =>
    run(`(UserGlobals at: #${PROBE}) fileOutClass md5sum printString`);

  const manifestOf = async (s: ActiveSession, exec: LimitExecutor = boundLimitExecutorAsync(s)) =>
    parseManifest(await fetchBlob(exec, 'manifest', MANIFEST_BUILD_EXPR));

  const manifestHash = async (className = PROBE): Promise<string | undefined> => {
    const manifest = await manifestOf(session());
    const userGlobals = manifest.dictionaries.find((d) => d.dictName === 'UserGlobals');
    return manifest.classes.find(
      (c) => c.dictIndex === userGlobals?.dictIndex && c.className === className,
    )?.hash;
  };

  const singleClassHash = async (className = PROBE, dictName = 'UserGlobals'): Promise<string> => {
    const payload = await fetchBlob(
      boundLimitExecutorAsync(session()),
      'class',
      syncClassBuildExpr(dictName, className),
    );
    return payload.slice(payload.indexOf('\t') + 1, payload.indexOf('\n'));
  };

  const cls = `(UserGlobals at: #${PROBE})`;
  const sl = 'System myUserProfile symbolList';
  const EM_DASH = '(String with: (Character codePoint: 8212))';

  describe('a change to a class that changes its file-out changes its hash', () => {
    it.each([
      [
        'adding an instance method',
        `${cls} compileMethod: 'bar ^2' dictionaries: ${sl} category: 'one' environmentId: 0`,
      ],
      [
        'adding a class method',
        `${cls} class compileMethod: 'cbar ^2' dictionaries: ${sl} category: 'cone' environmentId: 0`,
      ],
      [
        'editing a method',
        `${cls} compileMethod: 'foo ^42' dictionaries: ${sl} category: 'one' environmentId: 0`,
      ],
      [
        'moving a method to another category',
        `${cls} addCategory: 'two'; moveMethod: #foo toCategory: 'two'`,
      ],
      ['renaming a method category', `${cls} renameCategory: #one to: #renamed`],
      ['removing an instance method', `${cls} removeSelector: #foo`],
      ['removing a class method', `${cls} class removeSelector: #cfoo`],
      ['setting the class comment', `${cls} comment: 'a comment'`],
      ['a class comment with a non-ASCII character', `${cls} comment: 'em', ${EM_DASH}, 'dash'`],
      ['setting the class category', `${cls} category: 'Fingerprint-Tests'`],
      ['adding a class variable', `${cls} addClassVarName: 'CV2'`],
      ['removing a class variable', `${cls} removeClassVarName: #CV`],
      ['adding a class-side instance variable', `${cls} class addInstVarNames: #('civ')`],
      ['renaming its superclass', `(UserGlobals at: #${SUPER}) changeNameTo: #${SUPER}Renamed`],
      [
        'adding a pool dictionary',
        `| pool | pool := SymbolDictionary new. pool name: #JasperFingerprintPool.
UserGlobals at: #JasperFingerprintPool put: pool. ${cls} addSharedPool: pool`,
      ],
      [
        'putting the class in a dictionary earlier in the symbol list',
        `| other | other := SymbolDictionary new. other name: #JasperFingerprintFirst.
other at: #${PROBE} put: ${cls}. System myUserProfile insertDictionary: other at: 1`,
      ],
      ['adding an instance variable', `${cls} addInstVar: 'b'`],
      [
        'redefining the class with another instance variable',
        `(UserGlobals at: #${SUPER}) subclass: '${PROBE}' instVarNames: #(a b c) classVars: #(CV)
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #()`,
      ],
      [
        'redefining the class with an option',
        `(UserGlobals at: #${SUPER}) subclass: '${PROBE}' instVarNames: #(a) classVars: #(CV)
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #(#instancesInvariant)`,
      ],
    ])('%s', async (_, change) => {
      makeProbe();
      const before = { fileOut: fileOutHash(), hash: await manifestHash() };

      run(`${change}. 'ok'`);

      // The change must reach the file-out, or this case proves nothing.
      expect(fileOutHash()).not.toBe(before.fileOut);
      expect(await manifestHash()).not.toBe(before.hash);
    });

    it('renaming the pool a class uses', async () => {
      makeProbe();
      run(`| pool | pool := SymbolDictionary new. pool name: #JasperFingerprintPool.
UserGlobals at: #JasperFingerprintPool put: pool. ${cls} addSharedPool: pool. 'ok'`);
      const before = { fileOut: fileOutHash(), hash: await manifestHash() };

      run(`| pool | pool := UserGlobals removeKey: #JasperFingerprintPool.
UserGlobals at: #JasperFingerprintPoolRenamed put: pool. 'ok'`);

      expect(fileOutHash()).not.toBe(before.fileOut);
      expect(await manifestHash()).not.toBe(before.hash);
    });

    it('adding a trait with no methods', async (ctx) => {
      if (run(`(Class canUnderstand: #addTrait:) printString`) !== 'true') ctx.skip();
      makeProbe();
      const before = { fileOut: fileOutHash(), hash: await manifestHash() };

      run(`| trait | trait := Trait name: #JasperFingerprintTrait instVars: #() classVars: #()
  classInstVars: #() inDictionary: UserGlobals. ${cls} addTrait: trait. 'ok'`);

      expect(fileOutHash()).not.toBe(before.fileOut);
      expect(await manifestHash()).not.toBe(before.hash);
    });

    it('a class that writes its own file-out is hashed from that file-out', async () => {
      makeProbe();
      run(`${cls} class compileMethod: 'fileOutPreClassOn: aStream aStream nextPutAll: ''! first''; lf'
  dictionaries: ${sl} category: 'fileout' environmentId: 0. 'ok'`);
      const before = await manifestHash();
      expect(before).toMatch(/^F\d+$/);

      run(`${cls} class compileMethod: 'fileOutPreClassOn: aStream aStream nextPutAll: ''! second''; lf'
  dictionaries: ${sl} category: 'fileout' environmentId: 0. 'ok'`);

      expect(await manifestHash()).not.toBe(before);
    });
  });

  describe('a hash that must stay the same', () => {
    it('does not change when nothing does', async () => {
      makeProbe();
      expect(await manifestHash()).toBe(await manifestHash());
    });

    // A stone rebuilt or restored from the same extent can give an edited method the id the old
    // one had, so the hash has to come from the source, not the method object.
    it('does not change when a method is compiled again from the same source', async () => {
      makeProbe();
      const before = await manifestHash();

      run(
        `${cls} compileMethod: 'foo ^1' dictionaries: ${sl} category: 'one' environmentId: 0. 'ok'`,
      );

      expect(await manifestHash()).toBe(before);
    });

    it('is the same from a single-class update as from the manifest', async () => {
      makeProbe();
      run(`${cls} comment: 'em', ${EM_DASH}, 'dash'. 'ok'`);
      expect(await singleClassHash()).toBe(await manifestHash());
      expect(await singleClassHash('Object', 'Globals')).toBe(
        await manifestHashIn('Globals', 'Object'),
      );
    });

    it('is the same in another session that sees the same classes', () => {
      // A transient session lives only for its synchronous callback, so both manifests are
      // read in one blocking call each; this image's manifest fits in one chunk.
      const manifestNow = (s: ActiveSession) => {
        const resp = queries.executeFetchStringWithLimit(
          s,
          'manifest',
          prepareCode(MANIFEST_BUILD_EXPR, SYNC_CHUNK_CHARS),
          maxResultBytesFor(SYNC_CHUNK_CHARS),
        );
        const [, total] = resp.slice(0, resp.indexOf('\n')).split('\t');
        expect(Number(total)).toBeLessThanOrEqual(SYNC_CHUNK_CHARS);
        return parseManifest(resp.slice(resp.indexOf('\n') + 1));
      };
      const mine = manifestNow(session());
      let theirs: ReturnType<typeof manifestNow> | undefined;
      transient((other) => {
        theirs = manifestNow(testActiveSession(gci, other));
      });
      expect(mine.classes.length).toBeGreaterThan(100);
      expect(theirs?.classes).toEqual(mine.classes);
    });

    async function manifestHashIn(dictName: string, className: string) {
      const manifest = await manifestOf(session());
      const dict = manifest.dictionaries.find((d) => d.dictName === dictName);
      return manifest.classes.find(
        (c) => c.dictIndex === dict?.dictIndex && c.className === className,
      )?.hash;
    }
  });

  describe('the non-blocking fetch with a byte limit', () => {
    it('answers the same manifest as the blocking fetch', async () => {
      const blocking = await manifestOf(session(), (label, code, maxBytes) =>
        queries.executeFetchStringWithLimit(session(), label, code, maxBytes),
      );
      const nonBlocking = await manifestOf(session());
      expect(nonBlocking).toEqual(blocking);
    });

    it('answers a result exactly at its limit', async () => {
      await expect(
        executeFetchStringWithLimitAsync(session(), 'limit', `'0123456789'`, 10),
      ).resolves.toBe('0123456789');
    });

    it('refuses a result over its limit rather than cutting it short', async () => {
      await expect(
        executeFetchStringWithLimitAsync(session(), 'limit', `'0123456789A'`, 10),
      ).rejects.toThrow(/larger than its 10-byte limit/);
    });

    it('drops the payload a stopped transfer left behind when the next one starts', async () => {
      const exec = boundLimitExecutorAsync(session());
      const stored = () =>
        run(`(SessionTemps current includesKey: #'${SYNC_BLOB_KEY}') printString`);
      try {
        // Longer than one 10-character chunk, so it is kept for the chunks that would follow.
        const long = `'abcdefghij', 'klmnopqrst', 'uvwxyz'`;
        await exec('stopped:prepare', prepareCode(long, 10), maxResultBytesFor(10));
        expect(stored()).toBe('true');

        await exec('next:prepare', prepareCode(`'small'`, 10), maxResultBytesFor(10));

        expect(stored()).toBe('false');
      } finally {
        run(releaseCode());
      }
    });

    it('lets the extension host run while the stone works', async () => {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 10);
      try {
        await executeFetchStringWithLimitAsync(
          session(),
          'slow',
          `(Delay forMilliseconds: 300) wait. 'done'`,
          100,
        );
      } finally {
        clearInterval(timer);
      }
      // A blocking call lets no tick run until it returns; any tick shows it didn't block.
      expect(ticks).toBeGreaterThan(0);
    });
  });

  describe('the mirror after a sync', () => {
    let mirrorDir: string;
    let manager: ExportManager;

    beforeAll(async () => {
      mirrorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-fingerprint-mirror-'));
      manager = new ExportManager({ defaultMirrorDir: mirrorDir });
      await manager.exportSession(session(), true);
    }, 120_000);

    afterAll(() => {
      manager?.dispose();
      fs.rmSync(mirrorDir, { recursive: true, force: true });
    });

    const userGlobalsDir = (): string => {
      const root = manager.getSessionRoot(session())!;
      const dir = fs.readdirSync(root).find((d) => /^\d+-UserGlobals$/.test(d))!;
      return path.join(root, dir);
    };
    const probeFile = () => path.join(userGlobalsDir(), `${PROBE}.gs`);

    /** Every mirror file whose text contains `text`, as a search of the mirror folder would find. */
    const searchMirror = (text: string): string[] => {
      const found: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith('.gs') && fs.readFileSync(full, 'utf-8').includes(text)) {
            found.push(path.basename(full));
          }
        }
      };
      walk(manager.getSessionRoot(session())!);
      return found;
    };

    it('writes a new class and its method, so searching the mirror finds them', async () => {
      makeProbe();
      run(
        `${cls} compileMethod: 'jasperFingerprintFindMe ^#found' dictionaries: ${sl} category: 'one' environmentId: 0. 'ok'`,
      );

      await manager.refreshSession(session());

      expect(searchMirror(`subclass: '${PROBE}'`)).toEqual([`${PROBE}.gs`]);
      expect(searchMirror('jasperFingerprintFindMe')).toEqual([`${PROBE}.gs`]);
      // GemStone Search asks the stone, not the mirror; it finds the method too.
      expect(
        queries.implementorsOf(session(), 'jasperFingerprintFindMe').map((r) => r.className),
      ).toContain(PROBE);
    });

    it('rewrites a class whose method changed, and drops a removed method', async () => {
      makeProbe();
      await manager.refreshSession(session());
      expect(fs.readFileSync(probeFile(), 'utf-8')).toContain('foo ^1');

      run(
        `${cls} compileMethod: 'foo ^1234' dictionaries: ${sl} category: 'one' environmentId: 0. 'ok'`,
      );
      await manager.refreshSession(session());
      expect(fs.readFileSync(probeFile(), 'utf-8')).toContain('foo ^1234');

      run(`${cls} removeSelector: #foo. 'ok'`);
      await manager.refreshSession(session());
      expect(fs.readFileSync(probeFile(), 'utf-8')).not.toContain('foo ^1234');
    });

    it('deletes the file of a class that is removed', async () => {
      makeProbe();
      await manager.refreshSession(session());
      expect(fs.existsSync(probeFile())).toBe(true);

      run(`UserGlobals removeKey: #${PROBE}. 'ok'`);
      await manager.refreshSession(session());

      expect(fs.existsSync(probeFile())).toBe(false);
    });

    it('removes a class that an abort took away', async () => {
      makeProbe();
      await manager.refreshSession(session());
      expect(fs.existsSync(probeFile())).toBe(true);

      run(`System abortTransaction. 'ok'`);
      await manager.refreshSession(session());

      expect(fs.existsSync(probeFile())).toBe(false);
      expect(searchMirror(`subclass: '${PROBE}'`)).toEqual([]);
    });

    it('rewrites no file when nothing changed', async () => {
      await manager.refreshSession(session());
      const objectFile = path.join(
        manager.getSessionRoot(session())!,
        fs.readdirSync(manager.getSessionRoot(session())!).find((d) => /^\d+-Globals$/.test(d))!,
        'Object.gs',
      );
      const before = fs.statSync(objectFile).mtimeMs;

      await manager.refreshSession(session());

      expect(fs.statSync(objectFile).mtimeMs).toBe(before);
    });
  });
});
