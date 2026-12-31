import { describe, it, expect, beforeAll, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import type { AddressInfo } from 'net';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('child_process', async () => {
  const real = await vi.importActual<typeof import('child_process')>('child_process');
  const { timed } = await import('./probe1197.js');
  return {
    ...real,
    execFileSync: timed('execFileSync', real.execFileSync),
    execSync: timed('execSync', real.execSync),
    spawnSync: timed('spawnSync', real.spawnSync),
  };
});
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));

const clientServer = vi.hoisted(() => ({ port: 0 }));

// Downloads go to a server in this process: GemTalk's real 27 MB client now and
// then takes over two minutes to reach a CI runner.
vi.mock('https', async () => {
  const realHttp = await vi.importActual<typeof import('http')>('http');
  return {
    get: (url: string, ...rest: unknown[]) =>
      (realHttp.get as (...args: unknown[]) => http.ClientRequest)(
        url.replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${clientServer.port}`),
        ...rest,
      ),
  };
});

import type * as vscode from 'vscode';
import { __setConfig, __resetConfig, CancellationTokenSource } from '../__mocks__/vscode';
import { RootPathError, SysadminStorage } from '../sysadminStorage';
import { VersionManager } from '../manager/versionManager';
import {
  getWslInfo,
  invalidateWslCache,
  WSL_DRIVE_ROOT_QUERY,
  wslDriveRoot,
  wslExecSync,
} from '../wslBridge';
import { wslExistsSync, wslReaddirSync, wslWriteFileSync } from '../wslFs';
import { markFnEnd, markFnStart } from './probe1197';
import { shellQuote } from '../shellQuote';

/**
 * The GemStone folder on a real Windows machine, through the real WSL: the
 * CI Windows legs provision a distro (setup-gemstone-in-windows), and only
 * `vscode` and GemTalk's download server are stand-ins. The unit tests fake
 * Windows on Linux, which cannot show what Windows' own file system or wsl.exe
 * do with these paths.
 *
 * VS Code's UNC allowlist is the one thing not reproduced: plain Node reaches
 * \\wsl$ freely. So a WSL folder for the login files is checked to be refused
 * before any file is touched, which holds with or without the allowlist.
 */
const onWindowsWithWsl = process.platform === 'win32' && getWslInfo().available;

function token(): vscode.CancellationToken {
  return new CancellationTokenSource().token as unknown as vscode.CancellationToken;
}

/** Serve a small client zip for `version`, laid out like GemTalk's, at the path GemTalk's is at. */
async function serveClient(version: string): Promise<void> {
  const name = `GemStone64BitClient${version}-x86.Windows_NT`;
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-client-'));
  onTestFinished(() => fs.rmSync(source, { recursive: true, force: true }));
  fs.mkdirSync(path.join(source, name, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(source, name, 'bin', `libgcits-${version}-64.dll`), 'a client DLL');
  // Windows' own tar, the one Jasper unpacks with; -a makes a zip from the name.
  execFileSync('tar', ['-a', '-cf', path.join(source, 'client.zip'), '-C', source, name]);
  const zip = fs.readFileSync(path.join(source, 'client.zip'));

  const server = http.createServer((req, res) => {
    const found = req.url === `/pub/GemStone64/${version}/${name}.zip`;
    res.writeHead(found ? 200 : 404, { 'content-length': found ? zip.length : 0 });
    res.end(found ? zip : undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  clientServer.port = (server.address() as AddressInfo).port;
}

/**
 * Throws unless `folder`, a path inside WSL written as sh reads it, is there. By exit code:
 * WSL now and then loses what a short command printed and still reports success (#1090).
 */
function expectWslFolder(folder: string): void {
  wslExecSync(`test -d ${folder}`);
}

describe.runIf(onWindowsWithWsl)(
  'the GemStone folder on Windows, against the real file system and WSL',
  () => {
    let distro: string;
    let wslHome: string;
    let winDir: string;
    let wslDir: string;

    beforeAll(() => {
      distro = getWslInfo().defaultDistro!;
      wslHome = getWslInfo().homeDir!;
    });

    beforeEach(() => {
      __resetConfig();
      winDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-root-'));
      wslDir = `/tmp/jasper-root-${process.pid}-${Date.now()}`;
    });

    afterEach(() => {
      execFileSync('icacls', [winDir, '/remove:d', '*S-1-1-0', '/T', '/C', '/Q']);
      fs.rmSync(winDir, { recursive: true, force: true });
      wslExecSync(`rm -rf '${wslDir}'`);
    });

    // Probe #1197: registered last, so this runs just before each test body and the afterEach just after it.
    beforeEach(markFnStart);
    afterEach(markFnEnd);

    // Each test that asks for a client names its own version: Jasper makes a second
    // request for a version wait on the first, so a stuck one would fail the rest.
    describe('the files a login needs', () => {
      it('refuses a folder inside WSL before downloading anything', async () => {
        __setConfig('gemstone', 'rootPath', `\\\\wsl$\\${distro}${wslDir.replace(/\//g, '\\')}`);
        const manager = new VersionManager(new SysadminStorage());
        const download = vi.spyOn(
          manager as unknown as { downloadFile(): Promise<void> },
          'downloadFile',
        );

        const attempt = manager.downloadAndExtractClient('3.7.2', { report: vi.fn() }, token());

        await expect(attempt).rejects.toThrow(RootPathError);
        await expect(attempt).rejects.toThrow(/inside WSL/);
        expect(download).not.toHaveBeenCalled();
        expect(wslExistsSync(`\\\\wsl$\\${distro}${wslDir.replace(/\//g, '\\')}`)).toBe(false);
      });

      it('download into a Windows folder and are found there', async () => {
        const version = '3.7.5';
        await serveClient(version);
        const root = path.join(winDir, 'GemStone');
        __setConfig('gemstone', 'rootPath', root);
        const storage = new SysadminStorage();

        await new VersionManager(storage).downloadAndExtractClient(
          version,
          { report: vi.fn() },
          token(),
        );

        const dll = storage.getClientGciPath(version);
        expect(dll).toBe(
          path.join(
            root,
            `GemStone64BitClient${version}-x86.Windows_NT`,
            'bin',
            `libgcits-${version}-64.dll`,
          ),
        );
        expect(fs.readFileSync(dll!, 'utf-8')).toBe('a client DLL');
        // The first tar run on a fresh Windows CI runner has taken 27 s; later ones, 20 ms.
      }, 120_000);

      it('read ~ as the Windows home', () => {
        __setConfig('gemstone', 'rootPath', '~/Documents/GemStone');

        expect(new SysadminStorage().getNativeRootPath()).toBe(
          os.homedir() + '/Documents/GemStone',
        );
      });

      it('refuses a folder Windows will not let Jasper write into, before downloading', async () => {
        // Denied by the folder's ACL, which fs.accessSync does not read on Windows.
        execFileSync('icacls', [winDir, '/deny', '*S-1-1-0:(OI)(CI)(W)']);
        __setConfig('gemstone', 'rootPath', winDir);
        const manager = new VersionManager(new SysadminStorage());
        const download = vi.spyOn(
          manager as unknown as { downloadFile(): Promise<void> },
          'downloadFile',
        );

        const started = Date.now();
        const attempt = manager.downloadAndExtractClient('3.7.6', { report: vi.fn() }, token());

        await expect(attempt).rejects.toThrow(RootPathError);
        await expect(attempt).rejects.toThrow(/gemstone\.rootPath/);
        expect(download).not.toHaveBeenCalled();
        expect(Date.now() - started).toBeLessThan(5_000);
      });
    });

    describe('every permission problem Windows or WSL can raise', () => {
      const denyWrites = (dir: string) =>
        execFileSync('icacls', [dir, '/deny', '*S-1-1-0:(OI)(CI)(W)']);

      it('a missing login-files folder whose parent Windows will not let Jasper write into', () => {
        denyWrites(winDir);
        __setConfig('gemstone', 'rootPath', path.join(winDir, 'GemStone'));

        expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(
          /no permission to create it/,
        );
      });

      it('a Windows databases folder whose ACL denies writes, seen through WSL', () => {
        denyWrites(winDir);
        __setConfig('gemstone', 'rootPath', winDir);

        expect(() => new SysadminStorage().ensureRootPath()).toThrow(RootPathError);
        expect(() => new SysadminStorage().ensureRootPath()).toThrow(/gemstone\.rootPath/);
      });

      it('a login-files folder on a drive that is not there, without hanging', () => {
        __setConfig('gemstone', 'rootPath', 'B:\\GemStone');

        expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(
          /the drive or a folder above it is not there/,
        );
      });

      it('a WSL databases folder that even root cannot write into', (ctx) => {
        // Immutable: the one way to refuse root inside WSL. Not every WSL file system has it.
        wslExecSync(`mkdir -p '${wslDir}'`);
        try {
          wslExecSync(`chattr +i '${wslDir}'`);
        } catch {
          ctx.skip();
        }
        try {
          __setConfig('gemstone', 'rootPath', `${wslDir}/GemStone`);
          expect(() => new SysadminStorage().ensureRootPath()).toThrow(RootPathError);
          __setConfig('gemstone', 'rootPath', wslDir);
          expect(() => new SysadminStorage().ensureRootPath()).toThrow(RootPathError);
        } finally {
          wslExecSync(`chattr -i '${wslDir}'`);
        }
      });
    });

    describe('databases and installed versions', () => {
      /** A database record as Jasper writes one, so the scan has something to find. */
      function addDatabase(storage: SysadminStorage): void {
        if (process.env.PROBE1197_ONECALL === '1') {
          const yaml = 'version: "3.7.5"\nstoneName: "probe"\nldiName: "probe-ldi"\nbaseExtent: "extent0.dbf"\n';
          const dir = `${storage.getWslRootPath()}/db-1`;
          wslExecSync(`mkdir -p '${dir}' && printf %s ${shellQuote(yaml)} > '${dir}/database.yaml'`);
          return;
        }
        const db = path.join(storage.getRootPath(), 'db-1');
        wslExecSync(`mkdir -p '${storage.getWslRootPath()}/db-1'`);
        wslWriteFileSync(
          path.join(db, 'database.yaml'),
          'version: "3.7.5"\nstoneName: "probe"\nldiName: "probe-ldi"\nbaseExtent: "extent0.dbf"\n',
        );
      }

      it('live in a WSL folder chosen from Windows, at its Linux path', () => {
        const unc = `\\\\wsl$\\${distro}${wslDir.replace(/\//g, '\\')}`;
        __setConfig('gemstone', 'rootPath', unc);
        const storage = new SysadminStorage();

        storage.ensureRootPath();
        addDatabase(storage);

        expect(storage.getWslRootPath()).toBe(wslDir);
        expectWslFolder(`'${wslDir}/locks'`);
        expect(storage.getDatabases().map((d) => d.config.stoneName)).toEqual(['probe']);
      });

      it('live in a Windows folder, reached from WSL through its drive mount', () => {
        __setConfig('gemstone', 'rootPath', winDir);
        const storage = new SysadminStorage();

        storage.ensureRootPath();
        addDatabase(storage);

        const drive = winDir[0].toLowerCase();
        expect(storage.getWslRootPath()).toBe(
          `/mnt/${drive}/${winDir.slice(3).replace(/\\/g, '/')}`,
        );
        // The same folder from both sides: WSL made it, Windows sees it.
        expect(fs.statSync(path.join(winDir, 'locks')).isDirectory()).toBe(true);
        expect(fs.existsSync(path.join(winDir, 'db-1', 'database.yaml'))).toBe(true);
        expect(storage.getDatabases().map((d) => d.config.stoneName)).toEqual(['probe']);
      });

      it('find a version installed in a Windows folder', () => {
        __setConfig('gemstone', 'rootPath', winDir);
        const storage = new SysadminStorage();
        storage.ensureRootPath();
        const product = `GemStone64Bit3.7.5${storage.getPlatformSuffix()}`;
        wslExecSync(`mkdir -p '${storage.getWslRootPath()}/${product}/bin'`);

        expect(storage.getGemstonePath('3.7.5')).toBeDefined();
        expect(storage.getWslGemstonePath('3.7.5')).toBe(`${storage.getWslRootPath()}/${product}`);
        expect(wslReaddirSync(storage.getRootPath())).toContain(product);
      });

      it('read ~ as the WSL home, while the login files read it as the Windows home', () => {
        __setConfig('gemstone', 'rootPath', '~/jasper-root-probe');
        const storage = new SysadminStorage();

        expect(storage.getWslRootPath()).toBe(`${wslHome}/jasper-root-probe`);
        expect(storage.getNativeRootPath()).toBe(os.homedir() + '/jasper-root-probe');
      });

      it('refuses a folder WSL cannot create, naming the setting', () => {
        // Under a file, so not even root inside WSL can create it.
        wslExecSync(`mkdir -p '${wslDir}' && touch '${wslDir}/afile'`);
        __setConfig('gemstone', 'rootPath', `${wslDir}/afile/GemStone`);

        expect(() => new SysadminStorage().ensureRootPath()).toThrow(RootPathError);
        expect(() => new SysadminStorage().ensureRootPath()).toThrow(/gemstone\.rootPath/);
      });

      it('look for a drive folder where WSL itself says it mounts drives', () => {
        // Asked directly too: the fallback is also /mnt/, so a query broken on its
        // way through wsl.exe would otherwise pass unseen.
        const answer = wslExecSync(WSL_DRIVE_ROOT_QUERY).trim();
        invalidateWslCache();

        expect(answer).toBe(`${wslDriveRoot()}c/`);
        expectWslFolder(`'${wslDriveRoot()}c'`);
      });

      it('live in a WSL folder given in its \\\\wsl.localhost form, at its Linux path', () => {
        const unc = `\\\\wsl.localhost\\${distro}${wslDir.replace(/\//g, '\\')}`;
        __setConfig('gemstone', 'rootPath', unc);
        const storage = new SysadminStorage();

        storage.ensureRootPath();

        expect(storage.getWslRootPath()).toBe(wslDir);
        expectWslFolder(`'${wslDir}/locks'`);
      });

      it('go in the default folder when the setting is empty, as do the login files', () => {
        __setConfig('gemstone', 'rootPath', '');
        const storage = new SysadminStorage();

        storage.ensureRootPath();
        storage.ensureNativeRootPath();

        expect(storage.getWslRootPath()).toBe(`${wslHome}/Documents/GemStone`);
        expectWslFolder('~/Documents/GemStone/locks');
        expect(fs.statSync(path.join(os.homedir(), 'Documents', 'GemStone')).isDirectory()).toBe(
          true,
        );
      });

      it("refuse a drive WSL cannot see, without making the folder on WSL's own disk", () => {
        __setConfig('gemstone', 'rootPath', 'B:\\GemStone');

        expect(() => new SysadminStorage().ensureRootPath()).toThrow(/cannot see drive B:/);
        // WSL's user on CI is root, which could otherwise make /mnt/b/GemStone.
        expect(wslExistsSync(`\\\\wsl$\\${distro}\\mnt\\b\\GemStone`)).toBe(false);
      });

      it('refuse a network share, which WSL cannot reach', () => {
        __setConfig('gemstone', 'rootPath', '\\\\localhost\\C$\\GemStone');

        expect(() => new SysadminStorage().ensureRootPath()).toThrow(/network share/);
      });
    });
  },
);
