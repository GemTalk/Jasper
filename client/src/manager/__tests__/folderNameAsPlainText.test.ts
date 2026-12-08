import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execSync: vi.fn(() => ''),
}));
vi.mock('../../wslBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../wslBridge')>()),
  needsWsl: vi.fn(() => true),
  wslExecSync: vi.fn(() => ''),
}));
vi.mock('../../wslFs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../wslFs')>()),
  wslExistsSync: vi.fn(() => true),
}));

import { execSync } from 'child_process';
import * as vscode from 'vscode';
import { needsWsl, wslExecSync } from '../../wslBridge';
import type { SysadminStorage } from '../../sysadminStorage';
import { DatabaseManager } from '../databaseManager';
import { ProcessManager } from '../processManager';
import { VersionManager } from '../versionManager';

/**
 * The GemStone folder comes from settings, which a workspace can supply. Every
 * command that names a path under it must hand that path to the shell as plain
 * text: inside double quotes the shell would still run `$(…)` and backquotes,
 * expand `$NAME`, and end the quoting at a `"`; inside single quotes, a `'`
 * ends the quoting.
 */
const ROOT = "/home/ann/gs \"$(touch pwned)\" `id` $HOME 'it''s'";
const PRODUCT = `${ROOT}/GemStone64Bit3.7.5-x86_64.Linux`;

/** The path as a single-quoted shell word, which the shell reads as plain text. */
function asPlainText(p: string): string {
  return `'${p.replace(/'/g, `'\\''`)}'`;
}

function storage(local = false): SysadminStorage {
  return {
    getRootPath: () => ROOT,
    getWslRootPath: () => ROOT,
    getGemstonePath: () => PRODUCT,
    getWslGemstonePath: () => PRODUCT,
    isLocalVersion: () => local,
    invalidateExtractedCache: vi.fn(),
    getExtractedVersions: () => ['3.7.5'],
    getDatabases: () => [],
  } as unknown as SysadminStorage;
}

function commands(): string[] {
  return vi.mocked(wslExecSync).mock.calls.map(([cmd]) => cmd);
}

beforeEach(() => {
  vi.mocked(wslExecSync).mockReset().mockReturnValue('');
  vi.mocked(execSync).mockClear();
  vi.mocked(needsWsl).mockReturnValue(true);
});

describe('a GemStone folder name with shell characters in it reaches the shell as plain text', () => {
  it('when checking whether the folder is on network storage', () => {
    new DatabaseManager(storage(), new ProcessManager(storage())).nfsRiskForNextDatabase();

    expect(commands()).toContainEqual(
      `findmnt -n -o FSTYPE --target ${asPlainText(ROOT)} 2>/dev/null`,
    );
  });

  it('when deleting a downloaded version', async () => {
    await new VersionManager(storage()).deleteDownload({
      version: '3.7.5',
      fileName: 'GemStone.zip',
    } as never);

    expect(commands()).toEqual([`rm -f ${asPlainText(`${ROOT}/GemStone.zip`)}`]);
  });

  it('when unregistering a version that is only a link to a build elsewhere', async () => {
    await new VersionManager(storage(true)).deleteExtracted({ version: '3.7.5' } as never);

    expect(commands()).toEqual([`rm -f ${asPlainText(PRODUCT)}`]);
  });

  it('when deleting an installed version through WSL', async () => {
    await new VersionManager(storage()).deleteExtracted({ version: '3.7.5' } as never);

    expect(commands()).toEqual([
      `chmod -R u+w ${asPlainText(PRODUCT)} && rm -rf ${asPlainText(PRODUCT)}`,
    ]);
  });

  it('when deleting an installed version on Linux or macOS', async () => {
    vi.mocked(needsWsl).mockReturnValue(false);
    // The folder itself is removed by fs, after the shell makes it writable.
    await new VersionManager(storage())
      .deleteExtracted({ version: '3.7.5' } as never)
      .catch(() => {});

    expect(vi.mocked(execSync).mock.calls[0][0]).toBe(`chmod -R u+w ${asPlainText(PRODUCT)}`);
  });

  it('when finding and running gslist to list the servers', () => {
    new ProcessManager(storage()).refreshProcesses();

    expect(commands()[0]).toBe(`test -x ${asPlainText(`${PRODUCT}/bin/gslist`)}`);
    expect(commands()).toContainEqual(`${asPlainText(`${PRODUCT}/bin/gslist`)} -cvl`);
  });

  /** What Jasper typed into the terminal it opened. */
  function typed(): string {
    const terminal = vi.mocked(vscode.window.createTerminal).mock.results.at(-1)!.value as {
      sendText: ReturnType<typeof vi.fn>;
    };
    return terminal.sendText.mock.calls[0][0] as string;
  }

  it("when opening a terminal in a version's folder", () => {
    new ProcessManager(storage()).openVersionTerminal('3.7.5');

    expect(typed()).toMatch(new RegExp(`^cd ${escapeRegExp(asPlainText(PRODUCT))} && `));
    expect(typed()).toContain(`export GEMSTONE=${asPlainText(PRODUCT)}`);
  });

  it("when opening a terminal in a database's folder", () => {
    const dbPath = `${ROOT}/db-1`;
    new ProcessManager(storage()).openTerminal({
      path: dbPath,
      config: { stoneName: 'gs64stone', ldiName: 'gs64ldi', version: '3.7.5' },
    } as never);

    expect(typed()).toMatch(new RegExp(`^cd ${escapeRegExp(asPlainText(dbPath))} && `));
    expect(typed()).toContain(`export GEMSTONE=${asPlainText(PRODUCT)}`);
  });

  it('when removing a stale lock file', () => {
    const lock = `${ROOT}/locks/stone..LCK`;

    expect(new ProcessManager(storage()).deleteStaleLock(lock)).toBe(true);
    expect(commands()).toEqual([`rm -f ${asPlainText(lock)}`]);
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
