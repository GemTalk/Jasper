import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));
vi.mock('../wslBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../wslBridge')>()),
  needsWsl: vi.fn(() => true),
  wslExecSync: vi.fn(() => ''),
}));
// Each fs call passes through unless a test makes it fail as VS Code's guard does.
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>();
  return {
    ...real,
    statSync: vi.fn(real.statSync),
    mkdtempSync: vi.fn(real.mkdtempSync),
  };
});

import * as fs from 'fs';
import { __setConfig, __resetConfig } from '../__mocks__/vscode';
import { RootPathError, SysadminStorage } from '../sysadminStorage';

/** What VS Code throws from every fs call for a server not in security.allowedUNCHosts. */
const refused = () => new Error("UNC host 'fileserver' access is not allowed");

const originalPlatform = process.platform;

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  vi.mocked(fs.statSync).mockReset();
  vi.mocked(fs.mkdtempSync).mockReset();
  __resetConfig();
});

describe('a login-files folder on a server VS Code has not been allowed to reach', () => {
  it('says to add the server to security.allowedUNCHosts, not that the folder is missing', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    __setConfig('gemstone', 'rootPath', '\\\\fileserver\\GemStone');
    vi.mocked(fs.statSync).mockImplementation(() => {
      throw refused();
    });

    expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(RootPathError);
    expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(
      /not allowed to reach the server fileserver; add fileserver to the security\.allowedUNCHosts setting/,
    );
  });

  it('says the same when only writing into the folder is refused', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    __setConfig('gemstone', 'rootPath', '\\\\fileserver\\GemStone');
    vi.mocked(fs.statSync).mockReturnValue({ isDirectory: () => true } as fs.Stats);
    vi.mocked(fs.mkdtempSync).mockImplementation(() => {
      throw refused();
    });

    expect(() => new SysadminStorage().ensureNativeRootPath()).toThrow(/security\.allowedUNCHosts/);
  });
});
