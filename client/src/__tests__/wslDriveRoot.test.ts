import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('child_process', () => ({
  execSync: vi.fn(),
  execFileSync: vi.fn(),
  spawn: vi.fn(),
  exec: vi.fn(),
  execFile: vi.fn(),
}));
vi.mock('../wslInstall', () => ({
  isWslInstalled: vi.fn(() => true),
  isWslInstalledAsync: vi.fn(async () => true),
  forgetWslInstalled: vi.fn(),
}));

import { execFileSync } from 'child_process';
import {
  inBothPathForms,
  invalidateWslCache,
  WSL_DRIVE_ROOT_QUERY,
  wslDriveRoot,
} from '../wslBridge';
import { toWslPath } from '../wslFs';

const originalPlatform = process.platform;

/** What `wslpath -u 'C:\'` prints, or throws. */
function wslpathAnswers(answer: string | Error): void {
  vi.mocked(execFileSync).mockImplementation(() => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  invalidateWslCache();
  vi.mocked(execFileSync).mockReset();
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  invalidateWslCache();
});

describe('where WSL mounts Windows drives', () => {
  it('is /mnt/ on a standard install', () => {
    wslpathAnswers('/mnt/c/\n');
    expect(wslDriveRoot()).toBe('/mnt/');
    expect(toWslPath('C:\\GemStone')).toBe('/mnt/c/GemStone');
  });

  it('follows a mount folder moved in /etc/wsl.conf', () => {
    wslpathAnswers('/c/\n');
    expect(wslDriveRoot()).toBe('/');
    expect(toWslPath('D:\\GemStone\\dbs')).toBe('/d/GemStone/dbs');
  });

  it('follows a mount folder more than one level deep', () => {
    wslpathAnswers('/win/drives/c\n');
    expect(toWslPath('C:\\gs')).toBe('/win/drives/c/gs');
  });

  it('shows a drive path in its Windows form under a moved mount folder', () => {
    wslpathAnswers('/c/\n');
    expect(inBothPathForms('/c/gs/data')).toBe('C:\\gs\\data (in WSL: /c/gs/data)');
  });

  describe('falls back to /mnt/ when wslpath gives a bad answer', () => {
    it.each([
      ['nothing', ''],
      ['a relative path', 'mnt/c/'],
      ['a path that does not end in the drive', '/mnt/d/'],
      ['more than one line', 'Welcome to Ubuntu\n/mnt/c/'],
      ['a path with a space in it', '/my drives/c/'],
    ])('%s', (_name, answer) => {
      wslpathAnswers(answer);
      expect(wslDriveRoot()).toBe('/mnt/');
      expect(toWslPath('C:\\gs')).toBe('/mnt/c/gs');
    });

    it('WSL not answering within 10 seconds', () => {
      // What execFileSync throws when its timeout kills the command.
      wslpathAnswers(
        Object.assign(new Error('spawnSync wsl.exe ETIMEDOUT'), {
          code: 'ETIMEDOUT',
          signal: 'SIGTERM',
        }),
      );
      expect(wslDriveRoot()).toBe('/mnt/');
      expect(execFileSync).toHaveBeenCalledWith(
        'wsl.exe',
        expect.arrayContaining([WSL_DRIVE_ROOT_QUERY]),
        expect.objectContaining({ timeout: 10_000 }),
      );
    });

    it('a failure, as when wslpath is missing', () => {
      wslpathAnswers(Object.assign(new Error('sh: wslpath: not found'), { status: 127 }));
      expect(wslDriveRoot()).toBe('/mnt/');
    });
  });

  it('asks WSL once, and again only after WSL is looked at afresh', () => {
    wslpathAnswers('/mnt/c/');
    wslDriveRoot();
    wslDriveRoot();
    expect(execFileSync).toHaveBeenCalledTimes(1);

    invalidateWslCache();
    wslpathAnswers('/c/');
    expect(wslDriveRoot()).toBe('/');
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });
});
