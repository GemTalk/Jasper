import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));
vi.mock('../wslBridge', () => ({
  isWindows: vi.fn(() => false),
  needsWsl: vi.fn(() => false),
  getWslInfo: () => ({ available: true, homeDir: '/home/ann', defaultDistro: 'Ubuntu' }),
  wslPathToWindows: (p: string) => `\\\\wsl$\\Ubuntu${p.replace(/\//g, '\\')}`,
  windowsPathToWsl: (p: string) => {
    const m = /^\\\\wsl(?:\$|\.localhost)\\[^\\]+(.*)$/i.exec(p);
    return m ? m[1].replace(/\\/g, '/') : p;
  },
  wslDriveRoot: vi.fn(() => '/mnt/'),
  wslExecSync: vi.fn(),
  wslSpawn: vi.fn(),
  requireWslInstalled: vi.fn(),
}));
vi.mock('child_process');

import * as vscode from 'vscode';
import { needsWsl, wslDriveRoot, wslExecSync } from '../wslBridge';
import { __setConfig, __resetConfig, CancellationTokenSource } from '../__mocks__/vscode';
import { RootPathError, SysadminStorage } from '../sysadminStorage';
import { showInstallOutcome, VersionManager } from '../manager/versionManager';
import { GemStoneVersion } from '../sysadminTypes';

type PrivateDownloadHost = { downloadFile(...args: unknown[]): Promise<void> };

const asRoot = process.getuid?.() === 0;
const posixIt = process.platform === 'win32' || asRoot ? it.skip : it;

let tmpDir: string;
const originalPlatform = process.platform;

function onWindows(): void {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  vi.mocked(needsWsl).mockReturnValue(true);
}

beforeEach(() => {
  __resetConfig();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-rootpath-'));
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  vi.mocked(needsWsl).mockReturnValue(false);
  vi.mocked(wslExecSync).mockReset();
  vi.mocked(wslDriveRoot).mockReturnValue('/mnt/');
  openUp(tmpDir);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Give back every permission a test took away, so the folder can be removed. */
function openUp(dir: string): void {
  fs.chmodSync(dir, 0o700);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) openUp(path.join(dir, entry.name));
  }
}

/** A folder nobody but root can write into. */
function readOnlyFolder(): string {
  const dir = path.join(tmpDir, 'readonly');
  fs.mkdirSync(dir, { mode: 0o555 });
  return dir;
}

describe('a GemStone folder Jasper cannot use, on every system', () => {
  posixIt('says gemstone.rootPath names a folder that cannot be created', () => {
    const root = path.join(readOnlyFolder(), 'GemStone');
    __setConfig('gemstone', 'rootPath', root);

    for (const ensure of [
      () => new SysadminStorage().ensureNativeRootPath(),
      () => new SysadminStorage().ensureRootPath(),
    ]) {
      expect(ensure).toThrow(RootPathError);
      expect(ensure).toThrow(/gemstone\.rootPath/);
      expect(ensure).toThrow(root);
      expect(ensure).toThrow(/no permission to create it/);
    }
  });

  posixIt('says gemstone.rootPath names a folder it cannot write into', () => {
    const root = readOnlyFolder();
    __setConfig('gemstone', 'rootPath', root);

    for (const ensure of [
      () => new SysadminStorage().ensureNativeRootPath(),
      () => new SysadminStorage().ensureRootPath(),
    ]) {
      expect(ensure).toThrow(RootPathError);
      expect(ensure).toThrow(/gemstone\.rootPath/);
      expect(ensure).toThrow(/no permission to write/);
    }
  });

  it('says gemstone.rootPath names a file, not a folder', () => {
    const root = path.join(tmpDir, 'afile');
    fs.writeFileSync(root, '');
    __setConfig('gemstone', 'rootPath', root);

    expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(/is a file, not a folder/);
    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/is a file, not a folder/);
  });

  it('refuses a relative path instead of guessing which folder it means', () => {
    const cwdBefore = fs.readdirSync(process.cwd());
    __setConfig('gemstone', 'rootPath', 'Documents/GemStone');

    expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(RootPathError);
    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/not a full path/);
    expect(fs.readdirSync(process.cwd())).toEqual(cwdBefore);
  });

  posixIt('installing a full version into a folder it cannot write names the setting', async () => {
    __setConfig('gemstone', 'rootPath', readOnlyFolder());
    const manager = new VersionManager(new SysadminStorage());
    const version = {
      version: '3.7.5',
      fileName: 'GemStone64Bit3.7.5-x86_64.Linux.zip',
      url: 'https://example.invalid/GemStone64Bit3.7.5-x86_64.Linux.zip',
    } as GemStoneVersion;

    await expect(
      manager.download(
        version,
        { report: vi.fn() },
        new CancellationTokenSource().token as unknown as vscode.CancellationToken,
      ),
    ).rejects.toThrow(/gemstone\.rootPath/);
  });

  it('offers to choose another folder when the folder is the problem', async () => {
    vi.mocked(vscode.window.showErrorMessage).mockResolvedValueOnce('Choose Folder…' as never);

    showInstallOutcome(
      new RootPathError('/opt/gs', 'permission denied'),
      'Downloading the files for GemStone 3.7.5 failed',
    );
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstone.chooseRootPath'),
    );
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('gemstone.rootPath'),
      'Choose Folder…',
    );
  });
});

describe('every permission problem that stops Jasper using the GemStone folder', () => {
  /** Both ways in: the login files' folder, and the databases and versions folder. */
  function bothRefuse(reason: RegExp): void {
    for (const ensure of [
      () => new SysadminStorage().ensureNativeRootPath(),
      () => new SysadminStorage().ensureRootPath(),
    ]) {
      expect(ensure).toThrow(RootPathError);
      expect(ensure).toThrow(/gemstone\.rootPath/);
      expect(ensure).toThrow(reason);
    }
  }

  posixIt('a folder that can be written to but not entered', () => {
    const root = path.join(tmpDir, 'GemStone');
    fs.mkdirSync(root, { mode: 0o666 });
    __setConfig('gemstone', 'rootPath', root);

    bothRefuse(/no permission to write into it/);
  });

  posixIt('a missing folder whose parent cannot be entered', () => {
    const parent = path.join(tmpDir, 'closed');
    fs.mkdirSync(parent, { mode: 0o600 });
    __setConfig('gemstone', 'rootPath', path.join(parent, 'GemStone'));

    bothRefuse(/no permission to create it/);
  });

  posixIt('a locks folder inside it that cannot be written to', () => {
    const root = path.join(tmpDir, 'GemStone');
    fs.mkdirSync(path.join(root, 'locks'), { recursive: true });
    fs.chmodSync(path.join(root, 'locks'), 0o555);
    __setConfig('gemstone', 'rootPath', root);

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(
      `${path.join(root, 'locks')}, set in gemstone.rootPath: you have no permission to write into it`,
    );
  });

  it('a path that runs through a file', () => {
    const file = path.join(tmpDir, 'afile');
    fs.writeFileSync(file, '');
    __setConfig('gemstone', 'rootPath', path.join(file, 'GemStone'));

    bothRefuse(/part of the path is a file, not a folder/);
  });

  posixIt('a link to a folder that is not there', () => {
    const link = path.join(tmpDir, 'GemStone');
    fs.symlinkSync(path.join(tmpDir, 'gone'), link);
    __setConfig('gemstone', 'rootPath', link);

    bothRefuse(/a link to a folder that isn't there/);
  });

  posixIt('a link to a folder that cannot be written to', () => {
    const link = path.join(tmpDir, 'GemStone');
    fs.symlinkSync(readOnlyFolder(), link);
    __setConfig('gemstone', 'rootPath', link);

    bothRefuse(/no permission to write into it/);
  });

  posixIt('accepts a link to a folder it can write into', () => {
    const target = path.join(tmpDir, 'real');
    fs.mkdirSync(target);
    const link = path.join(tmpDir, 'GemStone');
    fs.symlinkSync(target, link);
    __setConfig('gemstone', 'rootPath', link);

    new SysadminStorage().ensureNativeRootPath();
    new SysadminStorage().ensureRootPath();

    expect(fs.readdirSync(target)).toEqual(['locks']);
  });

  posixIt('accepts a folder it can write into but not list, leaving no trace of the check', () => {
    const root = path.join(tmpDir, 'GemStone');
    fs.mkdirSync(path.join(root, 'locks'), { recursive: true });
    fs.chmodSync(root, 0o333);
    __setConfig('gemstone', 'rootPath', root);

    new SysadminStorage().ensureNativeRootPath();
    new SysadminStorage().ensureRootPath();

    fs.chmodSync(root, 0o700);
    expect(fs.readdirSync(root)).toEqual(['locks']);
  });

  // macOS has no /proc, and no path that both loops Node and fails this way.
  it.runIf(process.platform !== 'darwin')(
    'a drive or folder above it that cannot exist, without hanging',
    () => {
      // An unassigned Windows drive; on Linux, /proc, where Node's own recursive
      // mkdir loops forever.
      const root = process.platform === 'win32' ? 'B:\\GemStone' : '/proc/jasper-missing/GemStone';
      __setConfig('gemstone', 'rootPath', root);

      bothRefuse(/the drive or a folder above it is not there/);
    },
  );
});

describe('the GemStone folder on Windows', () => {
  it('refuses a WSL folder for the login files before downloading anything', async () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl$\\Ubuntu\\home\\ann\\GemStone');
    const manager = new VersionManager(new SysadminStorage());
    const download = vi
      .spyOn(manager as unknown as PrivateDownloadHost, 'downloadFile')
      .mockResolvedValue(undefined);

    const attempt = manager.downloadAndExtractClient(
      '3.7.5',
      { report: vi.fn() },
      new CancellationTokenSource().token as unknown as vscode.CancellationToken,
    );

    await expect(attempt).rejects.toThrow(RootPathError);
    await expect(attempt).rejects.toThrow(/inside WSL/);
    await expect(attempt).rejects.toThrow(/Windows folder/);
    expect(download).not.toHaveBeenCalled();
  });

  it('keeps databases in a Windows folder reachable from WSL through its drive mount', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'C:\\GemStone');
    const storage = new SysadminStorage();

    expect(storage.getWslRootPath()).toBe('/mnt/c/GemStone');
    expect(storage.getRootPath()).toBe('\\\\wsl$\\Ubuntu\\mnt\\c\\GemStone');
  });

  it('keeps databases in a WSL folder chosen from Windows at its Linux path', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl$\\Ubuntu\\home\\ann\\GemStone');
    const storage = new SysadminStorage();

    expect(storage.getWslRootPath()).toBe('/home/ann/GemStone');
    expect(storage.getRootPath()).toBe('\\\\wsl$\\Ubuntu\\home\\ann\\GemStone');
  });

  it('still reads ~ as the WSL home for databases', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '~/Documents/GemStone');
    const storage = new SysadminStorage();

    expect(storage.getWslRootPath()).toBe('/home/ann/Documents/GemStone');
    expect(storage.getRootPath()).toBe('\\\\wsl$\\Ubuntu\\home\\ann\\Documents\\GemStone');
  });

  it('says gemstone.rootPath is the problem when WSL cannot create the databases folder', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '/opt/gs');
    // Shaped like execFileSync's failure: the exit status, and what the command wrote to stderr.
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw Object.assign(new Error('Command failed: wsl.exe -e env sh -c mkdir -p …'), {
        status: 22,
        stderr: "mkdir: cannot create directory '/opt/gs': Permission denied\n",
      });
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(RootPathError);
    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/gemstone\.rootPath/);
    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/Permission denied/);
  });

  it('refuses the \\wsl.localhost form of a WSL folder for the login files too', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl.localhost\\Ubuntu\\home\\ann\\GemStone');

    expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(/inside WSL/);
  });

  it('accepts a Windows folder for the login files', () => {
    onWindows();
    const root = path.join(tmpDir, 'GemStone');
    __setConfig('gemstone', 'rootPath', root);

    new SysadminStorage().ensureNativeRootPath();

    expect(fs.statSync(root).isDirectory()).toBe(true);
  });

  it('reads a drive folder written with forward slashes the same way', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'C:/GemStone');

    expect(new SysadminStorage().getWslRootPath()).toBe('/mnt/c/GemStone');
  });

  it('reads the \\wsl.localhost form of a WSL folder for databases', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl.localhost\\Ubuntu\\home\\ann\\GemStone');
    const storage = new SysadminStorage();

    expect(storage.getWslRootPath()).toBe('/home/ann/GemStone');
    expect(storage.getRootPath()).toBe('\\\\wsl.localhost\\Ubuntu\\home\\ann\\GemStone');
  });

  it('refuses a relative path for databases without asking WSL to create it', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'GemStone');

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/not a full path/);
    expect(wslExecSync).not.toHaveBeenCalled();
  });

  it('creates the databases folder and its locks folder in WSL, quoting a name with a space', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '~/My GemStone');

    new SysadminStorage().ensureRootPath();

    expect(wslExecSync).toHaveBeenCalledTimes(1);
    const command = vi.mocked(wslExecSync).mock.calls[0][0];
    expect(command).toContain("mkdir -p '/home/ann/My GemStone' '/home/ann/My GemStone'/locks");
    expect(command).toContain("test -w '/home/ann/My GemStone'");
  });

  it('says WSL cannot write into an existing databases folder', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '/opt/gs');
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw Object.assign(new Error('Command failed'), { status: 23, stderr: '' });
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(
      /set in gemstone\.rootPath: you have no permission to write into it/,
    );
  });

  it('refuses a network share for databases, since WSL cannot reach one', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\fileserver\\shared\\GemStone');

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(
      /folder \\\\fileserver\\shared\\GemStone, set in gemstone\.rootPath: it is a network share/,
    );
    expect(wslExecSync).not.toHaveBeenCalled();
  });

  it('checks WSL can see the drive before making the folder, not after', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'Z:\\GemStone');

    new SysadminStorage().ensureRootPath();

    const command = vi.mocked(wslExecSync).mock.calls[0][0];
    expect(command).toMatch(
      /^\{ grep -qs ' \/mnt\/z ' \/proc\/mounts \|\| exit 21; \} && \{ mkdir -p/,
    );
  });

  it('says WSL cannot see a drive, such as a mapped network drive, naming it as written', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'Z:\\GemStone');
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw Object.assign(new Error('Command failed'), { status: 21, stderr: '' });
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(
      /folder Z:\\GemStone, set in gemstone\.rootPath: WSL, where GemStone runs, cannot see drive Z:/,
    );
  });

  it('looks for the drive where WSL mounts drives, when that is not /mnt', () => {
    onWindows();
    vi.mocked(wslDriveRoot).mockReturnValue('/');
    __setConfig('gemstone', 'rootPath', 'C:\\GemStone');
    const storage = new SysadminStorage();

    storage.ensureRootPath();

    expect(vi.mocked(wslExecSync).mock.calls[0][0]).toContain("grep -qs ' /c ' /proc/mounts");
  });

  it('names a drive folder as the user wrote it when WSL cannot create it', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'C:\\GemStone');
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw Object.assign(new Error('Command failed'), {
        status: 22,
        stderr: 'Permission denied\n',
      });
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/folder C:\\GemStone, set in/);
  });

  it("takes a \\wsl.localhost folder for databases as WSL's own, not a network share", () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl.localhost\\Ubuntu\\home\\ann\\GemStone');

    new SysadminStorage().ensureRootPath();

    const command = vi.mocked(wslExecSync).mock.calls[0][0];
    expect(command).toMatch(/^\{ mkdir -p '\/home\/ann\/GemStone'/);
    expect(command).not.toContain('/proc/mounts');
  });

  it('reads a lowercase drive letter as the same drive', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'c:\\GemStone');
    const storage = new SysadminStorage();

    storage.ensureRootPath();

    expect(storage.getWslRootPath()).toBe('/mnt/c/GemStone');
    expect(vi.mocked(wslExecSync).mock.calls[0][0]).toContain("grep -qs ' /mnt/c ' /proc/mounts");
  });

  it('names a drive WSL cannot see in capitals, however it was typed', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'z:\\GemStone');
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw Object.assign(new Error('Command failed'), { status: 21, stderr: '' });
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/cannot see drive Z:/);
  });

  it('refuses a drive with no folder separator, which Windows reads against a current folder', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', 'C:GemStone');

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(/not a full path/);
    expect(wslExecSync).not.toHaveBeenCalled();
  });

  it('reads an empty setting as the default folder, for databases and login files alike', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '');
    const storage = new SysadminStorage();

    expect(storage.rootPathSettingIsEmpty()).toBe(true);
    expect(storage.getWslRootPath()).toBe('/home/ann/Documents/GemStone');
    expect(storage.getNativeRootPath()).toBe(`${os.homedir()}/Documents/GemStone`);
  });

  // The folder comes from settings, which a workspace can supply: a name the shell
  // would act on inside double quotes must reach WSL as plain text.
  it('passes a folder name with shell characters in it to WSL as plain text', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '~/gs "$(touch pwned)" `id`');
    vi.mocked(wslExecSync).mockReturnValue('');
    const storage = new SysadminStorage();

    storage.getExtractedVersionInfos(true);
    storage.getDownloadedFiles();

    const quoted = '\'/home/ann/gs "$(touch pwned)" `id`\'';
    const finds = vi.mocked(wslExecSync).mock.calls.map(([cmd]) => cmd);
    expect(finds).toHaveLength(2);
    for (const cmd of finds) expect(cmd).toMatch(new RegExp(`^find ${escapeRegExp(quoted)} `));
  });

  it.each([
    ['an exit status of its own', 1],
    ['no exit status, as when wsl.exe could not start or timed out', null],
  ])('blames WSL, not the folder, when WSL fails with %s', (_name, status) => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '/opt/gs');
    const wslFailed = Object.assign(new Error('The Windows Subsystem for Linux has stopped'), {
      status,
      stderr: 'The Windows Subsystem for Linux has stopped\n',
    });
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw wslFailed;
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(wslFailed);
    expect(() => new SysadminStorage().ensureRootPath()).not.toThrow(RootPathError);
  });

  it("refuses a folder in a WSL distro other than the default, before WSL makes it in the default's", () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl$\\Debian\\home\\ann\\GemStone');

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(
      /in the WSL distro Debian, but Jasper runs GemStone in Ubuntu, WSL's default/,
    );
    expect(wslExecSync).not.toHaveBeenCalled();
  });

  it('accepts a folder in the default distro however its name is capitalised', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '\\\\wsl.localhost\\ubuntu\\home\\ann\\GemStone');

    new SysadminStorage().ensureRootPath();

    expect(wslExecSync).toHaveBeenCalledTimes(1);
  });

  it('leaves a missing WSL to its own message rather than blaming the folder', () => {
    onWindows();
    __setConfig('gemstone', 'rootPath', '~/Documents/GemStone');
    const wslMissing = new Error('Windows Subsystem for Linux is not installed');
    vi.mocked(wslExecSync).mockImplementation(() => {
      throw wslMissing;
    });

    expect(() => new SysadminStorage().ensureRootPath()).toThrow(wslMissing);
    expect(() => new SysadminStorage().ensureRootPath()).not.toThrow(RootPathError);
  });
});

describe('an empty GemStone folder setting', () => {
  it.each([
    ['empty', ''],
    ['only spaces', '   '],
  ])('reads %s as the default folder', (_name, value) => {
    __setConfig('gemstone', 'rootPath', value);
    const storage = new SysadminStorage();

    expect(storage.rootPathSettingIsEmpty()).toBe(true);
    expect(storage.getRootPath()).toBe(`${os.homedir()}/Documents/GemStone`);
    expect(storage.getNativeRootPath()).toBe(`${os.homedir()}/Documents/GemStone`);
  });

  it.each([
    ['null', null],
    ['a number', 42],
  ])('reads a setting of %s, which is not a folder, as the default folder', (_name, value) => {
    __setConfig('gemstone', 'rootPath', value);
    const storage = new SysadminStorage();

    expect(storage.rootPathSettingIsEmpty()).toBe(true);
    expect(storage.getRootPath()).toBe(`${os.homedir()}/Documents/GemStone`);
  });

  posixIt('makes and uses the default folder on disk when the setting is empty', () => {
    const home = process.env.HOME;
    process.env.HOME = tmpDir;
    try {
      __setConfig('gemstone', 'rootPath', '');

      new SysadminStorage().ensureRootPath();

      expect(fs.statSync(path.join(tmpDir, 'Documents', 'GemStone', 'locks')).isDirectory()).toBe(
        true,
      );
    } finally {
      process.env.HOME = home;
    }
  });

  it('does not count a folder that is set as empty', () => {
    __setConfig('gemstone', 'rootPath', tmpDir);
    expect(new SysadminStorage().rootPathSettingIsEmpty()).toBe(false);
  });
});

describe('the GemStone folder on Linux and macOS', () => {
  // Settings Sync can carry a Windows value to a Mac, where it is a relative path.
  it.runIf(process.platform !== 'win32')(
    'refuses a Windows drive path as not a full path, making nothing',
    () => {
      __setConfig('gemstone', 'rootPath', 'C:\\GemStone');

      expect(() => new SysadminStorage().ensureRootPath()).toThrow(/not a full path/);
      expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(/not a full path/);
      expect(fs.existsSync(path.join(process.cwd(), 'C:\\GemStone'))).toBe(false);
    },
  );

  posixIt('refuses a folder it cannot write before downloading the login files', async () => {
    __setConfig('gemstone', 'rootPath', readOnlyFolder());
    const manager = new VersionManager(new SysadminStorage());
    const download = vi
      .spyOn(manager as unknown as PrivateDownloadHost, 'downloadFile')
      .mockResolvedValue(undefined);

    await expect(
      manager.downloadAndExtractClient(
        '3.7.5',
        { report: vi.fn() },
        new CancellationTokenSource().token as unknown as vscode.CancellationToken,
      ),
    ).rejects.toThrow(RootPathError);
    expect(download).not.toHaveBeenCalled();
  });

  posixIt('creates a missing folder, with its locks folder, where it can', () => {
    const root = path.join(tmpDir, 'new', 'GemStone');
    __setConfig('gemstone', 'rootPath', root);

    new SysadminStorage().ensureRootPath();

    expect(fs.statSync(path.join(root, 'locks')).isDirectory()).toBe(true);
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
