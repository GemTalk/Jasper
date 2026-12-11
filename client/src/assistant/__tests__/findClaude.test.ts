import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ClaudeSearch,
  askLoginShell,
  claudeFromShellOutput,
  describeClaude,
  findClaude,
  installFolders,
  realFiles,
} from '../findClaude';

const EXTENSION = '/Users/ann/.vscode/extensions/anthropic.claude-code-2.1.259-darwin-arm64';
const NODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron';

interface FakeDisk {
  programs: string[];
  dirs?: Record<string, string[]>;
  texts?: Record<string, string>;
  links?: Record<string, string>;
}

/** A search on a Mac whose disk holds only `disk`. */
function mac(disk: FakeDisk, over: Partial<ClaudeSearch> = {}): ClaudeSearch {
  return {
    setting: '',
    pathEnv: '/usr/bin:/Users/ann/bin',
    home: '/Users/ann',
    platform: 'darwin',
    extensionPath: EXTENSION,
    nodePath: NODE,
    files: {
      isProgram: (file) => disk.programs.includes(file),
      listDir: (dir) => disk.dirs?.[dir] ?? [],
      readText: (file) => disk.texts?.[file],
      realpath: (file) => disk.links?.[file] ?? file,
    },
    ...over,
  };
}

/** A search on Windows whose disk holds only `disk`. */
function windows(disk: FakeDisk, over: Partial<ClaudeSearch> = {}): ClaudeSearch {
  return mac(disk, {
    platform: 'win32',
    home: 'C:\\Users\\ann',
    pathEnv: 'C:\\Windows;C:\\tools',
    appData: 'C:\\Users\\ann\\AppData\\Roaming',
    localAppData: 'C:\\Users\\ann\\AppData\\Local',
    extensionPath: undefined,
    nodePath: 'C:\\VSCode\\Code.exe',
    ...over,
  });
}

/** Every file `search` looks at, in order, on a disk with no Claude Code. */
function looksAt(search: ClaudeSearch): string[] {
  const looked: string[] = [];
  findClaude({ ...search, files: { ...search.files, isProgram: (f) => !looked.push(f) } });
  return looked;
}

describe('finding the Claude Code the assistant runs', () => {
  it('uses the one on the PATH, in PATH order, before any other', () => {
    const found = findClaude(
      mac({
        programs: [
          '/Users/ann/bin/claude',
          '/Users/ann/.local/bin/claude',
          `${EXTENSION}/resources/native-binary/claude`,
        ],
      }),
    );

    expect(found).toMatchObject({ path: '/Users/ann/bin/claude', from: 'path' });
  });

  it("looks in the folders Claude Code's installers use when none is on the PATH", () => {
    expect(findClaude(mac({ programs: ['/Users/ann/.local/bin/claude'] }))).toMatchObject({
      path: '/Users/ann/.local/bin/claude',
      from: 'installFolder',
    });
    expect(findClaude(mac({ programs: ['/opt/homebrew/bin/claude'] }))).toMatchObject({
      path: '/opt/homebrew/bin/claude',
      from: 'installFolder',
    });
  });

  it('finds an npm install under nvm, in the newest Node version that has one', () => {
    const nvm = '/Users/ann/.nvm/versions/node/';
    const disk = {
      programs: [`${nvm}v9.11.2/bin/claude`, `${nvm}v20.1.0/bin/claude`],
      dirs: { [nvm]: ['v9.11.2', 'v22.3.0', 'v20.1.0'] },
    };

    expect(findClaude(mac(disk))).toMatchObject({ path: `${nvm}v20.1.0/bin/claude` });
  });

  it('finds an npm install under asdf, in the newest Node version that has one', () => {
    const asdf = '/Users/ann/.asdf/installs/nodejs/';
    const disk = {
      programs: [`${asdf}18.0.0/bin/claude`, `${asdf}22.3.0/bin/claude`],
      dirs: { [asdf]: ['18.0.0', '22.3.0'] },
    };

    expect(findClaude(mac(disk, { pathEnv: '' }))).toMatchObject({
      path: `${asdf}22.3.0/bin/claude`,
      from: 'installFolder',
    });
  });

  it('finds an npm install under asdf in the folder ASDF_DATA_DIR names', () => {
    const disk = {
      programs: ['/opt/asdf/installs/nodejs/22.3.0/bin/claude'],
      dirs: { '/opt/asdf/installs/nodejs/': ['22.3.0'] },
    };

    expect(findClaude(mac(disk, { pathEnv: '', asdfDataDir: '/opt/asdf' }))).toMatchObject({
      path: '/opt/asdf/installs/nodejs/22.3.0/bin/claude',
    });
  });

  it("passes over an asdf shim from the login shell, which can't run without asdf on the PATH", () => {
    const shim = '/Users/ann/.asdf/shims/claude';
    const disk = { programs: [shim, `${EXTENSION}/resources/native-binary/claude`] };

    expect(findClaude(mac(disk, { pathEnv: '', shellPath: shim }))).toMatchObject({
      from: 'extension',
    });
  });

  it("starts a version manager's shim by its own name, which tells the shim what to run", () => {
    const shim = '/Users/ann/.volta/bin/claude';
    const disk = { programs: [shim], links: { [shim]: '/Users/ann/.volta/bin/volta-shim' } };

    expect(findClaude(mac(disk, { pathEnv: '' }))).toMatchObject({
      path: shim,
      command: shim,
      prefix: [],
      viaNode: false,
    });
  });

  it('falls back to the copy inside the Claude Code VS Code extension', () => {
    const found = findClaude(mac({ programs: [`${EXTENSION}/resources/native-binary/claude`] }));

    expect(found).toMatchObject({
      path: `${EXTENSION}/resources/native-binary/claude`,
      from: 'extension',
    });
  });

  it("prefers what the login shell runs to the extension's copy", () => {
    const disk = {
      programs: ['/Users/ann/tools/claude', `${EXTENSION}/resources/native-binary/claude`],
    };

    expect(findClaude(mac(disk, { shellPath: '/Users/ann/tools/claude' }))).toMatchObject({
      path: '/Users/ann/tools/claude',
      from: 'loginShell',
    });
  });

  it('finds nothing when there is no Claude Code anywhere', () => {
    expect(
      findClaude(mac({ programs: [] }, { pathEnv: undefined, extensionPath: undefined })),
    ).toBeUndefined();
  });

  it('uses the setting first, reading ~ as the home directory', () => {
    const disk = { programs: ['/Users/ann/tools/claude', '/usr/bin/claude'] };

    expect(findClaude(mac(disk, { setting: '~/tools/claude' }))).toMatchObject({
      path: '/Users/ann/tools/claude',
      from: 'setting',
    });
  });

  it('reads a relative setting from the home directory', () => {
    const disk = { programs: ['/Users/ann/tools/claude'] };

    expect(findClaude(mac(disk, { setting: 'tools/claude' }))).toMatchObject({
      path: '/Users/ann/tools/claude',
    });
  });

  it("reads ~ in the login shell's answer as the home directory", () => {
    const disk = { programs: ['/Users/ann/tools/claude'] };

    expect(findClaude(mac(disk, { pathEnv: '', shellPath: '~/tools/claude' }))).toMatchObject({
      path: '/Users/ann/tools/claude',
      from: 'loginShell',
    });
  });

  it('finds nothing when the setting names no program, rather than running another Claude', () => {
    expect(
      findClaude(mac({ programs: ['/usr/bin/claude'] }, { setting: '/gone/claude' })),
    ).toBeUndefined();
  });

  it('starts a native program itself', () => {
    expect(findClaude(mac({ programs: ['/usr/bin/claude'] }))).toMatchObject({
      command: '/usr/bin/claude',
      prefix: [],
      viaNode: false,
    });
  });

  it("starts an older npm install's script with VS Code's own Node, so none need be installed", () => {
    const cli = '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js';
    const disk = { programs: ['/usr/local/bin/claude'], links: { '/usr/local/bin/claude': cli } };

    expect(findClaude(mac(disk, { pathEnv: '' }))).toMatchObject({
      command: NODE,
      prefix: [cli],
      viaNode: true,
    });
  });

  it('looks in every folder it names to the user, on a Mac', () => {
    const disk = {
      programs: [],
      dirs: {
        '/Users/ann/.nvm/versions/node/': ['v22.3.0'],
        '/Users/ann/.asdf/installs/nodejs/': ['v22.3.0'],
      },
    };

    const looked = looksAt(mac(disk, { pathEnv: '', extensionPath: undefined }));

    expect(looked).toEqual(
      installFolders('darwin').map(
        (dir) => dir.replace(/^~/, '/Users/ann').replace(/\*/g, 'v22.3.0') + '/claude',
      ),
    );
  });

  it('looks in every folder it names to the user, on Windows', () => {
    const looked = looksAt(windows({ programs: [] }, { pathEnv: '' }));

    expect(looked).toEqual(
      installFolders('win32').flatMap((dir) => {
        const real = dir
          .replace('%USERPROFILE%', 'C:\\Users\\ann')
          .replace('%APPDATA%', 'C:\\Users\\ann\\AppData\\Roaming')
          .replace('%LOCALAPPDATA%', 'C:\\Users\\ann\\AppData\\Local');
        return [`${real}\\claude.exe`, `${real}\\claude.cmd`];
      }),
    );
  });

  it("can be set only in the user's own settings, never by a workspace it opens", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as { contributes: { configuration: { properties: Record<string, { scope?: string }> }[] } };

    const setting = pkg.contributes.configuration
      .map((section) => section.properties['jasper.assistant.claudePath'])
      .find((s) => s);

    expect(setting?.scope).toBe('machine');
  });

  it("names the same folders in the setting's description as it looks in", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as {
      contributes: {
        configuration: { properties: Record<string, { markdownDescription?: string }> }[];
      };
    };
    const description = pkg.contributes.configuration
      .map((section) => section.properties['jasper.assistant.claudePath'])
      .find((setting) => setting)!.markdownDescription!;

    const named = [...description.matchAll(/`([^`]+)`/g)]
      .map((m) => m[1])
      .filter((s) => /[/\\]/.test(s));

    expect(named).toEqual([...installFolders('darwin'), ...installFolders('win32')]);
  });
});

describe('finding Claude Code on Windows', () => {
  it("finds the native installer's claude.exe in the user's .local\\bin", () => {
    const found = findClaude(windows({ programs: ['C:\\Users\\ann\\.local\\bin\\claude.exe'] }));

    expect(found).toMatchObject({
      path: 'C:\\Users\\ann\\.local\\bin\\claude.exe',
      command: 'C:\\Users\\ann\\.local\\bin\\claude.exe',
      from: 'installFolder',
    });
  });

  it("starts the program an npm install's claude.cmd names, not the .cmd, which needs a shell", () => {
    const npm = 'C:\\Users\\ann\\AppData\\Roaming\\npm';
    const shim =
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\n' +
      'CALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n';
    const disk = { programs: [`${npm}\\claude.cmd`], texts: { [`${npm}\\claude.cmd`]: shim } };

    expect(findClaude(windows(disk))).toMatchObject({
      path: `${npm}\\claude.cmd`,
      command: `${npm}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`,
      prefix: [],
      from: 'installFolder',
    });
  });

  it("runs an older npm install's script with VS Code's own Node, not the node.exe its .cmd tries first", () => {
    const shim =
      'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n' +
      '"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';
    const disk = { programs: ['C:\\tools\\claude.cmd'], texts: { 'C:\\tools\\claude.cmd': shim } };

    expect(findClaude(windows(disk))).toMatchObject({
      command: 'C:\\VSCode\\Code.exe',
      prefix: ['C:\\tools\\node_modules\\@anthropic-ai\\claude-code\\cli.js'],
      viaNode: true,
      from: 'path',
    });
  });

  it('passes over a claude.cmd it cannot read, to the next place it looks', () => {
    const disk = {
      programs: ['C:\\tools\\claude.cmd', 'C:\\Users\\ann\\.local\\bin\\claude.exe'],
    };

    expect(findClaude(windows(disk))).toMatchObject({
      path: 'C:\\Users\\ann\\.local\\bin\\claude.exe',
    });
  });

  it("finds the extension's claude.exe", () => {
    const ext = 'C:\\Users\\ann\\.vscode\\extensions\\anthropic.claude-code-2.1.259-win32-x64';
    const disk = { programs: [`${ext}\\resources\\native-binary\\claude.exe`] };

    expect(findClaude(windows(disk, { extensionPath: ext }))).toMatchObject({ from: 'extension' });
  });
});

describe("asking the user's login shell where Claude Code is", () => {
  it('reads the path it prints', () => {
    expect(claudeFromShellOutput('/Users/ann/.local/bin/claude\n')).toBe(
      '/Users/ann/.local/bin/claude',
    );
  });

  it('reads the path out of an alias, quoted or not', () => {
    expect(claudeFromShellOutput("alias claude='~/.claude/local/claude'\n")).toBe(
      '~/.claude/local/claude',
    );
    expect(claudeFromShellOutput('alias claude="/Users/ann/My Tools/claude"')).toBe(
      '/Users/ann/My Tools/claude',
    );
    expect(claudeFromShellOutput('alias claude=/usr/local/bin/claude')).toBe(
      '/usr/local/bin/claude',
    );
  });

  it('keeps a path with spaces whole', () => {
    expect(claudeFromShellOutput('/Users/ann/My Tools/claude\n')).toBe(
      '/Users/ann/My Tools/claude',
    );
  });

  it('finds nothing in an answer that is not a path', () => {
    expect(claudeFromShellOutput('claude: shell function')).toBeUndefined();
  });

  it('ignores what the start-up files print before it', () => {
    expect(claudeFromShellOutput('Welcome back!\nnvm: using v22\n/usr/local/bin/claude')).toBe(
      '/usr/local/bin/claude',
    );
  });

  it('finds nothing when the shell knows no claude', () => {
    expect(claudeFromShellOutput('')).toBeUndefined();
  });

  it('answers nothing when the shell cannot run, rather than failing', async () => {
    expect(await askLoginShell(path.join(__dirname, 'no-such-shell'))).toEqual({
      path: undefined,
      timedOut: false,
    });
  });

  it('reads what a real shell prints, past its start-up chatter', async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-shell-'));
    const shell = path.join(dir, 'fake-shell');
    fs.writeFileSync(shell, '#!/bin/sh\necho "Welcome back"\necho "/opt/My Tools/claude"\n');
    fs.chmodSync(shell, 0o755);

    const answer = await askLoginShell(shell);

    expect(answer).toEqual({ path: '/opt/My Tools/claude', timedOut: false });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('gives up on a shell that takes too long', async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-shell-'));
    const shell = path.join(dir, 'slow-shell');
    fs.writeFileSync(shell, '#!/bin/sh\nsleep 5\necho /usr/bin/claude\n');
    fs.chmodSync(shell, 0o755);

    const answer = await askLoginShell(shell, 200);

    expect(answer).toEqual({ path: undefined, timedOut: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stops waiting on time for an interactive shell, which ignores a polite request to stop', async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-shell-'));
    const shell = path.join(dir, 'interactive-shell');
    fs.writeFileSync(
      shell,
      "#!/bin/sh\nexec /bin/bash --norc --noprofile -i -c 'sleep 3; echo /usr/bin/claude'\n",
    );
    fs.chmodSync(shell, 0o755);
    const start = Date.now();

    const answer = await askLoginShell(shell, 300);

    expect(answer).toEqual({ path: undefined, timedOut: true });
    expect(Date.now() - start).toBeLessThan(1500);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("doesn't wait for an answer to a start-up file's question", async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-shell-'));
    const shell = path.join(dir, 'asking-shell');
    fs.writeFileSync(shell, '#!/bin/sh\nread answer\necho /usr/bin/claude\n');
    fs.chmodSync(shell, 0o755);

    const answer = await askLoginShell(shell, 5_000);

    expect(answer).toEqual({ path: '/usr/bin/claude', timedOut: false });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('the real disk the search reads', () => {
  it('counts a runnable file as a program, and a folder or a missing file as none', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-claude-'));
    const program = path.join(dir, 'claude');
    fs.writeFileSync(program, '#!/bin/sh\n');
    fs.chmodSync(program, 0o755);

    expect(realFiles.isProgram(program)).toBe(true);
    expect(realFiles.isProgram(dir)).toBe(false);
    expect(realFiles.isProgram(path.join(dir, 'gone'))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("doesn't count a file it can't run as a program", (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows has no execute permission to check');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-claude-'));
    const notes = path.join(dir, 'claude');
    fs.writeFileSync(notes, 'not a program');
    fs.chmodSync(notes, 0o644);

    expect(realFiles.isProgram(notes)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists only the folders in a folder, and nothing for one that is missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-claude-'));
    fs.mkdirSync(path.join(dir, 'v22.3.0'));
    fs.writeFileSync(path.join(dir, 'README'), '');

    expect(realFiles.listDir(dir)).toEqual(['v22.3.0']);
    expect(realFiles.listDir(path.join(dir, 'gone'))).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('follows a link to the file it names, and leaves a missing file as it is', (ctx) => {
    if (process.platform === 'win32') ctx.skip('Making a link needs extra rights on Windows');
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-claude-')));
    fs.writeFileSync(path.join(dir, 'cli.js'), '');
    fs.symlinkSync(path.join(dir, 'cli.js'), path.join(dir, 'claude'));

    expect(realFiles.realpath(path.join(dir, 'claude'))).toBe(path.join(dir, 'cli.js'));
    expect(realFiles.realpath(path.join(dir, 'gone'))).toBe(path.join(dir, 'gone'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('saying which Claude Code the chat uses', () => {
  it('says in the chat where it came from', () => {
    const found = {
      path: '/x/claude',
      from: 'extension' as const,
      command: '/x/claude',
      prefix: [],
      viaNode: false,
    };

    expect(describeClaude(found)).toBe(
      'Using Claude Code at /x/claude (from the Claude Code VS Code extension).',
    );
  });
});
