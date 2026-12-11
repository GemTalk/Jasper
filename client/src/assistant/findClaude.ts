// Where the Jasper Assistant finds the Claude Code program it runs, and how to start it.
//
// A user can have Claude Code without a `claude` on VS Code's PATH: the Claude Code VS Code
// extension carries its own copy and never puts it there; a Mac app started from the Dock gets
// the login shell's PATH only if reading it finishes in time (a slow nvm set-up does not); and a
// Node version manager keeps an npm install in a folder of its own.

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';

export const CLAUDE_PATH_SETTING = 'jasper.assistant.claudePath';
export const CLAUDE_CODE_EXTENSION_ID = 'anthropic.claude-code';
export const CLAUDE_INSTALL_URL = 'https://code.claude.com/docs/en/setup';

export type ClaudeSource = 'setting' | 'path' | 'installFolder' | 'loginShell' | 'extension';

export interface FoundClaude {
  path: string;
  from: ClaudeSource;
  /** What to start, and the arguments in front of Claude Code's own. */
  command: string;
  prefix: string[];
  /** The command is VS Code's own Node, running an npm install's script. */
  viaNode: boolean;
}

export interface ClaudeFiles {
  isProgram: (file: string) => boolean;
  /** Folders' names in `dir`; none when it can't be read. */
  listDir: (dir: string) => string[];
  /** Undefined when it can't be read. */
  readText: (file: string) => string | undefined;
  realpath: (file: string) => string;
}

export interface ClaudeSearch {
  /** The setting's value, as the user wrote it. */
  setting: string;
  /** The PATH VS Code was started with. */
  pathEnv: string | undefined;
  home: string;
  platform: NodeJS.Platform;
  /** `%APPDATA%` and `%LOCALAPPDATA%`, on Windows. */
  appData?: string;
  localAppData?: string;
  /** `$ASDF_DATA_DIR`, when it moves asdf's folder from `~/.asdf`. */
  asdfDataDir?: string;
  /** What the user's login shell runs as `claude`, when it was asked. */
  shellPath?: string;
  /** The Claude Code VS Code extension's folder, when it is installed and looked in. */
  extensionPath?: string;
  /** VS Code's own Node, for an npm install that is a script. */
  nodePath: string;
  files: ClaudeFiles;
}

/** The folders Claude Code is usually installed in, by its installers or by npm under a Node
 *  version manager, as the user would write them; `*` is every version, newest first. The
 *  setting's description in package.json names the same folders (a test keeps them together). */
export function installFolders(platform: NodeJS.Platform): string[] {
  return platform === 'win32'
    ? ['%USERPROFILE%\\.local\\bin', '%APPDATA%\\npm', '%LOCALAPPDATA%\\Volta\\bin']
    : [
        '~/.local/bin',
        '~/.claude/local',
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '~/.nvm/versions/node/*/bin',
        '~/.volta/bin',
        '~/.npm-global/bin',
        '~/.asdf/installs/nodejs/*/bin',
        '~/.bun/bin',
      ];
}

/** A file this user can run. */
export function isProgram(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export const realFiles: ClaudeFiles = {
  isProgram,
  listDir: (dir) => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return [];
    }
  },
  readText: (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
  },
  realpath: (file) => {
    try {
      return fs.realpathSync(file);
    } catch {
      return file;
    }
  },
};

/** `v22.3.0` before `v9.11.2`: newest first. */
function byVersionDescending(a: string, b: string): number {
  const nums = (v: string) => v.replace(/^v/, '').split('.').map(Number);
  const [x, y] = [nums(a), nums(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] || 0) - (x[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** How to start `file`, or undefined when it can't be started. npm installs Claude Code as a
 *  native program today, but older versions are a Node script; on Windows npm adds a `claude.cmd`
 *  that names either, and Node starts no `.cmd` without a shell, whose quoting would mangle the
 *  arguments (a JSON config and a long prompt), so the program it names is started instead.
 *  A link is followed only to spot a script: a program is started by its own name, because
 *  Volta's shims are all links to one program that reads its name to know what to run. */
function howToRun(
  file: string,
  search: ClaudeSearch,
): Pick<FoundClaude, 'command' | 'prefix' | 'viaNode'> | undefined {
  let target = search.platform === 'win32' ? file : search.files.realpath(file);
  if (/\.cmd$/i.test(file)) {
    const named = [
      ...(search.files.readText(file) ?? '').matchAll(/"%dp0%\\([^"]+\.(?:exe|js))"/gi),
    ]
      .map((m) => m[1])
      .filter((t) => !/(^|\\)node\.exe$/i.test(t));
    if (!named.length) return undefined;
    target = path.win32.join(path.win32.dirname(file), named[named.length - 1]);
  }
  if (/\.js$/i.test(target)) return { command: search.nodePath, prefix: [target], viaNode: true };
  return { command: /\.cmd$/i.test(file) ? target : file, prefix: [], viaNode: false };
}

/** The Claude Code to run: the setting's, else the first `claude` on the PATH, in the folders it
 *  is usually installed in, from the login shell, or in the Claude Code extension; undefined when
 *  there is none. A setting naming no program finds nothing, rather than quietly running a
 *  different Claude. */
export function findClaude(search: ClaudeSearch): FoundClaude | undefined {
  const windows = search.platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const programs = windows ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const asdf = search.asdfDataDir || p.join(search.home, '.asdf');
  const expand = (s: string) =>
    s
      .replace(/^~\/\.asdf(?=\/)/, asdf)
      .replace(/^~(?=$|[/\\])/, search.home)
      .replace('%USERPROFILE%', search.home)
      .replace('%APPDATA%', search.appData ?? p.join(search.home, 'AppData', 'Roaming'))
      .replace('%LOCALAPPDATA%', search.localAppData ?? p.join(search.home, 'AppData', 'Local'));
  const found = (file: string, from: ClaudeSource): FoundClaude | undefined => {
    if (!search.files.isProgram(file)) return undefined;
    const run = howToRun(file, search);
    return run && { path: file, from, ...run };
  };

  const setting = search.setting.trim();
  if (setting) {
    // Relative to the home folder: spawn's own folder is the workspace's, not the one checked here.
    const file = expand(setting);
    return found(p.isAbsolute(file) ? file : p.join(search.home, file), 'setting');
  }

  const folders = installFolders(search.platform).flatMap((dir) => {
    const [before, after] = expand(dir).split('*');
    if (after === undefined) return [before];
    return search.files
      .listDir(before)
      .sort(byVersionDescending)
      .map((version) => before + version + after);
  });
  const inEach = (dirs: string[], from: ClaudeSource) =>
    dirs.flatMap((dir) =>
      programs.map((name): [string, ClaudeSource] => [p.join(dir, name), from]),
    );
  const candidates = [
    ...inEach(
      (search.pathEnv ?? '').split(windows ? ';' : ':').filter((dir) => dir),
      'path',
    ),
    ...inEach(folders, 'installFolder'),
  ];
  // An asdf shim runs `asdf`, which a Mac app started from the Dock can't find; the install
  // folders above already hold what it would run.
  const shellPath = search.shellPath && expand(search.shellPath);
  if (shellPath && p.dirname(shellPath) !== p.join(asdf, 'shims')) {
    candidates.push([shellPath, 'loginShell']);
  }
  // Its folder name carries the extension's version, so it is looked up each time.
  if (search.extensionPath) {
    candidates.push([
      p.join(search.extensionPath, 'resources', 'native-binary', programs[0]),
      'extension',
    ]);
  }
  for (const [file, from] of candidates) {
    const hit = found(file, from);
    if (hit) return hit;
  }
  return undefined;
}

/** The program's path in what `command -v claude` printed in a login shell, after whatever the
 *  shell's start-up files printed first: a path (spaces and all), or an alias's value. */
export function claudeFromShellOutput(output: string): string | undefined {
  const lines = output.trim().split('\n');
  const last = lines[lines.length - 1].trim();
  const alias = /^alias claude=(?:'([^']*)'|"([^"]*)"|(\S+))$/.exec(last);
  const answer = alias ? (alias[1] ?? alias[2] ?? alias[3]) : last;
  return /^[/~]/.test(answer) ? answer : undefined;
}

export const LOGIN_SHELL_TIMEOUT_MS = 10_000;

export interface LoginShellAnswer {
  path: string | undefined;
  /** Its start-up files were still running when the time ran out. */
  timedOut: boolean;
}

/** Ask the user's login shell, which reads their start-up files, where `claude` is. Not used on
 *  Windows, where programs don't come from a shell's start-up files. */
export function askLoginShell(
  shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'),
  timeoutMs = LOGIN_SHELL_TIMEOUT_MS,
): Promise<LoginShellAnswer> {
  return new Promise((resolve) => {
    const child = execFile(
      shell,
      ['-ilc', 'command -v claude'],
      // An interactive shell ignores SIGTERM, so the default signal would wait out a hung start-up.
      { timeout: timeoutMs, killSignal: 'SIGKILL' },
      (err, stdout) =>
        resolve({
          path: err ? undefined : claudeFromShellOutput(String(stdout)),
          timedOut: !!err?.killed,
        }),
    );
    // A start-up file that asks something (oh-my-zsh's update prompt) reads no answer, rather
    // than holding the search until the time-out.
    child.stdin?.end();
  });
}

/** Where a found Claude Code came from, for the chat. */
export function describeClaude(found: FoundClaude): string {
  const where: Record<ClaudeSource, string> = {
    setting: `the \`${CLAUDE_PATH_SETTING}\` setting`,
    path: 'the PATH',
    installFolder: 'a folder Claude Code is usually installed in',
    loginShell: 'your login shell',
    extension: 'the Claude Code VS Code extension',
  };
  return `Using Claude Code at ${found.path} (from ${where[found.from]}).`;
}
