import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('fs');
vi.mock('../sysadminChannel', () => ({ appendSysadmin: vi.fn(), showSysadmin: vi.fn() }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  claudeDesktopConfigPath,
  defaultSocketPath,
  MCP_SERVER_NAME,
  proxyScriptPath,
  replaceClaudeDesktopConfig,
  replaceJsonFile,
  writeClaudeDesktopMcpConfig,
} from '../mcpSocketServer';
import { extensionPathFrom } from '../extensionPath';

// A pre-rename `gemstone` entry that Jasper itself wrote — same proxy script,
// possibly a different (older) socket.
const legacyJasperEntry = (extPath: string, sockPath: string) => ({
  command: 'node',
  args: [proxyScriptPath(extPath), '--proxy-socket', sockPath],
});

// A `gemstone` entry owned by something else (e.g. the GemStone-native MCP
// server). Must never be removed by Jasper's migration cleanup.
const foreignGemstoneEntry = { command: 'gemstone-mcp', args: ['--serve'] };

// Every group that writes files starts from the same fs: a test that makes a call throw can't
// leak that into another group, whatever order the shuffled run picks.
function resetFileMocks(): void {
  for (const fn of [
    fs.existsSync,
    fs.readFileSync,
    fs.writeFileSync,
    fs.renameSync,
    fs.unlinkSync,
    fs.copyFileSync,
    fs.chmodSync,
    fs.mkdirSync,
    fs.realpathSync,
    fs.statSync,
    fs.lstatSync,
    fs.readlinkSync,
  ]) {
    vi.mocked(fn).mockReset();
  }
  vi.mocked(fs.existsSync).mockReturnValue(true);
  vi.mocked(fs.readFileSync).mockReturnValue('{}');
  vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => String(p));
  vi.mocked(fs.statSync).mockReturnValue({ mode: 0o100600 } as fs.Stats);
}

function withPlatform(platform: string, fn: () => void) {
  const orig = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    fn();
  } finally {
    Object.defineProperty(process, 'platform', { value: orig, configurable: true });
  }
}

describe('defaultSocketPath', () => {
  it('returns mcp.sock in the extension folder on darwin', () => {
    withPlatform('darwin', () => {
      expect(defaultSocketPath()).toBe(extensionPathFrom('mcp.sock'));
    });
  });

  it('returns mcp.sock in the extension folder on linux', () => {
    withPlatform('linux', () => {
      expect(defaultSocketPath()).toBe(extensionPathFrom('mcp.sock'));
    });
  });

  it('returns a named pipe on win32', () => {
    withPlatform('win32', () => {
      expect(defaultSocketPath()).toBe('\\\\.\\pipe\\jasper-mcp');
    });
  });

  it('is invariant across calls (no workspace input)', () => {
    expect(defaultSocketPath()).toBe(defaultSocketPath());
  });
});

describe('proxyScriptPath', () => {
  it('resolves to mcp-server/out/index.js inside the extension', () => {
    expect(proxyScriptPath('/ext')).toMatch(/mcp-server[\\/]+out[\\/]+index\.js$/);
  });
});

describe('claudeDesktopConfigPath', () => {
  it('resolves the macOS Application Support path', () => {
    withPlatform('darwin', () => {
      expect(claudeDesktopConfigPath()).toBe(
        path.join(
          os.homedir(),
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json',
        ),
      );
    });
  });

  it('resolves the Windows %APPDATA% path', () => {
    const origAppData = process.env.APPDATA;
    process.env.APPDATA = 'C:\\Users\\me\\AppData\\Roaming';
    try {
      withPlatform('win32', () => {
        expect(claudeDesktopConfigPath()).toBe(
          path.join('C:\\Users\\me\\AppData\\Roaming', 'Claude', 'claude_desktop_config.json'),
        );
      });
    } finally {
      if (origAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = origAppData;
    }
  });

  it('falls back to ~/.config on Linux', () => {
    withPlatform('linux', () => {
      expect(claudeDesktopConfigPath()).toBe(
        path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json'),
      );
    });
  });
});

// ── writeClaudeDesktopMcpConfig (mocked fs) ──────────────────────────────────

describe('writeClaudeDesktopMcpConfig', () => {
  beforeEach(() => {
    resetFileMocks();
  });

  it('writes a single global jasper entry', () => {
    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(writeCall).toBeDefined();
    const written = JSON.parse(writeCall[1] as string);
    expect(written.mcpServers[MCP_SERVER_NAME].command).toBe('node');
    expect(written.mcpServers[MCP_SERVER_NAME].args).toContain('--proxy-socket');
    expect(written.mcpServers[MCP_SERVER_NAME].args).toContain('/tmp/socket.sock');
  });

  it('returns the platform-specific Desktop config path', () => {
    withPlatform('darwin', () => {
      const returned = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');
      expect(returned.path).toBe(claudeDesktopConfigPath());
    });
  });

  it('preserves unrelated mcpServers entries', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: {
          filesystem: { command: 'mcp-fs' },
          notion: { command: 'mcp-notion' },
        },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    const written = JSON.parse(writeCall[1] as string);
    expect(written.mcpServers.filesystem).toEqual({ command: 'mcp-fs' });
    expect(written.mcpServers.notion).toEqual({ command: 'mcp-notion' });
    expect(written.mcpServers[MCP_SERVER_NAME]).toBeDefined();
  });

  it('preserves top-level siblings of mcpServers', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        globalShortcut: 'Ctrl+Space',
        mcpServers: {},
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    const written = JSON.parse(writeCall[1] as string);
    expect(written.globalShortcut).toBe('Ctrl+Space');
  });

  it('does not rewrite when the entry is already correct', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: {
          jasper: {
            command: 'node',
            args: [proxyScriptPath('/ext'), '--proxy-socket', '/tmp/socket.sock'],
          },
        },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('rewrites when the socket path has changed', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: {
          jasper: {
            command: 'node',
            args: [proxyScriptPath('/ext'), '--proxy-socket', '/tmp/OLD.sock'],
          },
        },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/NEW.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(writeCall).toBeDefined();
    const written = JSON.parse(writeCall[1] as string);
    expect(written.mcpServers[MCP_SERVER_NAME].args).toContain('/tmp/NEW.sock');
  });

  it("removes the pre-rename gemstone entry when it is Jasper's own proxy", () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: { gemstone: legacyJasperEntry('/ext', '/tmp/OLD.sock') },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    const written = JSON.parse(writeCall[1] as string);
    expect(written.mcpServers.gemstone).toBeUndefined();
    expect(written.mcpServers[MCP_SERVER_NAME]).toBeDefined();
  });

  it('keeps a foreign gemstone entry (e.g. the native GemStone MCP server)', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: { gemstone: foreignGemstoneEntry },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    const written = JSON.parse(writeCall[1] as string);
    expect(written.mcpServers.gemstone).toEqual(foreignGemstoneEntry);
    expect(written.mcpServers[MCP_SERVER_NAME]).toBeDefined();
  });

  it('migrates legacy gemstone-<hash> entries into the single global entry', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: {
          'gemstone-abcdef0123': { command: 'node', args: ['stale'] },
          'gemstone-fedcba9876': { command: 'node', args: ['also-stale'] },
          filesystem: { command: 'mcp-fs' },
        },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const writeCall = vi.mocked(fs.writeFileSync).mock.calls[0];
    const written = JSON.parse(writeCall[1] as string);
    expect(written.mcpServers['gemstone-abcdef0123']).toBeUndefined();
    expect(written.mcpServers['gemstone-fedcba9876']).toBeUndefined();
    expect(written.mcpServers[MCP_SERVER_NAME]).toBeDefined();
    expect(written.mcpServers.filesystem).toEqual({ command: 'mcp-fs' });
  });

  it('rewrites when only the legacy cleanup applies, even if the new entry is current', () => {
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        mcpServers: {
          jasper: {
            command: 'node',
            args: [proxyScriptPath('/ext'), '--proxy-socket', '/tmp/socket.sock'],
          },
          'gemstone-abcdef0123': { command: 'node', args: ['stale'] },
        },
      }),
    );

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(fs.writeFileSync).toHaveBeenCalledTimes(1);
  });

  it("doesn't create Claude Desktop's folder when Claude Desktop isn't installed", () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(result.skipped).toBe('not-installed');
    expect(result.updated).toBe(false);
    expect(fs.mkdirSync).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('creates the settings file when Claude Desktop is installed but has none yet', () => {
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => !String(p).endsWith('claude_desktop_config.json'),
    );

    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(result.updated).toBe(true);
    const written = JSON.parse(vi.mocked(fs.writeFileSync).mock.calls[0][1] as string);
    expect(written.mcpServers[MCP_SERVER_NAME]).toBeDefined();
  });

  it("leaves a settings file it can't parse untouched, keeping the user's other servers", () => {
    vi.mocked(fs.readFileSync).mockReturnValue('{ "mcpServers": { "other": {} }, }');

    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(result.skipped).toBe('unreadable');
    expect(result.updated).toBe(false);
    expect(result).toMatchObject({ problem: expect.stringMatching(/line 1 column/) });
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it("leaves a settings file it isn't allowed to read untouched", () => {
    vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    });

    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(result.skipped).toBe('unreadable');
    expect(result).toMatchObject({ problem: expect.stringContaining('permission denied') });
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('leaves a settings file that holds JSON but not a settings object untouched', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('["not", "settings"]');

    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(result.skipped).toBe('unreadable');
    expect(result).toMatchObject({ problem: expect.stringMatching(/not a JSON object/) });
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it("leaves a settings file whose server list isn't an object untouched", () => {
    for (const servers of ['[]', '"x"', '3']) {
      vi.mocked(fs.writeFileSync).mockClear();
      vi.mocked(fs.readFileSync).mockReturnValue(`{ "mcpServers": ${servers} }`);

      const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

      expect(result).toMatchObject({ skipped: 'unreadable' });
      expect(fs.writeFileSync).not.toHaveBeenCalled();
    }
  });

  it('leaves a settings file holding only JSON null untouched', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('null');

    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    expect(result.skipped).toBe('unreadable');
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('replaces the settings file in one step, so a crash mid-write cannot leave it cut short', () => {
    const result = writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const [tmpPath] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(tmpPath).not.toBe(result.path);
    expect(path.dirname(String(tmpPath))).toBe(path.dirname(result.path));
    expect(fs.renameSync).toHaveBeenCalledWith(tmpPath, result.path);
  });

  it("keeps the settings file's permissions, so a private file stays private", () => {
    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const [, , options] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(options).toEqual({ mode: 0o600 });
  });

  it('writes through a symlink to the file it points at, keeping the link', () => {
    vi.mocked(fs.realpathSync).mockImplementation(() => '/dotfiles/real-config.json');

    writeClaudeDesktopMcpConfig('/ext', '/tmp/socket.sock');

    const [tmpPath] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(path.dirname(String(tmpPath))).toBe('/dotfiles');
    expect(fs.renameSync).toHaveBeenCalledWith(tmpPath, '/dotfiles/real-config.json');
  });
});

describe('replacing a Claude Desktop settings file the user chose to override', () => {
  beforeEach(() => {
    resetFileMocks();
    vi.mocked(fs.readFileSync).mockReturnValue('{ "mcpServers": { "other": {} }, }');
  });

  it('keeps a copy of the old file beside it, then writes only the jasper entry', () => {
    const configPath = claudeDesktopConfigPath();

    const { keptPath: kept } = replaceClaudeDesktopConfig('/ext', '/tmp/socket.sock');
    if (kept === undefined) throw new Error('expected a kept copy');

    expect(fs.copyFileSync).toHaveBeenCalledWith(configPath, kept);
    expect(path.basename(kept)).toMatch(/^claude_desktop_config\.json\.unreadable-[0-9T-]+Z$/);
    expect(path.dirname(kept)).toBe(path.dirname(configPath));
    expect(kept).not.toBe(configPath);
    const written = JSON.parse(vi.mocked(fs.writeFileSync).mock.calls[0][1] as string);
    expect(Object.keys(written.mcpServers)).toEqual([MCP_SERVER_NAME]);
    expect(vi.mocked(fs.copyFileSync).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(fs.writeFileSync).mock.invocationCallOrder[0],
    );
  });

  it("adds Jasper beside the user's servers, replacing nothing, when the file was fixed after the warning", () => {
    vi.mocked(fs.readFileSync).mockReturnValue('{ "mcpServers": { "other": {} } }');

    const { keptPath } = replaceClaudeDesktopConfig('/ext', '/tmp/socket.sock');

    expect(keptPath).toBeUndefined();
    expect(fs.copyFileSync).not.toHaveBeenCalled();
    const written = JSON.parse(vi.mocked(fs.writeFileSync).mock.calls[0][1] as string);
    expect(Object.keys(written.mcpServers).sort()).toEqual([MCP_SERVER_NAME, 'other'].sort());
  });

  it("leaves the file alone when a copy of it can't be made", () => {
    vi.mocked(fs.copyFileSync).mockImplementation(() => {
      throw new Error('EACCES: permission denied');
    });

    expect(() => replaceClaudeDesktopConfig('/ext', '/tmp/socket.sock')).toThrow('EACCES');
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });
});

describe('replacing a JSON file in one step', () => {
  beforeEach(() => {
    resetFileMocks();
  });

  it("writes a file that doesn't exist yet at its own path, with default permissions", () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    replaceJsonFile('/cfg/new.json', { a: 1 });

    const [tmpPath, , options] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(options).toBeUndefined();
    expect(fs.realpathSync).not.toHaveBeenCalled();
    expect(fs.renameSync).toHaveBeenCalledWith(tmpPath, '/cfg/new.json');
  });

  it('removes its temp file and reports the error when the file cannot be replaced, leaving the original', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => String(p));
    vi.mocked(fs.statSync).mockReturnValue({ mode: 0o100644 } as fs.Stats);
    vi.mocked(fs.renameSync).mockImplementation(() => {
      throw new Error('EXDEV: cross-device link not permitted');
    });

    expect(() => replaceJsonFile('/cfg/old.json', { a: 1 })).toThrow('EXDEV');

    const [tmpPath] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(tmpPath).not.toBe('/cfg/old.json');
    expect(fs.unlinkSync).toHaveBeenCalledWith(tmpPath);
  });

  it("sets the new file's permissions itself, so the umask or a leftover temp file can't change them", () => {
    vi.mocked(fs.statSync).mockReturnValue({ mode: 0o100644 } as fs.Stats);

    replaceJsonFile('/cfg/old.json', { a: 1 });

    const [tmpPath] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(fs.chmodSync).toHaveBeenCalledWith(tmpPath, 0o644);
    expect(vi.mocked(fs.chmodSync).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(fs.renameSync).mock.invocationCallOrder[0],
    );
  });

  it('leaves a file the user made read-only to refuse the write, as a direct write does, rather than renaming over it', () => {
    vi.mocked(fs.statSync).mockReturnValue({ mode: 0o100444 } as fs.Stats);
    vi.mocked(fs.writeFileSync).mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });

    expect(() => replaceJsonFile('/cfg/old.json', { a: 1 })).toThrow('EACCES');

    expect(vi.mocked(fs.writeFileSync).mock.calls.map(([p]) => p)).toEqual(['/cfg/old.json']);
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it("writes the file in place when it can't be replaced by renaming (Windows holding it open)", () => {
    vi.mocked(fs.renameSync).mockImplementation(() => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    });

    expect(() => replaceJsonFile('/cfg/old.json', { a: 1 })).not.toThrow();

    const [tmpPath] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(fs.unlinkSync).toHaveBeenCalledWith(tmpPath);
    expect(vi.mocked(fs.writeFileSync).mock.calls[1][0]).toBe('/cfg/old.json');
    expect(JSON.parse(vi.mocked(fs.writeFileSync).mock.calls[1][1] as string)).toEqual({ a: 1 });
  });

  it("writes the file in place when it can't make a temp file beside it (a folder it can't write)", () => {
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });

    expect(() => replaceJsonFile('/cfg/old.json', { a: 1 })).not.toThrow();

    expect(vi.mocked(fs.writeFileSync).mock.calls[1][0]).toBe('/cfg/old.json');
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it("writes through a symlink whose target doesn't exist yet, keeping the link", () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.lstatSync).mockReturnValue({ isSymbolicLink: () => true } as fs.Stats);
    vi.mocked(fs.readlinkSync).mockReturnValue('../dotfiles/config.json');

    const link = path.join('home', 'u', 'cfg', 'config.json');

    replaceJsonFile(link, { a: 1 });

    // path.resolve, so the expected target has this platform's form (a drive and \ on Windows).
    const linkTarget = path.resolve(path.dirname(link), '../dotfiles/config.json');
    const [tmpPath] = vi.mocked(fs.writeFileSync).mock.calls[0];
    expect(fs.renameSync).toHaveBeenCalledWith(tmpPath, linkTarget);
    expect(path.basename(path.dirname(linkTarget))).toBe('dotfiles');
  });
});
