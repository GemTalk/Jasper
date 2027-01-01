import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { DatabaseYaml, GemStoneDatabase } from './sysadminTypes';
import { needsWsl, getWslInfo, wslDriveRoot, wslPathToWindows, wslExecSync } from './wslBridge';
import { appendSysadmin } from './sysadminChannel';
import { shellQuote } from './shellQuote';
import { messageOf } from './messageOf';
import {
  isWslUncPath,
  toWslPath,
  wslExistsSync,
  wslIsDirectory,
  wslIsSymlink,
  wslReaddirSync,
  wslReadFileSync,
} from './wslFs';

export interface ExtractedVersionInfo {
  version: string;
  isLocal: boolean;
}

function parseExtractedRows(out: string, prefix: string, suffix: string): ExtractedVersionInfo[] {
  const result: ExtractedVersionInfo[] = [];
  for (const line of out.split('\n')) {
    const trimmed = line.replace(/\r$/, '').trim();
    if (!trimmed) continue;
    const [type, name] = trimmed.split('\t');
    if (!name || !name.startsWith(prefix) || !name.endsWith(suffix)) continue;
    if (type !== 'd' && type !== 'l') continue;
    result.push({
      version: name.slice(prefix.length, -suffix.length),
      isLocal: type === 'l',
    });
  }
  result.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return result;
}

/**
 * The folder `gemstone.rootPath` names cannot be used. The message names the
 * setting, so the user knows what to change, and callers that show it offer
 * to choose another folder.
 */
export class RootPathError extends Error {
  constructor(
    readonly folder: string,
    reason: string,
  ) {
    super(
      `Jasper can't use the GemStone folder ${folder}, set in gemstone.rootPath: ${reason}. ` +
        'Choose a folder on this computer that you can write to, then try again.',
    );
    this.name = 'RootPathError';
  }
}

const CANNOT_WRITE = 'you have no permission to write into it';
const NOT_FULL_PATH = 'it is not a full path; start it with ~ or /, or a drive letter on Windows';
const ON_NETWORK_SHARE =
  'it is a network share, and WSL, where GemStone runs, cannot reach one; choose a folder on a drive of this computer';
const driveNotInWsl = (drive: string) =>
  `WSL, where GemStone runs, cannot see drive ${drive.toUpperCase()}:, and it never sees a mapped network drive`;
const inOtherDistro = (distro: string, defaultDistro: string) =>
  `it is in the WSL distro ${distro}, but Jasper runs GemStone in ${defaultDistro}, WSL's ` +
  `default; choose a folder in ${defaultDistro}, or a Windows folder`;
/**
 * How the folder check run in WSL ends when the folder is the problem. Any other
 * failure is WSL's own (not starting, timed out), and is not blamed on the folder.
 */
const FOLDER_CHECK = { noDrive: 21, cannotCreate: 22, cannotWrite: 23 } as const;

/** Used when the setting is missing, and when it is set but empty. */
export const DEFAULT_ROOT_PATH = '~/Documents/GemStone';

/**
 * `C:\\…`, `C:/…` or `\\\\server\\…`. Node on Windows already reads these as full
 * paths; this lets tests that fake Windows on Linux do the same. Elsewhere such a
 * path is relative, and is refused as one.
 */
function isWindowsStylePath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

/**
 * Create `dir` if it is missing, and check it is a folder Jasper can write to.
 * A relative path is refused rather than resolved against whatever folder VS
 * Code happened to start in.
 */
function ensureWritableFolder(dir: string): void {
  if (!path.isAbsolute(dir) && !(process.platform === 'win32' && isWindowsStylePath(dir))) {
    throw new RootPathError(dir, NOT_FULL_PATH);
  }
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(dir);
  } catch (e) {
    // Every later existence check would read VS Code's refusal as "not there".
    const blocked = uncHostBlocked(e);
    if (blocked) throw new RootPathError(dir, blocked);
    // Otherwise missing, or a link to something missing: told apart below.
  }
  if (!stat && isLink(dir))
    throw new RootPathError(dir, "it is a link to a folder that isn't there");
  if (stat && !stat.isDirectory()) throw new RootPathError(dir, 'it is a file, not a folder');
  try {
    if (!stat) makeFolders(dir);
    // A real write, not fs.accessSync: on Windows that ignores a folder's ACL.
    fs.rmdirSync(fs.mkdtempSync(path.join(dir, '.jasper-write-check-')));
  } catch (e) {
    throw new RootPathError(dir, folderFailure(e, stat !== undefined));
  }
}

/**
 * VS Code refuses a `\\\\server\\…` path whose server is not in its
 * `security.allowedUNCHosts` setting ("UNC host 'server' access is not allowed").
 * The reason to give for that, or undefined for any other error.
 */
function uncHostBlocked(e: unknown): string | undefined {
  const host = /UNC host '([^']*)' access is not allowed/.exec(String((e as Error)?.message))?.[1];
  return host === undefined
    ? undefined
    : `VS Code is not allowed to reach the server ${host}; add ${host} to the ` +
        'security.allowedUNCHosts setting, or choose a folder on this computer';
}

function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Create `dir` and any missing folders above it, one level at a time.
 * `fs.mkdirSync(..., { recursive: true })` never returns for some paths it
 * cannot create (measured: anywhere under /proc on Linux), which would hang
 * the extension host.
 */
function makeFolders(dir: string): void {
  const missing: string[] = [];
  let p = dir;
  while (!fs.existsSync(p)) {
    missing.push(p);
    const parent = path.dirname(p);
    if (parent === p) throw Object.assign(new Error(`no such drive: ${p}`), { code: 'ENOENT' });
    p = parent;
  }
  if (!fs.statSync(p).isDirectory()) {
    throw Object.assign(new Error(`not a directory: ${p}`), { code: 'ENOTDIR' });
  }
  for (const folder of missing.reverse()) fs.mkdirSync(folder);
}

/** Why creating or writing into the folder failed, in words rather than an errno. */
function folderFailure(e: unknown, existed: boolean): string {
  const blocked = uncHostBlocked(e);
  if (blocked) return blocked;
  switch ((e as NodeJS.ErrnoException).code) {
    case 'EACCES':
    case 'EPERM':
      return existed ? CANNOT_WRITE : 'you have no permission to create it';
    case 'ENOTDIR':
      return 'part of the path is a file, not a folder';
    case 'ENOENT':
      return 'the drive or a folder above it is not there';
    case 'EROFS':
      return 'it is on a read-only disk';
    case 'ENOSPC':
      return 'the disk is full';
    default:
      return e instanceof Error ? e.message : String(e);
  }
}

export class SysadminStorage {
  /** The last unreadable-directory line written, so one that has not changed is
   *  not written again on every rescan. A successful read clears it, so the
   *  same failure coming back is written again. */
  private lastUnreadable = '';

  /**
   * The names in a directory, or none. A directory that is there but cannot be
   * opened answers the same as an empty one, and says why once in the log. It
   * used to throw — and one of these scans runs while the extension is
   * activating, so an unreadable root took every GemStone command down with it
   * rather than the listing that wanted it. `existsSync` cannot stand in for
   * this: it answers only whether the path is there.
   */
  private entriesIn(dir: string): string[] {
    try {
      const entries = fs.readdirSync(dir);
      this.lastUnreadable = '';
      return entries;
    } catch (e) {
      // Every caller of this reads the root path, so the setting that names it is
      // the thing to say: it is where a reader goes either to fix the folder or
      // to point Jasper at another one.
      const line =
        `Could not read ${dir} — ${e instanceof Error ? e.message : String(e)}. ` +
        `Jasper lists nothing in it: check the folder's permissions, or set ` +
        `gemstone.rootPath to somewhere it can read.`;
      if (line !== this.lastUnreadable) {
        this.lastUnreadable = line;
        appendSysadmin(line);
      }
      return [];
    }
  }

  /**
   * Why the root path cannot be read, if it cannot. The scans answer "nothing
   * here" for a folder they cannot open, which is what keeps the extension
   * loading — so something has to be able to tell that apart from a folder that
   * is genuinely empty, or the panel offers a New Database that cannot work.
   *
   * Absent is not unreadable: a root that does not exist yet is the ordinary
   * state of a new machine, and creating it is what the panel already offers.
   */
  rootPathProblem(): string | undefined {
    // Under WSL every listing goes through `ls` in the bridge, which answers an
    // empty list for both cases and leaves nothing here to read.
    if (needsWsl()) return undefined;
    const rootPath = this.getRootPath();
    if (!fs.existsSync(rootPath)) return undefined;
    try {
      fs.readdirSync(rootPath);
      return undefined;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  getRootPath(): string {
    const raw = this.rootPathSetting();
    if (needsWsl()) {
      if (isWslUncPath(raw)) return raw;
      // A drive folder too goes through its WSL mount: the database and process
      // code converts back to Linux paths with windowsPathToWsl, which reads only
      // \\wsl$ paths.
      return wslPathToWindows(this.getWslRootPath());
    }
    return raw.replace(/^~/, os.homedir());
  }

  /** Get the root path as a WSL Linux path (for use in WSL commands) */
  getWslRootPath(): string {
    if (!needsWsl()) return this.getRootPath();
    const wslHome = getWslInfo().homeDir || '/root';
    return toWslPath(this.rootPathSetting().replace(/^~/, wslHome));
  }

  private rootPathSetting(): string {
    return this.rootPathSettingIsEmpty() ? DEFAULT_ROOT_PATH : this.rawRootPathSetting();
  }

  /** Clearing the box in Settings stores an empty value, not the default. */
  rootPathSettingIsEmpty(): boolean {
    const value: unknown = this.rawRootPathSetting();
    return typeof value !== 'string' || value.trim() === '';
  }

  private rawRootPathSetting(): string {
    return vscode.workspace.getConfiguration('gemstone').get<string>('rootPath', DEFAULT_ROOT_PATH);
  }

  /**
   * Make sure the root folder is there and can be written to, or throw a
   * {@link RootPathError} naming the setting. Without the write check an
   * unwritable folder only fails once a download is already under way.
   */
  ensureRootPath(): void {
    if (needsWsl()) {
      // Named as the user wrote it: the \\wsl$ form of C:\gs would only puzzle them.
      const setting = this.rootPathSetting();
      if (setting.startsWith('\\\\') && !isWslUncPath(setting)) {
        throw new RootPathError(setting, ON_NETWORK_SHARE);
      }
      if (!this.getWslRootPath().startsWith('/')) throw new RootPathError(setting, NOT_FULL_PATH);
      // Every WSL command runs in the default distro, and the Linux path loses the
      // distro's name, so another distro's folder would be made in the default one.
      const distro = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)/i.exec(setting)?.[1];
      const defaultDistro = getWslInfo().defaultDistro;
      if (distro && defaultDistro && distro.toLowerCase() !== defaultDistro.toLowerCase()) {
        throw new RootPathError(setting, inOtherDistro(distro, defaultDistro));
      }
      // Without this, mkdir -p makes /mnt/z on WSL's own disk for a drive WSL can't see;
      // an empty /mnt/z can be there unmounted, so the mount list is what's asked.
      const drive = /^([A-Za-z]):/.exec(setting)?.[1];
      const driveCheck = drive
        ? `{ grep -qs ${shellQuote(` ${wslDriveRoot()}${drive.toLowerCase()} `)} /proc/mounts || exit ${FOLDER_CHECK.noDrive}; } && `
        : '';
      // Through WSL, so the UNC allowlist plays no part.
      const wslRoot = shellQuote(this.getWslRootPath());
      try {
        wslExecSync(
          `${driveCheck}{ mkdir -p ${wslRoot} ${wslRoot}/locks || exit ${FOLDER_CHECK.cannotCreate}; } && ` +
            `{ test -w ${wslRoot} || exit ${FOLDER_CHECK.cannotWrite}; }`,
        );
      } catch (e) {
        const status = (e as { status?: unknown }).status;
        if (drive && status === FOLDER_CHECK.noDrive) {
          throw new RootPathError(setting, driveNotInWsl(drive));
        }
        if (status === FOLDER_CHECK.cannotCreate) {
          const stderr = String((e as { stderr?: unknown }).stderr ?? '').trim();
          throw new RootPathError(setting, stderr || 'it could not be created');
        }
        if (status === FOLDER_CHECK.cannotWrite) throw new RootPathError(setting, CANNOT_WRITE);
        throw e;
      }
      return;
    }
    const rootPath = this.getRootPath();
    ensureWritableFolder(rootPath);
    ensureWritableFolder(path.join(rootPath, 'locks'));
  }

  /** Returns the platform key for downloads, e.g. "arm64.Darwin" */
  getPlatformKey(): string | undefined {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    // GemStone's Darwin x86_64 build is named "i386.Darwin" for historic reasons.
    if (process.platform === 'darwin') return arch === 'arm64' ? 'arm64.Darwin' : 'i386.Darwin';
    if (process.platform === 'linux') return `${arch}.Linux`;
    if (needsWsl() && getWslInfo().available) {
      const wslArch = getWslInfo().arch || 'x86_64';
      return `${wslArch}.Linux`;
    }
    return undefined;
  }

  /**
   * Whether a GemStone server can run on this machine. GemStone has no Windows server
   * build, so on Windows only WSL gives it one. Without one, no installed server is
   * looked for on disk.
   */
  hasLocalServer(): boolean {
    return this.getPlatformKey() !== undefined;
  }

  /**
   * Returns the platform key used to enumerate available versions.
   * Without a local server (see {@link hasLocalServer}) we still want
   * to list versions so users can download the Windows client distribution.
   * Fall back to the x86_64.Linux listing as the authoritative catalog.
   */
  getCatalogPlatformKey(): string {
    return this.getPlatformKey() ?? 'x86_64.Linux';
  }

  /** Returns the file extension for downloads on this platform */
  getDownloadExtension(): string {
    return process.platform === 'darwin' ? 'dmg' : 'zip';
  }

  /**
   * Returns the product directory suffix, e.g. "-arm64.Darwin". Throws without a local server
   * (see {@link hasLocalServer}), where there is no such folder, rather than answer "-undefined".
   */
  getPlatformSuffix(): string {
    const key = this.getPlatformKey();
    if (key === undefined) {
      throw new Error('No GemStone server can run on this machine: on Windows it needs WSL.');
    }
    return `-${key}`;
  }

  /** Get the GEMSTONE path for a given version */
  getGemstonePath(version: string): string | undefined {
    if (!this.hasLocalServer()) return undefined;
    const suffix = this.getPlatformSuffix();
    const dir = path.join(this.getRootPath(), `GemStone64Bit${version}${suffix}`);
    return wslExistsSync(dir) ? dir : undefined;
  }

  /** Get the GEMSTONE path as a WSL Linux path (for use in WSL commands) */
  getWslGemstonePath(version: string): string | undefined {
    if (!needsWsl()) return this.getGemstonePath(version);
    // Check existence via the UNC path
    if (!this.getGemstonePath(version)) return undefined;
    const suffix = this.getPlatformSuffix();
    return `${this.getWslRootPath()}/GemStone64Bit${version}${suffix}`;
  }

  /** Scan for db-* directories containing database.yaml */
  getDatabases(): GemStoneDatabase[] {
    const rootPath = this.getRootPath();
    const databases = needsWsl()
      ? this.databasesThroughWsl(rootPath)
      : this.databasesInFolder(rootPath);
    return databases.sort((a, b) =>
      a.dirName.localeCompare(b.dirName, undefined, { numeric: true }),
    );
  }

  private databasesInFolder(rootPath: string): GemStoneDatabase[] {
    if (!wslExistsSync(rootPath)) return [];
    const databases: GemStoneDatabase[] = [];
    for (const entry of wslReaddirSync(rootPath)) {
      if (!entry.startsWith('db-')) continue;
      const dbPath = path.join(rootPath, entry);
      if (!wslIsDirectory(dbPath)) continue;
      const config = this.readDatabaseYaml(dbPath);
      if (config) {
        databases.push({ dirName: entry, path: dbPath, config });
      }
    }
    return databases;
  }

  /**
   * The same scan in one WSL command. Each command blocks the extension host for
   * a wsl.exe start, about 100 ms on an idle machine and seconds on a busy one,
   * and a folder at a time took 2 plus 2 per database. As that scan did, a WSL
   * failure reads as no databases; it is logged, so it can be told apart.
   */
  private databasesThroughWsl(rootPath: string): GemStoneDatabase[] {
    const output = this.databaseFoldersThroughWsl(rootPath);
    if (output === undefined) return [];
    const databases: GemStoneDatabase[] = [];
    for (const record of output.split('\x1e').slice(1)) {
      const [dirName, content = ''] = record.split('\x1f');
      const config = this.parseDatabaseYaml(content);
      if (config) databases.push({ dirName, path: path.join(rootPath, dirName), config });
    }
    return databases;
  }

  /**
   * Each db-* folder as RS, its name, US, then its database.yaml (nothing if
   * missing), or undefined if WSL failed. The command ends by printing GS, since
   * WSL now and then drops a short command's output and still reports success
   * (#1090): a reply without it is asked for once more rather than read as no
   * databases. Printing GS last also keeps a final folder without a
   * database.yaml from failing the command and hiding them all.
   */
  private databaseFoldersThroughWsl(rootPath: string): string | undefined {
    const root = shellQuote(this.getWslRootPath());
    const command =
      `test -e ${root} || { printf '\\035'; exit 0; }; for d in ${root}/db-*; do test -d "$d" || continue; ` +
      `printf '\\036%s\\037' "\${d##*/}"; cat "$d/database.yaml" 2>/dev/null; done; printf '\\035'`;
    for (let attempt = 1; attempt <= 2; attempt++) {
      let output: string;
      try {
        output = wslExecSync(command);
      } catch (e) {
        appendSysadmin(`Could not list the databases in ${rootPath}: ${messageOf(e)}`);
        return undefined;
      }
      const end = output.lastIndexOf('\x1d');
      if (end !== -1) return output.slice(0, end);
    }
    appendSysadmin(
      `Could not list the databases in ${rootPath}: WSL's answer came back incomplete twice`,
    );
    return undefined;
  }

  readDatabaseYaml(dbPath: string): DatabaseYaml | undefined {
    const yamlPath = path.join(dbPath, 'database.yaml');
    const content = wslReadFileSync(yamlPath);
    if (content === undefined) return undefined;
    return this.parseDatabaseYaml(content);
  }

  private parseDatabaseYaml(content: string): DatabaseYaml | undefined {
    // Simple YAML parser for our known format
    const field = (name: string): string | undefined =>
      content.match(new RegExp(`^${name}:\\s*"?([^"\\n]+)"?`, 'm'))?.[1];
    const version = field('version');
    const stoneName = field('stoneName');
    const ldiName = field('ldiName');
    const baseExtent = field('baseExtent');
    const registered = field('registered') === 'true';
    if (!version || !stoneName || !ldiName) return undefined;
    // A created database is defined by the extent it was copied from, so a
    // record without one is incomplete and better ignored than half-read. A
    // registered database has no base extent by definition (see
    // registeredDatabase.ts), and requiring one would make every one of them
    // invisible.
    if (!registered && !baseExtent) return undefined;
    if (!registered) return { version, stoneName, ldiName, baseExtent };
    const port = field('netldiPort');
    const netldiPort = port !== undefined && /^\d+$/.test(port) ? parseInt(port, 10) : undefined;
    return {
      version,
      stoneName,
      ldiName,
      registered: true,
      productPath: field('productPath'),
      confPath: field('confPath'),
      globalDir: field('globalDir'),
      ...(netldiPort !== undefined ? { netldiPort } : {}),
    };
  }

  /** Get the next available db-N number within the given directory */
  getNextDbNumber(parentDir?: string): number {
    const dir = parentDir || this.getRootPath();
    let i = 1;
    while (wslExistsSync(path.join(dir, `db-${i}`))) {
      i++;
    }
    return i;
  }

  /** Get extracted version directory names as version strings */
  getExtractedVersions(): string[] {
    return this.getExtractedVersionInfos().map((v) => v.version);
  }

  /** Check if an extracted version directory is a symlink (local version) */
  isLocalVersion(version: string): boolean {
    const match = this.getExtractedVersionInfos().find((v) => v.version === version);
    if (match) return match.isLocal;
    if (!this.hasLocalServer()) return false;
    // Not in the extracted list — fall back to a direct check.
    const suffix = this.getPlatformSuffix();
    const dir = path.join(this.getRootPath(), `GemStone64Bit${version}${suffix}`);
    return wslIsSymlink(dir);
  }

  /**
   * List extracted versions with metadata (local-or-not) in a single WSL call.
   * Results are cached per instance for ~2s so repeated calls within one
   * refresh don't re-spawn wsl.exe. Pass `force: true` to bypass the cache.
   */
  getExtractedVersionInfos(force = false): ExtractedVersionInfo[] {
    const now = Date.now();
    if (!force && this.extractedCache && now - this.extractedCache.at < 2000) {
      return this.extractedCache.value;
    }
    const value = this.loadExtractedVersionInfos();
    this.extractedCache = { value, at: now };
    return value;
  }

  /** Forget any cached extracted-version list. Call after extract/delete/register. */
  invalidateExtractedCache(): void {
    this.extractedCache = undefined;
  }

  private extractedCache?: { value: ExtractedVersionInfo[]; at: number };

  private loadExtractedVersionInfos(): ExtractedVersionInfo[] {
    if (!this.hasLocalServer()) return [];
    const suffix = this.getPlatformSuffix();
    const prefix = 'GemStone64Bit';
    const pattern = `${prefix}*${suffix}`;

    if (needsWsl()) {
      const root = this.getWslRootPath();
      try {
        // %y = type char (d=dir, l=symlink, f=file); %f = basename.
        // One wsl.exe call returns everything we need.
        const out = wslExecSync(
          `find ${shellQuote(root)} -maxdepth 1 -mindepth 1 -name '${pattern}' -printf '%y\\t%f\\n' 2>/dev/null || true`,
        );
        return parseExtractedRows(out, prefix, suffix);
      } catch {
        return [];
      }
    }

    const rootPath = this.getRootPath();
    if (!fs.existsSync(rootPath)) return [];
    const result: ExtractedVersionInfo[] = [];
    for (const entry of this.entriesIn(rootPath)) {
      if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) continue;
      const full = path.join(rootPath, entry);
      let isLocal: boolean;
      let isDir: boolean;
      try {
        const st = fs.lstatSync(full);
        isLocal = st.isSymbolicLink();
        isDir = isLocal || st.isDirectory();
      } catch {
        continue;
      }
      if (!isDir) continue;
      result.push({
        version: entry.slice(prefix.length, -suffix.length),
        isLocal,
      });
    }
    result.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
    return result;
  }

  /** Read version.txt from a product directory, returns { version, date, description } */
  static readVersionTxt(
    productPath: string,
  ): { version: string; date: string; description: string } | undefined {
    const versionFile = path.join(productPath, 'version.txt');
    const raw = wslReadFileSync(versionFile);
    if (raw === undefined) return undefined;
    const lines = raw.trim().split('\n');
    if (lines.length < 2) return undefined;
    // Line 2: "3.7.6 Build: 2026-03-24T16:26:18-07:00 ..."
    const match = lines[1].match(/^(\S+)\s+Build:\s+(\S+)/);
    if (!match) return undefined;
    const version = match[1];
    const buildDate = match[2].split('T')[0]; // just the date portion
    const description = lines.length >= 3 ? lines[2].trim() : '';
    return { version, date: buildDate, description };
  }

  /** Get available .dbf extent files from a version's bin/ directory */
  getAvailableExtents(version: string): string[] {
    const gsPath = this.getGemstonePath(version);
    if (!gsPath) return [];
    const binDir = path.join(gsPath, 'bin');
    if (!wslExistsSync(binDir)) return [];
    const extents: string[] = [];
    for (const entry of wslReaddirSync(binDir)) {
      if (entry.endsWith('.dbf')) {
        extents.push(entry.slice(0, -4)); // remove .dbf extension
      }
    }
    extents.sort();
    return extents;
  }

  // ── Windows client distribution helpers ────────────────────

  /** Root path resolved via native os.homedir() (no WSL translation) */
  getNativeRootPath(): string {
    return this.rootPathSetting().replace(/^~/, os.homedir());
  }

  /**
   * Make sure the folder the login files go in is there and can be written to,
   * or throw a {@link RootPathError}. On Windows those files are a Windows DLL,
   * so a folder inside WSL is refused before anything is downloaded.
   */
  ensureNativeRootPath(): void {
    const rootPath = this.getNativeRootPath();
    if (process.platform === 'win32' && isWslUncPath(rootPath)) {
      throw new RootPathError(
        rootPath,
        'it is inside WSL, and the files a login needs on Windows must go in a Windows ' +
          'folder, such as C:\\Users\\<you>\\Documents\\GemStone',
      );
    }
    ensureWritableFolder(rootPath);
  }

  private static readonly WIN_CLIENT_SUFFIX = '-x86.Windows_NT';
  private static readonly WIN_CLIENT_PREFIX = 'GemStone64BitClient';

  /** Get the extracted Windows client directory for a version */
  getWindowsClientPath(version: string): string | undefined {
    const dir = path.join(
      this.getNativeRootPath(),
      `${SysadminStorage.WIN_CLIENT_PREFIX}${version}${SysadminStorage.WIN_CLIENT_SUFFIX}`,
    );
    return fs.existsSync(dir) ? dir : undefined;
  }

  /** Get the GCI DLL path from an extracted Windows client */
  getWindowsClientGciPath(version: string): string | undefined {
    const clientPath = this.getWindowsClientPath(version);
    if (!clientPath) return undefined;
    // Windows client distributions place DLLs in bin/, not lib/
    const dllPath = path.join(clientPath, 'bin', `libgcits-${version}-64.dll`);
    return fs.existsSync(dllPath) ? dllPath : undefined;
  }

  /** Scan for extracted Windows client version directories */
  getExtractedWindowsClientVersions(): string[] {
    return this.clientFolderVersions(
      SysadminStorage.WIN_CLIENT_PREFIX,
      SysadminStorage.WIN_CLIENT_SUFFIX,
    );
  }

  /** Versions named by `<prefix><version><suffix>` folders in the native root, newest first. */
  private clientFolderVersions(prefix: string, suffix: string): string[] {
    const rootPath = this.getNativeRootPath();
    if (!fs.existsSync(rootPath)) return [];
    const versions: string[] = [];
    for (const entry of this.entriesIn(rootPath)) {
      if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) continue;
      if (!fs.statSync(path.join(rootPath, entry)).isDirectory()) continue;
      versions.push(entry.slice(prefix.length, -suffix.length));
    }
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return versions;
  }

  // ── Client files: what a login needs, without the server ───

  private static readonly CLIENT_LIBS_PREFIX = 'GemStoneClientLibs';

  /**
   * The platform GemTalk's client packages are named for on this machine. It is
   * not {@link getPlatformKey}: Windows has its own client, with or without WSL.
   */
  getClientPlatformKey(): string {
    if (process.platform === 'win32') return 'x86.Windows_NT';
    // Off Windows the server's key, which is always defined there.
    return this.getPlatformKey()!;
  }

  /**
   * Folder the client files for `version` unpack into. On Windows it is the
   * Windows client's; elsewhere GemStoneClientLibs<version>-<platform>, apart
   * from the GemStone64Bit… folder a full install uses, so neither touches the other.
   */
  getClientDirName(version: string): string {
    if (process.platform === 'win32') {
      return `${SysadminStorage.WIN_CLIENT_PREFIX}${version}${SysadminStorage.WIN_CLIENT_SUFFIX}`;
    }
    return `${SysadminStorage.CLIENT_LIBS_PREFIX}${version}-${this.getClientPlatformKey()}`;
  }

  /** The client folder for a version, if one is on disk. */
  getClientPath(version: string): string | undefined {
    if (process.platform === 'win32') return this.getWindowsClientPath(version);
    const dir = path.join(this.getNativeRootPath(), this.getClientDirName(version));
    return fs.existsSync(dir) ? dir : undefined;
  }

  /**
   * The GCI library inside a version's client folder. GemTalk's packages put it
   * under <version>/64bit/; the macOS disk image is searched rather than assumed.
   */
  getClientGciPath(version: string): string | undefined {
    if (process.platform === 'win32') return this.getWindowsClientGciPath(version);
    const dir = this.getClientPath(version);
    if (!dir) return undefined;
    const ext = process.platform === 'darwin' ? 'dylib' : 'so';
    return findFile(dir, `libgcits-${version}-64.${ext}`, 3);
  }

  /** Bytes the client folder for `version` takes on disk, or 0 if there is none. */
  getClientSize(version: string): number {
    const dir = this.getClientPath(version);
    return dir ? treeSize(dir) : 0;
  }

  /** Versions with client files on disk, newest first. */
  getExtractedClientVersions(): string[] {
    if (process.platform === 'win32') return this.getExtractedWindowsClientVersions();
    return this.clientFolderVersions(
      SysadminStorage.CLIENT_LIBS_PREFIX,
      `-${this.getClientPlatformKey()}`,
    );
  }

  /** Get downloaded Windows client zip files */
  getDownloadedWindowsClientFiles(): Map<string, number> {
    const rootPath = this.getNativeRootPath();
    if (!fs.existsSync(rootPath)) return new Map();
    const prefix = SysadminStorage.WIN_CLIENT_PREFIX;
    const suffix = SysadminStorage.WIN_CLIENT_SUFFIX;
    const files = new Map<string, number>();
    for (const entry of this.entriesIn(rootPath)) {
      if (entry.startsWith(prefix) && entry.endsWith(`${suffix}.zip`)) {
        const filePath = path.join(rootPath, entry);
        if (fs.statSync(filePath).isFile()) {
          const version = entry.slice(prefix.length, -(suffix.length + 4));
          files.set(version, fs.statSync(filePath).size);
        }
      }
    }
    return files;
  }

  /** Get downloaded files in the root path (batched to a single WSL call). */
  getDownloadedFiles(): Map<string, number> {
    if (!this.hasLocalServer()) return new Map();
    const ext = this.getDownloadExtension();
    const suffix = this.getPlatformSuffix();
    const prefix = 'GemStone64Bit';
    const pattern = `${prefix}*${suffix}.${ext}`;
    const trimTail = suffix.length + ext.length + 1;
    const files = new Map<string, number>();

    if (needsWsl()) {
      const root = this.getWslRootPath();
      try {
        // Single `find ... -printf '%s\t%f\n'` replaces one wsl.exe spawn
        // per zip (existsSync + isFile + fileSize each).
        const out = wslExecSync(
          `find ${shellQuote(root)} -maxdepth 1 -type f -name '${pattern}' -printf '%s\\t%f\\n' 2>/dev/null || true`,
        );
        for (const line of out.split('\n')) {
          const trimmed = line.replace(/\r$/, '').trim();
          if (!trimmed) continue;
          const [sizeStr, name] = trimmed.split('\t');
          if (!name || !name.startsWith(prefix) || !name.endsWith(`${suffix}.${ext}`)) continue;
          const size = parseInt(sizeStr, 10);
          if (!Number.isFinite(size)) continue;
          files.set(name.slice(prefix.length, -trimTail), size);
        }
      } catch {
        /* return empty */
      }
      return files;
    }

    const rootPath = this.getRootPath();
    if (!fs.existsSync(rootPath)) return files;
    for (const entry of this.entriesIn(rootPath)) {
      if (entry.startsWith(prefix) && entry.endsWith(`${suffix}.${ext}`)) {
        const filePath = path.join(rootPath, entry);
        try {
          const st = fs.statSync(filePath);
          if (st.isFile()) {
            files.set(entry.slice(prefix.length, -trimTail), st.size);
          }
        } catch {
          /* skip */
        }
      }
    }
    return files;
  }
}

/** Total size of the files under `dir`; links are not followed. */
function treeSize(dir: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += treeSize(full);
    else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // Gone or unreadable since the listing: it takes no space we can count.
      }
    }
  }
  return total;
}

/** The first file called `name` under `dir`, at most `depth` folders down. */
function findFile(dir: string, name: string, depth: number): string | undefined {
  const direct = path.join(dir, name);
  if (fs.existsSync(direct)) return direct;
  if (depth === 0) return undefined;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findFile(path.join(dir, entry.name), name, depth - 1);
    if (found) return found;
  }
  return undefined;
}
