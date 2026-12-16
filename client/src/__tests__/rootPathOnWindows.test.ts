import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));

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

/**
 * The GemStone folder on a real Windows machine, through the real WSL: the
 * CI Windows legs provision a distro (setup-gemstone-in-windows), and nothing
 * here is mocked below `vscode`. The unit tests fake Windows on Linux, which
 * cannot show what Windows' own file system or wsl.exe do with these paths.
 *
 * VS Code's UNC allowlist is the one thing not reproduced: plain Node reaches
 * \\wsl$ freely. So a WSL folder for the login files is checked to be refused
 * before any file is touched, which holds with or without the allowlist.
 */
const onWindowsWithWsl = process.platform === 'win32' && getWslInfo().available;

const CLIENT_VERSION = '3.7.5';

function token(): vscode.CancellationToken {
  return new CancellationTokenSource().token as unknown as vscode.CancellationToken;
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

    describe('the files a login needs', () => {
      it('refuses a folder inside WSL before downloading anything', async () => {
        __setConfig('gemstone', 'rootPath', `\\\\wsl$\\${distro}${wslDir.replace(/\//g, '\\')}`);
        const manager = new VersionManager(new SysadminStorage());
        const download = vi.spyOn(
          manager as unknown as { downloadFile(): Promise<void> },
          'downloadFile',
        );

        const attempt = manager.downloadAndExtractClient(
          CLIENT_VERSION,
          { report: vi.fn() },
          token(),
        );

        await expect(attempt).rejects.toThrow(RootPathError);
        await expect(attempt).rejects.toThrow(/inside WSL/);
        expect(download).not.toHaveBeenCalled();
        expect(wslExistsSync(`\\\\wsl$\\${distro}${wslDir.replace(/\//g, '\\')}`)).toBe(false);
      });

      it('download into a Windows folder and are found there', async () => {
        const root = path.join(winDir, 'GemStone');
        __setConfig('gemstone', 'rootPath', root);
        const storage = new SysadminStorage();

        await new VersionManager(storage).downloadAndExtractClient(
          CLIENT_VERSION,
          { report: vi.fn() },
          token(),
        );

        const dll = storage.getClientGciPath(CLIENT_VERSION);
        expect(dll).toBe(
          path.join(
            root,
            `GemStone64BitClient${CLIENT_VERSION}-x86.Windows_NT`,
            'bin',
            `libgcits-${CLIENT_VERSION}-64.dll`,
          ),
        );
        expect(fs.statSync(dll!).size).toBeGreaterThan(0);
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
        const attempt = manager.downloadAndExtractClient(
          CLIENT_VERSION,
          { report: vi.fn() },
          token(),
        );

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
