import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(),
}));

vi.mock('child_process', () => ({
  execSync: vi.fn(),
  execFileSync: vi.fn(),
  spawn: vi.fn(),
  exec: vi.fn(),
  execFile: vi.fn(),
}));

// Installed wherever the platform is Windows, as the real check is absent
// everywhere else; the not-installed tests below flip it per call.
vi.mock('../wslInstall', () => ({
  isWslInstalled: vi.fn(() => process.platform === 'win32'),
  isWslInstalledAsync: vi.fn(async () => process.platform === 'win32'),
  forgetWslInstalled: vi.fn(),
}));

import * as fs from 'fs';
import { exec, execFile, execFileSync, execSync, spawn, type ChildProcess } from 'child_process';
import { forgetWslInstalled, isWslInstalled, isWslInstalledAsync } from '../wslInstall';
import {
  parseWslConfigForMirrored,
  parseWslCoreVersion,
  isMirroredCapable,
  getWslIpAddressAsync,
  getWslCoreVersionAsync,
  refreshWslNetworkInfo,
  invalidateWslNetworkCache,
  getWslNetworkInfoCached,
  ensureWslNetworkInfo,
  updateWslConfigMirrored,
  wslExecSync,
  wslExec,
  wslSpawn,
  getWslInfo,
  getWslInfoAsync,
  invalidateWslCache,
  WslNotInstalledError,
  windowsPathToWsl,
} from '../wslBridge';

// ── Helpers ────────────────────────────────────────────────

function setPlatform(platform: string) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

/** The command line of an `execFile` call, for matching. */
function commandLine(file: string, args: readonly string[] | undefined | null): string {
  return [file, ...(args ?? [])].join(' ');
}

/** Answer each `execFile` call (promisified, so the callback gets `{ stdout, stderr }`)
 *  with the first row whose pattern matches its command line, or fail. */
function mockExecByCommand(table: Array<{ match: RegExp; stdout?: string; error?: boolean }>) {
  vi.mocked(execFile).mockImplementation(((
    file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, out?: { stdout: string; stderr: string }) => void,
  ) => {
    const row = table.find((r) => r.match.test(commandLine(file, args)));
    if (!row || row.error) cb(new Error('fail'));
    else cb(null, { stdout: row.stdout ?? '', stderr: '' });
    return {} as ChildProcess;
  }) as unknown as typeof execFile);
}

/** Make every `execFile` call succeed with the given stdout. */
function mockExec(stdout: string) {
  mockExecByCommand([{ match: /./, stdout }]);
}

function mockExecError() {
  mockExecByCommand([]);
}

// ── parseWslConfigForMirrored ──────────────────────────────

describe('parseWslConfigForMirrored', () => {
  it('returns true for networkingMode=mirrored under [wsl2]', () => {
    const content = '[wsl2]\nnetworkingMode=mirrored\n';
    expect(parseWslConfigForMirrored(content)).toBe(true);
  });

  it('is case-insensitive on key, value, and section', () => {
    const content = '[WSL2]\nNetworkingMode = Mirrored\n';
    expect(parseWslConfigForMirrored(content)).toBe(true);
  });

  it('tolerates whitespace around key and value', () => {
    const content = '[wsl2]\n   networkingMode   =   mirrored   \n';
    expect(parseWslConfigForMirrored(content)).toBe(true);
  });

  it('returns false for networkingMode=nat', () => {
    const content = '[wsl2]\nnetworkingMode=nat\n';
    expect(parseWslConfigForMirrored(content)).toBe(false);
  });

  it('returns false when key is outside [wsl2]', () => {
    const content = '[other]\nnetworkingMode=mirrored\n';
    expect(parseWslConfigForMirrored(content)).toBe(false);
  });

  it('returns false for empty file', () => {
    expect(parseWslConfigForMirrored('')).toBe(false);
  });

  it('ignores # comments', () => {
    const content = '[wsl2]\n# networkingMode=mirrored\nnetworkingMode=nat\n';
    expect(parseWslConfigForMirrored(content)).toBe(false);
  });

  it('ignores ; comments', () => {
    const content = '[wsl2]\n; networkingMode=mirrored\n';
    expect(parseWslConfigForMirrored(content)).toBe(false);
  });

  it('handles CRLF line endings', () => {
    const content = '[wsl2]\r\nnetworkingMode=mirrored\r\n';
    expect(parseWslConfigForMirrored(content)).toBe(true);
  });

  it('honors the last section only for keys in that section', () => {
    const content = '[wsl2]\nnetworkingMode=mirrored\n[other]\nnetworkingMode=nat\n';
    expect(parseWslConfigForMirrored(content)).toBe(true);
  });
});

// ── getWslIpAddressAsync ───────────────────────────────────

describe('getWslIpAddressAsync', () => {
  let originalPlatform: string;
  beforeEach(() => {
    originalPlatform = process.platform;
    vi.clearAllMocks();
  });
  afterEach(() => {
    setPlatform(originalPlatform);
  });

  it('returns undefined when not on Windows', async () => {
    setPlatform('linux');
    await expect(getWslIpAddressAsync()).resolves.toBeUndefined();
  });

  it('returns the first IPv4 from hostname -I output', async () => {
    setPlatform('win32');
    mockExec('172.29.240.2 fe80::1\n');
    await expect(getWslIpAddressAsync()).resolves.toBe('172.29.240.2');
  });

  it('skips leading non-IPv4 tokens and returns the first IPv4', async () => {
    setPlatform('win32');
    mockExec('fe80::1234 10.0.0.5 \n');
    await expect(getWslIpAddressAsync()).resolves.toBe('10.0.0.5');
  });

  it('returns undefined when output has no IPv4 address', async () => {
    setPlatform('win32');
    mockExec('fe80::1\n');
    await expect(getWslIpAddressAsync()).resolves.toBeUndefined();
  });

  it('returns undefined when the probe fails', async () => {
    setPlatform('win32');
    mockExecError();
    await expect(getWslIpAddressAsync()).resolves.toBeUndefined();
  });
});

// ── refreshWslNetworkInfo ──────────────────────────────────

describe('refreshWslNetworkInfo', () => {
  let originalPlatform: string;
  beforeEach(() => {
    originalPlatform = process.platform;
    vi.clearAllMocks();
    invalidateWslNetworkCache();
  });
  afterEach(() => {
    setPlatform(originalPlatform);
    invalidateWslNetworkCache();
  });

  it('on non-Windows returns a disabled result without running wsl.exe', async () => {
    setPlatform('linux');
    const info = await refreshWslNetworkInfo();
    expect(info).toEqual({
      mirrored: false,
      ip: undefined,
      netldiHost: undefined,
      wslCoreVersion: undefined,
      supportsMirrored: false,
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('on Windows with mirrored config skips the IP probe but still checks WSL core version', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\nnetworkingMode=mirrored\n');
    mockExecByCommand([{ match: /--version/, stdout: 'WSL version: 2.0.9.0\n' }]);
    const info = await refreshWslNetworkInfo();
    expect(info).toEqual({
      mirrored: true,
      ip: undefined,
      netldiHost: 'localhost',
      wslCoreVersion: '2.0.9.0',
      supportsMirrored: true,
    });
    // IP probe (hostname -I) should NOT run when mirrored is true.
    const calls = vi.mocked(execFile).mock.calls;
    expect(calls.some(([file, args]) => /hostname -I/.test(commandLine(file, args)))).toBe(false);
  });

  it('on Windows without mirrored config probes both IP and core version', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\n');
    mockExecByCommand([
      { match: /hostname -I/, stdout: '172.29.240.2\n' },
      { match: /--version/, stdout: 'WSL version: 2.0.9.0\n' },
    ]);
    const info = await refreshWslNetworkInfo();
    expect(info).toEqual({
      mirrored: false,
      ip: '172.29.240.2',
      netldiHost: '172.29.240.2',
      wslCoreVersion: '2.0.9.0',
      supportsMirrored: true,
    });
  });

  it("reports the distro's hostname, in either networking mode", async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\nnetworkingMode=mirrored\n');
    mockExecByCommand([
      { match: /-e hostname$/, stdout: 'dev-distro\n' },
      { match: /--version/, stdout: 'WSL version: 2.0.9.0\n' },
    ]);
    expect((await refreshWslNetworkInfo()).hostname).toBe('dev-distro');
  });

  it('on older WSL where --version errors, reports supportsMirrored=false', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\n');
    mockExecByCommand([
      { match: /hostname -I/, stdout: '10.0.0.5\n' },
      { match: /--version/, error: true },
    ]);
    const info = await refreshWslNetworkInfo();
    expect(info.wslCoreVersion).toBeUndefined();
    expect(info.supportsMirrored).toBe(false);
    expect(info.ip).toBe('10.0.0.5');
  });

  it('on Windows with no .wslconfig (read throws) falls back to a non-mirrored IP probe', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error('ENOENT');
    });
    mockExecByCommand([
      { match: /hostname -I/, stdout: '10.0.0.5\n' },
      { match: /--version/, stdout: 'WSL version: 2.0.9.0\n' },
    ]);
    const info = await refreshWslNetworkInfo();
    expect(info.mirrored).toBe(false);
    expect(info.netldiHost).toBe('10.0.0.5');
  });

  it('leaves netldiHost undefined when mirrored is false and IP probe fails', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\n');
    mockExecError();
    const info = await refreshWslNetworkInfo();
    expect(info.netldiHost).toBeUndefined();
    expect(info.mirrored).toBe(false);
  });

  it('caches the last result for getWslNetworkInfoCached', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\nnetworkingMode=mirrored\n');
    mockExecByCommand([{ match: /--version/, stdout: 'WSL version: 2.0.9.0\n' }]);
    expect(getWslNetworkInfoCached()).toBeUndefined();
    await refreshWslNetworkInfo();
    expect(getWslNetworkInfoCached()).toMatchObject({
      mirrored: true,
      netldiHost: 'localhost',
      supportsMirrored: true,
    });
  });

  it('probes WSL once, then answers from the cache', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\nnetworkingMode=mirrored\n');
    mockExecByCommand([{ match: /--version/, stdout: 'WSL version: 2.0.9.0\n' }]);

    const first = await ensureWslNetworkInfo();
    const probes = vi.mocked(execFile).mock.calls.length;
    const second = await ensureWslNetworkInfo();

    expect(first).toMatchObject({ mirrored: true, netldiHost: 'localhost' });
    expect(second).toBe(first);
    expect(probes).toBeGreaterThan(0);
    expect(vi.mocked(execFile).mock.calls.length).toBe(probes);
  });

  it('invalidateWslNetworkCache resets the cache', async () => {
    setPlatform('win32');
    vi.mocked(fs.readFileSync).mockReturnValue('[wsl2]\nnetworkingMode=mirrored\n');
    mockExecByCommand([{ match: /--version/, stdout: 'WSL version: 2.0.9.0\n' }]);
    await refreshWslNetworkInfo();
    expect(getWslNetworkInfoCached()).toBeDefined();
    invalidateWslNetworkCache();
    expect(getWslNetworkInfoCached()).toBeUndefined();
  });
});

// ── parseWslCoreVersion + isMirroredCapable ────────────────

describe('parseWslCoreVersion', () => {
  it('parses the English "WSL version: X.Y.Z.W" header line', () => {
    const out = 'WSL version: 2.0.9.0\nKernel version: 5.15\n';
    expect(parseWslCoreVersion(out)).toBe('2.0.9.0');
  });

  it('handles NUL-byte UTF-16 leftover from wsl.exe', () => {
    // Intersperse NUL bytes to mimic UTF-16LE being decoded as UTF-8.
    const out = 'WSL version: 2.0.9.0\n'.split('').join('\u0000') + '\u0000';
    expect(parseWslCoreVersion(out)).toBe('2.0.9.0');
  });

  it('handles CRLF line endings', () => {
    expect(parseWslCoreVersion('WSL version: 1.2.5.0\r\n')).toBe('1.2.5.0');
  });

  it('accepts a localized header as long as the line contains "WSL" and a version', () => {
    // Mirroring real WSL output where only the numeric token is portable.
    expect(parseWslCoreVersion('版本 WSL: 2.1.0.0\n')).toBe('2.1.0.0');
  });

  it('returns undefined for empty input', () => {
    expect(parseWslCoreVersion('')).toBeUndefined();
  });

  it('returns undefined when no line mentions WSL', () => {
    expect(parseWslCoreVersion('Kernel version: 5.15.133\n')).toBeUndefined();
  });
});

describe('isMirroredCapable', () => {
  it('returns true for 2.0+', () => {
    expect(isMirroredCapable('2.0.9.0')).toBe(true);
    expect(isMirroredCapable('2.1.0.0')).toBe(true);
    expect(isMirroredCapable('3.0')).toBe(true);
  });

  it('returns false for < 2.0', () => {
    expect(isMirroredCapable('1.2.5.0')).toBe(false);
    expect(isMirroredCapable('0.64.0')).toBe(false);
  });

  it('returns false for undefined or non-numeric', () => {
    expect(isMirroredCapable(undefined)).toBe(false);
    expect(isMirroredCapable('')).toBe(false);
    expect(isMirroredCapable('abc')).toBe(false);
  });
});

// ── getWslCoreVersionAsync ─────────────────────────────────

describe('getWslCoreVersionAsync', () => {
  let originalPlatform: string;
  beforeEach(() => {
    originalPlatform = process.platform;
    vi.clearAllMocks();
  });
  afterEach(() => {
    setPlatform(originalPlatform);
  });

  it('returns undefined when not on Windows', async () => {
    setPlatform('linux');
    await expect(getWslCoreVersionAsync()).resolves.toBeUndefined();
  });

  it('returns the parsed version when the probe succeeds', async () => {
    setPlatform('win32');
    mockExec('WSL version: 2.0.9.0\n');
    await expect(getWslCoreVersionAsync()).resolves.toBe('2.0.9.0');
  });

  it('returns undefined when the probe fails (pre-0.64 WSL)', async () => {
    setPlatform('win32');
    mockExecError();
    await expect(getWslCoreVersionAsync()).resolves.toBeUndefined();
  });
});

// ── updateWslConfigMirrored ────────────────────────────────

describe('updateWslConfigMirrored', () => {
  it('creates a new [wsl2] section when the file is empty', () => {
    const out = updateWslConfigMirrored('');
    expect(out).toBe('[wsl2]\nnetworkingMode=mirrored\n');
  });

  it('appends a [wsl2] section when only [other] exists', () => {
    const input = '[other]\nkey=value\n';
    const out = updateWslConfigMirrored(input);
    expect(out).toMatch(/\[other\]\s*\nkey=value\s*\n\[wsl2\]\s*\nnetworkingMode=mirrored\s*\n$/);
  });

  it('replaces an existing networkingMode value in [wsl2]', () => {
    const input = '[wsl2]\nnetworkingMode=nat\nmemory=8GB\n';
    const out = updateWslConfigMirrored(input);
    expect(out).toBe('[wsl2]\nnetworkingMode=mirrored\nmemory=8GB\n');
  });

  it('inserts networkingMode as the first key in [wsl2] when absent', () => {
    const input = '[wsl2]\nmemory=8GB\n';
    const out = updateWslConfigMirrored(input);
    expect(out).toBe('[wsl2]\nnetworkingMode=mirrored\nmemory=8GB\n');
  });

  it('only replaces the key inside [wsl2], not a same-named key in another section', () => {
    const input = '[other]\nnetworkingMode=weird\n[wsl2]\nmemory=8GB\n';
    const out = updateWslConfigMirrored(input);
    expect(out).toContain('[other]\nnetworkingMode=weird');
    expect(out).toContain('[wsl2]\nnetworkingMode=mirrored\nmemory=8GB');
  });

  it('preserves CRLF line endings when the input uses them', () => {
    const input = '[wsl2]\r\nmemory=8GB\r\n';
    const out = updateWslConfigMirrored(input);
    expect(out).toBe('[wsl2]\r\nnetworkingMode=mirrored\r\nmemory=8GB\r\n');
  });

  it('is a no-op when networkingMode is already mirrored', () => {
    const input = '[wsl2]\nnetworkingMode=mirrored\n';
    expect(updateWslConfigMirrored(input)).toBe(input);
  });
});

describe('wslExecSync', () => {
  const realPlatform = process.platform;
  afterEach(() => {
    setPlatform(realPlatform);
    vi.mocked(execSync).mockReset();
  });

  it('blanks BASH_ENV on Linux so a startup file cannot rewrite the environment', () => {
    // Parity with wslSpawn: execSync runs through /bin/sh, which is bash on many
    // distros, so a BASH_ENV file could `unset GEMSTONE` out from under gslist.
    setPlatform('linux');
    vi.mocked(execSync).mockReturnValue('ok');

    wslExecSync('gslist -cvl', { GEMSTONE: '/gs/3.7.4' });

    const options = vi.mocked(execSync).mock.calls[0][1] as { env?: Record<string, string> };
    expect(options.env?.BASH_ENV).toBe('');
    expect(options.env?.GEMSTONE).toBe('/gs/3.7.4');
  });
});

describe('a \\\\wsl$ path from Windows, as a path inside WSL', () => {
  it('is the Linux path inside the distro, and the distro itself is its root', () => {
    expect(windowsPathToWsl('\\\\wsl$\\Ubuntu\\home\\user')).toBe('/home/user');
    expect(windowsPathToWsl('\\\\wsl.localhost\\Ubuntu\\')).toBe('/');
    expect(windowsPathToWsl('\\\\wsl$\\Ubuntu')).toBe('/');
    expect(windowsPathToWsl('C:\\gs')).toBe('C:\\gs');
  });

  // A pattern whose distro name and rest can overlap takes seconds on this
  // input, and four times as long at twice the length.
  it('is worked out at once even for a long path that is not a WSL path', () => {
    const crafted = `\\\\wsl$\\${'a'.repeat(50_000)}\\\n\\`;
    const start = performance.now();
    expect(windowsPathToWsl(crafted)).toBe(crafted);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

// On Windows a single command line goes through cmd.exe, which expands
// %NAME% and splits at & and |, so these values would not survive one.
describe('a command run in WSL from Windows', () => {
  const realPlatform = process.platform;
  const value = `C:\\gs "a" & b | c %USERPROFILE% 'q' $(touch pwned) \`id\` \\`;
  const script = `test -d '/gs' && printf '%s' "$GEMSTONE"`;
  const expectedArgs = ['-e', 'env', `GEMSTONE=${value}`, 'sh', '-c', script];

  beforeEach(() => {
    setPlatform('win32');
    vi.clearAllMocks();
  });
  afterEach(() => {
    setPlatform(realPlatform);
  });

  it('gets its script and each value as written, with no Windows shell between (sync)', () => {
    vi.mocked(execFileSync).mockReturnValue('ok');

    expect(wslExecSync(script, { GEMSTONE: value }, { timeout: 5 })).toBe('ok');

    expect(execSync).not.toHaveBeenCalled();
    expect(execFileSync).toHaveBeenCalledWith('wsl.exe', expectedArgs, {
      encoding: 'utf-8',
      timeout: 5,
    });
  });

  it('gets its script and each value as written, with no Windows shell between (async)', async () => {
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      _args: string[],
      _opts: unknown,
      cb: (err: Error | null, out: { stdout: string; stderr: string }) => void,
    ) => {
      cb(null, { stdout: 'ok', stderr: '' });
      return {} as ChildProcess;
    }) as unknown as typeof execFile);

    await expect(wslExec(script, { GEMSTONE: value })).resolves.toBe('ok');

    expect(exec).not.toHaveBeenCalled();
    expect(vi.mocked(execFile).mock.calls[0].slice(0, 2)).toEqual(['wsl.exe', expectedArgs]);
  });
});

// On Windows without WSL, the `wsl.exe` launcher still in System32 opens a
// "Press any key to install WSL" window on most calls — so once the install
// check says no, no path may run it.
describe('Windows with WSL not installed', () => {
  const realPlatform = process.platform;
  beforeEach(() => {
    setPlatform('win32');
    vi.clearAllMocks();
    vi.mocked(isWslInstalled).mockReturnValue(false);
    vi.mocked(isWslInstalledAsync).mockResolvedValue(false);
    invalidateWslCache();
  });
  afterEach(() => {
    setPlatform(realPlatform);
    vi.mocked(isWslInstalled).mockImplementation(() => process.platform === 'win32');
    vi.mocked(isWslInstalledAsync).mockImplementation(async () => process.platform === 'win32');
    invalidateWslCache();
  });

  it('getWslInfo and getWslInfoAsync report unavailable without running wsl.exe', async () => {
    expect(getWslInfo().available).toBe(false);
    invalidateWslCache();
    expect((await getWslInfoAsync()).available).toBe(false);
    expect(execFileSync).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  // The sync check blocks the extension host on `wsl --status` when its cache
  // is cold, which every Refresh leaves it.
  it('the async entry points ask the install check without blocking', async () => {
    await getWslInfoAsync();
    await getWslIpAddressAsync();
    await getWslCoreVersionAsync();
    expect(isWslInstalledAsync).toHaveBeenCalledTimes(3);
    expect(isWslInstalled).not.toHaveBeenCalled();
  });

  it('the network probes answer undefined without running wsl.exe', async () => {
    await expect(getWslIpAddressAsync()).resolves.toBeUndefined();
    await expect(getWslCoreVersionAsync()).resolves.toBeUndefined();
    expect(execFile).not.toHaveBeenCalled();
  });

  it('wslExecSync, wslExec and wslSpawn fail the way a missing wsl.exe does, without running it', async () => {
    expect(() => wslExecSync('true')).toThrow(WslNotInstalledError);
    await expect(wslExec('true')).rejects.toThrow(WslNotInstalledError);
    expect(() => wslSpawn('true', [])).toThrow(WslNotInstalledError);
    expect(execSync).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('after WSL is installed, invalidateWslCache lets the next look find it', () => {
    expect(getWslInfo().available).toBe(false);
    vi.mocked(isWslInstalled).mockReturnValue(true);
    vi.mocked(execFileSync).mockReturnValue('/home/u');
    // Still the cached answer until someone asks again.
    expect(getWslInfo().available).toBe(false);
    vi.mocked(forgetWslInstalled).mockClear();
    invalidateWslCache();
    expect(forgetWslInstalled).toHaveBeenCalledOnce();
    expect(getWslInfo()).toMatchObject({ available: true, homeDir: '/home/u' });
  });
});
