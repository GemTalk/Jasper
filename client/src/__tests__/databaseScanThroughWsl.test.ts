import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { onSupportedPosixDescribe } from './platformGates';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));
// Windows with WSL, except that each WSL command runs in this machine's own sh,
// so the scan's real shell command runs against a real folder.
vi.mock('../wslBridge', () => ({
  isWindows: vi.fn(() => true),
  needsWsl: vi.fn(() => true),
  getWslInfo: () => ({ available: true, homeDir: '/home/ann', defaultDistro: 'Ubuntu' }),
  wslPathToWindows: (p: string) => `\\\\wsl$\\Ubuntu${p.replace(/\//g, '\\')}`,
  windowsPathToWsl: (p: string) => {
    const m = /^\\\\wsl(?:\$|\.localhost)\\[^\\]+(.*)$/i.exec(p);
    return m ? m[1].replace(/\\/g, '/') : p;
  },
  wslDriveRoot: vi.fn(() => '/mnt/'),
  wslExecSync: vi.fn((cmd: string) => execFileSync('sh', ['-c', cmd], { encoding: 'utf-8' })),
  requireWslInstalled: vi.fn(),
}));

import { __setConfig, __resetConfig } from '../__mocks__/vscode';
import { needsWsl, wslExecSync } from '../wslBridge';
import { appendSysadmin } from '../sysadminChannel';
import { SysadminStorage } from '../sysadminStorage';

const created = (stone: string) =>
  `version: "3.7.5"\nstoneName: "${stone}"\nldiName: "${stone}-ldi"\nbaseExtent: "extent0.dbf"\n`;

onSupportedPosixDescribe('listing databases on Windows, through WSL', () => {
  let root: string;

  /** A db folder in the root, with `yaml` as its record, or none when undefined. */
  function addFolder(name: string, yaml?: string): void {
    fs.mkdirSync(path.join(root, name));
    if (yaml !== undefined) fs.writeFileSync(path.join(root, name, 'database.yaml'), yaml);
  }

  /** The databases Jasper lists with the root setting in the \\wsl$ form Windows uses. */
  function listed() {
    __setConfig('gemstone', 'rootPath', `\\\\wsl$\\Ubuntu${root.replace(/\//g, '\\')}`);
    return new SysadminStorage().getDatabases();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    __resetConfig();
    // A space and a quote, so the command must quote the root properly.
    root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-scan-')), "ann's databases");
    fs.mkdirSync(root);
  });

  afterEach(() => {
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  });

  it('lists every database in the folder, in number order', () => {
    addFolder('db-10', created('ten'));
    addFolder('db-2', created('two'));
    addFolder('db-1', created('one'));

    expect(listed().map((d) => [d.dirName, d.config.stoneName])).toEqual([
      ['db-1', 'one'],
      ['db-2', 'two'],
      ['db-10', 'ten'],
    ]);
  });

  it('reads all the databases with one WSL command, however many there are', () => {
    for (let i = 1; i <= 5; i++) addFolder(`db-${i}`, created(`s${i}`));

    expect(listed()).toHaveLength(5);
    expect(wslExecSync).toHaveBeenCalledTimes(1);
  });

  it('gives each database its folder as Windows names it', () => {
    addFolder('db-1', created('one'));

    const [db] = listed();
    expect(db.path).toBe(path.join(`\\\\wsl$\\Ubuntu${root.replace(/\//g, '\\')}`, 'db-1'));
  });

  it('skips a folder with no record, even when it is the last one', () => {
    addFolder('db-1', created('one'));
    addFolder('db-2');

    expect(listed().map((d) => d.dirName)).toEqual(['db-1']);
  });

  it('skips a file named like a database folder, an incomplete record and other folders', () => {
    addFolder('db-1', created('one'));
    fs.writeFileSync(path.join(root, 'db-2'), created('file'));
    addFolder('db-3', 'version: "3.7.5"\nstoneName: "no-ldi"\n');
    addFolder('backups', created('elsewhere'));

    expect(listed().map((d) => d.dirName)).toEqual(['db-1']);
  });

  it("reads a registered database's installation details", () => {
    addFolder(
      'db-1',
      'version: "3.7.5"\nstoneName: "prod"\nldiName: "prod-ldi"\nregistered: true\n' +
        'productPath: "/opt/gs"\nconfPath: "/etc/gs"\nglobalDir: "/var/gs"\nnetldiPort: 50377\n',
    );

    expect(listed()[0].config).toEqual({
      version: '3.7.5',
      stoneName: 'prod',
      ldiName: 'prod-ldi',
      registered: true,
      productPath: '/opt/gs',
      confPath: '/etc/gs',
      globalDir: '/var/gs',
      netldiPort: 50377,
    });
  });

  it('finds no databases in a folder that is not there yet', () => {
    fs.rmSync(root, { recursive: true });

    expect(listed()).toEqual([]);
  });

  it('finds no databases when WSL fails, and says why in the GemStone Admin log', () => {
    addFolder('db-1', created('one'));
    vi.mocked(wslExecSync).mockImplementationOnce(() => {
      throw new Error('wsl.exe: The service did not respond');
    });

    expect(listed()).toEqual([]);
    expect(appendSysadmin).toHaveBeenCalledWith(
      expect.stringMatching(/Could not list the databases in .*The service did not respond/),
    );
  });

  it('lists the databases when WSL drops its first answer, by asking once more', () => {
    addFolder('db-1', created('one'));
    vi.mocked(wslExecSync).mockImplementationOnce(() => '');

    expect(listed().map((d) => d.dirName)).toEqual(['db-1']);
    expect(wslExecSync).toHaveBeenCalledTimes(2);
  });

  it('finds no databases when WSL drops its answer twice, and says so in the GemStone Admin log', () => {
    addFolder('db-1', created('one'));
    vi.mocked(wslExecSync)
      .mockImplementationOnce(() => '')
      .mockImplementationOnce(() => '\x1edb-1\x1fversion: "3.7.5"\n');

    expect(listed()).toEqual([]);
    expect(wslExecSync).toHaveBeenCalledTimes(2);
    expect(appendSysadmin).toHaveBeenCalledWith(
      expect.stringMatching(/Could not list the databases in .*incomplete twice/),
    );
  });

  it('finds no databases when the setting names a file, not a folder', () => {
    fs.rmSync(root, { recursive: true });
    fs.writeFileSync(root, created('not-a-folder'));

    expect(listed()).toEqual([]);
  });

  it('finds the same databases as on Linux and macOS, which read the folder directly', () => {
    addFolder('db-1', created('one'));
    addFolder('db-2');
    addFolder('db-3', 'version: "3.7.5"\nstoneName: "r"\nldiName: "r-ldi"\nregistered: true\n');
    fs.writeFileSync(path.join(root, 'db-4'), '');
    addFolder('db-11', created('eleven'));
    const throughWsl = listed().map((d) => [d.dirName, d.config]);

    vi.mocked(needsWsl).mockReturnValue(false);
    __setConfig('gemstone', 'rootPath', root);
    const direct = new SysadminStorage().getDatabases().map((d) => [d.dirName, d.config]);

    expect(throughWsl).toEqual(direct);
    expect(direct.map(([name]) => name)).toEqual(['db-1', 'db-3', 'db-11']);
  });
});
