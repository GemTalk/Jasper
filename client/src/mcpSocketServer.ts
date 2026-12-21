// In-extension MCP server (stdio/socket). Serves the tools in mcpTools.ts to AI
// clients connecting to a running GemStone session.
// Full design: docs/mcp-server.md
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ActiveSession } from './sessionManager';
import { AssistantConnection, McpUiHooks, registerMcpTools } from './mcpTools';
import type { SessionTransactions } from './sessionTransactions';
import { appendSysadmin } from './sysadminChannel';
import {
  NO_WORKSPACE_RECORDED,
  defaultSidecarPath,
  deleteOwnerSidecar,
  writeOwnerSidecar,
} from './mcpOwnerSidecar';
import { extensionPathFrom } from './extensionPath';
import { isWindows } from './wslBridge';

/**
 * Single, user-scoped server name. Every MCP client (Claude Code, Claude
 * Desktop, etc.) sees the same `jasper` entry; whichever Jasper window owns
 * the socket at any moment answers the tool calls. Named `jasper` (not
 * `gemstone`) so the name `gemstone` stays free for the separate,
 * GemStone-native MCP server.
 */
export const MCP_SERVER_NAME = 'jasper';

/**
 * The previous server name. Jasper wrote `mcpServers.gemstone` into clients'
 * config files before the rename to `jasper`; on activation we remove that
 * stale entry (see the config writers below) — but only when it still points
 * at Jasper's own proxy, so we never clobber the native `gemstone` server's
 * entry.
 */
export const LEGACY_MCP_SERVER_NAME = 'gemstone';

/**
 * Fixed socket / named-pipe path. Stable across reboots and shared across
 * every VS Code window, so the path baked into Claude clients' config files
 * stays valid forever — no per-launch registration required.
 *
 * The first Jasper window to activate with a folder open (or, without one, to
 * log in) becomes the listening owner; later
 * windows detect a live listener and run in passive mode. If the owner exits,
 * the next Jasper to start finds a stale socket file (or no pipe) and claims
 * ownership cleanly.
 */
export function defaultSocketPath(): string {
  if (isWindows()) {
    return '\\\\.\\pipe\\jasper-mcp';
  }
  return extensionPathFrom('mcp.sock');
}

/** This window's own socket for the Jasper Assistant: its connection alone is guarded
 *  (registerMcpTools' `assistant`), so it can't share the socket other clients use. */
export function assistantSocketPath(): string {
  const name = `jasper-assistant-${process.pid}`;
  return isWindows() ? `\\\\.\\pipe\\${name}` : extensionPathFrom(`${name}.sock`);
}

export interface McpSocketServerOptions {
  /** Returns the user's currently selected GemStone session, or undefined. */
  getSession: () => ActiveSession | undefined;
  /** Told which session may have left or entered a transaction, after an MCP tool
   *  that can move it — so the session row, the status bar and the transaction
   *  context keys are not left describing the session as it was before Claude
   *  committed or aborted it. */
  onTransactionStateMayHaveMoved?: (sessionId: number) => void;
  /** A tool deleted classes or methods in that session; see registerMcpTools. */
  onCodeChanged?: (sessionId: number) => void;
  /** The abort and commit the session-row buttons use; see registerMcpTools. */
  transactions?: SessionTransactions;
  /** Backs the tools that show results in Jasper's views; see registerMcpTools. */
  ui?: McpUiHooks;
  /**
   * Override the socket path. Production code should let this default to
   * {@link defaultSocketPath}; tests use it to avoid the shared global path.
   */
  socketPath?: string;
  /**
   * Workspace path written into the owner sidecar so passive Jasper windows
   * can display "MCP server is owned by /path/to/other/workspace". Falls back
   * to "(no workspace)" if not provided.
   */
  workspacePath?: string;
  /**
   * `vscode.workspace.name` — what this window's title bar says. Written into
   * the sidecar so a passive window can name the owner the way its user would
   * recognise it, rather than by a folder path that for a multi-root workspace
   * names neither.
   */
  workspaceName?: string;
  /**
   * `vscode.workspace.workspaceFile` — present only for a multi-root
   * workspace. Recorded so a passive window can tell that this owner cannot be
   * reached by opening its first folder.
   */
  workspaceFile?: string;
  /**
   * Override the owner sidecar path. Tests use this to avoid touching the
   * shared global path; production code lets it default.
   */
  sidecarPath?: string;
  /**
   * Formatter for the selected session's human-readable label, written into
   * the sidecar so passive windows can show which session the owner is
   * currently serving. Return `undefined` when no session is selected.
   */
  getSessionLabel?: () => string | undefined;
  /** Serve only this window's Jasper Assistant, guarded (registerMcpTools' `assistant`): no
   *  owner sidecar, since no other window looks for this socket. */
  assistant?: AssistantConnection;
}

/**
 * A Unix socket / named-pipe server that speaks the MCP protocol. Each
 * incoming connection gets its own McpServer instance bound to Jasper's
 * current selected session via {@link registerMcpTools}.
 *
 * The spawned thin proxy (mcp-server/out/index.js --proxy-socket …) connects
 * here; Claude clients' stdio is piped through the proxy into this socket.
 * Tools therefore run inside the extension host against the user's live GCI
 * session.
 */
export class McpSocketServer {
  private server: net.Server | undefined;
  private readonly clients = new Set<net.Socket>();
  private _isOwner = false;
  private claimedAtIso = '';
  /**
   * Caller-provided formatter: returns a human-readable label for the active
   * session (or `undefined` if none). Lets the socket server keep its sidecar
   * up to date as the owning window switches sessions, without dragging
   * `loginTypes`/`sessionManager` formatting into this file.
   */
  private getSessionLabel: () => string | undefined;
  readonly socketPath: string;
  readonly sidecarPath: string;

  constructor(private options: McpSocketServerOptions) {
    this.socketPath = options.socketPath ?? defaultSocketPath();
    this.sidecarPath = options.sidecarPath ?? defaultSidecarPath();
    this.getSessionLabel = options.getSessionLabel ?? (() => undefined);
  }

  /** True after {@link start} has successfully claimed the listening socket. */
  get isOwner(): boolean {
    return this._isOwner;
  }

  /**
   * Try to claim the socket as the listening owner.
   *
   * - No other Jasper running → bind and listen (unlinking any stale file).
   * - Another Jasper already listening → return `false`; this window is
   *   passive. Configs already point at the right socket, so MCP clients keep
   *   working through whichever window does own it.
   */
  async start(): Promise<boolean> {
    if (!isWindows()) {
      const dir = path.dirname(this.socketPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      if (fs.existsSync(this.socketPath)) {
        // Distinguish a live owner from a leftover file (crash, kill -9).
        const live = await isSocketLive(this.socketPath);
        if (live) {
          appendSysadmin(
            `MCP socket at ${this.socketPath} is owned by another Jasper window; this window is passive.`,
          );
          return false;
        }
        try {
          fs.unlinkSync(this.socketPath);
        } catch {
          /* ignore — bind will error below if the file truly can't be removed */
        }
      }
    }

    const server = net.createServer((socket) => this.handleConnection(socket));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.socketPath, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE') {
        // Windows named pipes (and a tight race on Unix) can land here.
        appendSysadmin(
          `MCP socket at ${this.socketPath} is owned by another Jasper window; this window is passive.`,
        );
        return false;
      }
      throw err;
    }

    this.server = server;
    this._isOwner = true;
    this.claimedAtIso = new Date().toISOString();
    this.writeSidecarSnapshot();
    appendSysadmin(`MCP socket listening at ${this.socketPath}`);
    return true;
  }

  /**
   * Re-write the sidecar with the current session label. Call after a session
   * selection change in the owning window so passive Jasper windows see the
   * new session on their own session rows. No-op when not owner.
   */
  refreshSidecar(): void {
    if (!this._isOwner) return;
    this.writeSidecarSnapshot();
  }

  private writeSidecarSnapshot(): void {
    if (this.options.assistant) return;
    const label = this.getSessionLabel();
    try {
      writeOwnerSidecar(
        {
          pid: process.pid,
          workspacePath: this.options.workspacePath ?? NO_WORKSPACE_RECORDED,
          ...(this.options.workspaceName !== undefined
            ? { workspaceName: this.options.workspaceName }
            : {}),
          ...(this.options.workspaceFile !== undefined
            ? { workspaceFile: this.options.workspaceFile }
            : {}),
          socketPath: this.socketPath,
          claimedAt: this.claimedAtIso,
          ...(label !== undefined ? { selectedSession: label } : {}),
        },
        this.sidecarPath,
      );
    } catch (err) {
      appendSysadmin(
        `Failed to write MCP owner sidecar at ${this.sidecarPath}: ${(err as Error).message}`,
      );
    }
  }

  private handleConnection(socket: net.Socket): void {
    this.clients.add(socket);
    appendSysadmin('MCP client connected');
    const mcpServer = new McpServer({ name: MCP_SERVER_NAME, version: '1.0.0' });
    registerMcpTools(
      mcpServer,
      this.options.getSession,
      this.options.onTransactionStateMayHaveMoved,
      this.options.ui,
      this.options.assistant,
      this.options.onCodeChanged,
      this.options.transactions,
    );

    const transport = new StdioServerTransport(socket, socket);
    mcpServer.connect(transport).catch((err) => {
      appendSysadmin(`MCP connection error: ${(err as Error).message}`);
      socket.destroy();
    });

    socket.on('close', () => {
      this.clients.delete(socket);
      // The SDK's stdio transport never hears that its stream closed.
      void mcpServer.close();
      appendSysadmin('MCP client disconnected');
    });

    socket.on('error', (err) => {
      appendSysadmin(`MCP socket error: ${err.message}`);
    });
  }

  async dispose(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    const wasOwner = this._isOwner;
    this._isOwner = false;
    if (!server) return;
    // close() itself removes the socket file, before it lets go of the path.
    // Unlinking the path again afterwards would delete the file of a window
    // that claimed it in the meantime.
    const closed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    // close() calls back only once every client has gone, and an MCP client
    // stays connected for as long as it runs.
    for (const client of this.clients) client.destroy();
    await closed;
    if (wasOwner && !this.options.assistant) {
      deleteOwnerSidecar(process.pid, this.sidecarPath);
    }
  }
}

/**
 * Probe whether the given socket file has a live listener.
 * - `connect` succeeds → live (another Jasper owns it).
 * - `ECONNREFUSED` / other connect error → stale file (the previous owner
 *   crashed or was force-quit without cleaning up).
 *
 * A short hard timeout guards against hung kernel state.
 */
async function isSocketLive(socketPath: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const probe = net.createConnection(socketPath);
    let settled = false;
    const finish = (live: boolean) => {
      if (settled) return;
      settled = true;
      probe.removeAllListeners();
      probe.destroy();
      resolve(live);
    };
    probe.once('connect', () => finish(true));
    probe.once('error', () => finish(false));
    setTimeout(() => finish(false), 500);
  });
}

/** Absolute path to the stdio proxy script shipped in the extension. */
export function proxyScriptPath(extensionPath: string): string {
  return path.join(extensionPath, 'mcp-server', 'out', 'index.js');
}

// ── Claude Desktop config writer ────────────────────────────────────────────

/**
 * Platform-specific path for Claude Desktop's MCP config. Desktop has a
 * single global config file (no per-project or CLI-based registration path
 * like Claude Code), so a VS Code extension has to write it directly.
 */
export function claudeDesktopConfigPath(): string {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(
      home,
      'Library',
      'Application Support',
      'Claude',
      'claude_desktop_config.json',
    );
  }
  if (isWindows()) {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

interface ClaudeDesktopSettings {
  mcpServers?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A file that isn't a JSON object is someone else's to repair: overwriting it would delete
 *  every other server the user set up. */
function readDesktopSettings(
  configPath: string,
): { settings: ClaudeDesktopSettings } | { problem: string } {
  if (!fs.existsSync(configPath)) return { settings: {} };
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    if (!isJsonObject(parsed)) return { problem: 'it holds JSON, but not a JSON object' };
    const servers = (parsed as ClaudeDesktopSettings).mcpServers;
    if (servers !== undefined && !isJsonObject(servers)) {
      return { problem: 'its "mcpServers" entry is not a JSON object' };
    }
    return { settings: parsed };
  } catch (err) {
    return { problem: (err as Error).message };
  }
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A folder the user can't write (no temp file beside the target), or, on Windows, a file another
// program holds open (no rename over it).
const CANNOT_REPLACE_BY_RENAME = new Set(['EACCES', 'EPERM', 'EBUSY']);

/**
 * Replaces a JSON file in one step: a temp file beside it, renamed over it, so a crash or
 * another program writing it at the same moment never leaves it cut short. Goes through a
 * symlink to its target, even one not created yet, so the link survives, and keeps the file's
 * permissions. Where renaming can't work, writes the file in place instead.
 */
export function replaceJsonFile(filePath: string, value: unknown): void {
  const target = linkTarget(filePath);
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : undefined;
  const text = JSON.stringify(value, null, 2) + '\n';
  // A rename needs only the folder to be writable, so it would replace a file the user made
  // read-only to keep tools out. Writing in place fails on it, as it always has.
  if (mode !== undefined && (mode & 0o200) === 0) {
    fs.writeFileSync(target, text);
    return;
  }
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, mode === undefined ? undefined : { mode });
    // writeFileSync's mode is cut by the umask, and is ignored for a temp file left by a crash.
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* the temp file may never have been made */
    }
    if (!CANNOT_REPLACE_BY_RENAME.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
    fs.writeFileSync(target, text);
  }
}

/** The file a path names: through a symlink, even one whose target doesn't exist yet. */
function linkTarget(filePath: string): string {
  if (fs.existsSync(filePath)) return fs.realpathSync(filePath);
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      return path.resolve(path.dirname(filePath), fs.readlinkSync(filePath));
    }
  } catch {
    /* nothing at that path */
  }
  return filePath;
}

const LEGACY_PER_WORKSPACE_KEY = /^gemstone-[a-f0-9]{10}$/;

/**
 * True when an `mcpServers.<key>` value is Jasper's own stdio proxy entry —
 * `node <…>/mcp-server/out/index.js --proxy-socket <path>`. Used to safely
 * remove the pre-rename `gemstone` entry without ever touching a foreign
 * `gemstone` entry (such as the GemStone-native MCP server's).
 */
export function isJasperProxyEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') {
    return false;
  }
  const args = (entry as { args?: unknown }).args;
  if (!Array.isArray(args)) {
    return false;
  }
  const strArgs = args.filter((a): a is string => typeof a === 'string');
  return (
    strArgs.includes('--proxy-socket') &&
    strArgs.some((a) => a.replace(/\\/g, '/').endsWith('mcp-server/out/index.js'))
  );
}

export type DesktopRegistration =
  | { path: string; updated: boolean; skipped?: undefined }
  | { path: string; updated: false; skipped: 'not-installed' }
  /** `problem` says what was wrong with the file, in the reader's own words. */
  | { path: string; updated: false; skipped: 'unreadable'; problem: string };

/**
 * Write the single global `jasper` entry into Claude Desktop's config and
 * clean up leftovers from older Jasper versions: legacy per-workspace
 * `gemstone-<hash>` entries, and the pre-rename top-level `gemstone` entry
 * (only when it's still Jasper's own proxy — never a foreign `gemstone`).
 * Idempotent — only writes the file when something actually changes.
 *
 * Skips the write when Claude Desktop's folder doesn't exist (it isn't installed, so Jasper
 * doesn't create its folder), or when the file can't be read as a settings object.
 */
export function writeClaudeDesktopMcpConfig(
  extensionPath: string,
  socketPath: string,
): DesktopRegistration {
  const configPath = claudeDesktopConfigPath();
  if (!fs.existsSync(path.dirname(configPath))) {
    return { path: configPath, updated: false, skipped: 'not-installed' };
  }
  const read = readDesktopSettings(configPath);
  if ('problem' in read) {
    return { path: configPath, updated: false, skipped: 'unreadable', problem: read.problem };
  }
  const settings = read.settings;

  const desired = desktopEntry(extensionPath, socketPath);

  const mcpServers = settings.mcpServers ?? {};
  let dirty = false;
  if (JSON.stringify(mcpServers[MCP_SERVER_NAME]) !== JSON.stringify(desired)) {
    mcpServers[MCP_SERVER_NAME] = desired;
    dirty = true;
  }
  // Remove the pre-rename `gemstone` entry, but only if it's still our own
  // proxy entry — never a foreign `gemstone` (e.g. the native MCP server).
  if (isJasperProxyEntry(mcpServers[LEGACY_MCP_SERVER_NAME])) {
    delete mcpServers[LEGACY_MCP_SERVER_NAME];
    dirty = true;
  }
  for (const key of Object.keys(mcpServers)) {
    if (LEGACY_PER_WORKSPACE_KEY.test(key)) {
      delete mcpServers[key];
      dirty = true;
    }
  }

  if (dirty) {
    settings.mcpServers = mcpServers;
    replaceJsonFile(configPath, settings);
  }
  return { path: configPath, updated: dirty };
}

function desktopEntry(extensionPath: string, socketPath: string) {
  return {
    command: 'node',
    args: [proxyScriptPath(extensionPath), '--proxy-socket', socketPath],
  };
}

/**
 * For a user who chose to override a settings file Jasper couldn't read: keeps a copy of it
 * beside it, then writes a file holding only the jasper entry, and answers where the copy is.
 * A file fixed since the warning is left as it is, with the jasper entry added the usual way.
 * Throws, writing nothing, when the copy can't be made.
 */
export function replaceClaudeDesktopConfig(
  extensionPath: string,
  socketPath: string,
): { keptPath?: string } {
  const configPath = claudeDesktopConfigPath();
  if (!('problem' in readDesktopSettings(configPath))) {
    writeClaudeDesktopMcpConfig(extensionPath, socketPath);
    return {};
  }
  const keptPath = `${configPath}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(configPath, keptPath);
  replaceJsonFile(configPath, {
    mcpServers: { [MCP_SERVER_NAME]: desktopEntry(extensionPath, socketPath) },
  });
  return { keptPath };
}
