import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ── Fake GemStone server ─────────────────────────────────────────────────────
// ExportManager runs the real sync transport/framing/diff against this in-memory
// image (only the GCI executor is mocked), then writes real files to a temp dir.
// A progress token nobody cancels yet; tests set isCancellationRequested to cancel.
const quietToken = vi.hoisted(() => () => ({
  isCancellationRequested: false,
  onCancellationRequested: () => ({ dispose: () => {} }),
}));

const h = vi.hoisted(() => {
  interface FakeClass {
    dictIndex: number;
    className: string;
    source: string;
  }
  interface FakeImage {
    dicts: { index: number; name: string }[];
    classes: FakeClass[];
  }

  const state: {
    image: FakeImage;
    contentPrepares: number;
    fetchedClasses: string[];
    drop: Set<string>; // className(s) the fake server silently omits from content
  } = {
    image: { dicts: [], classes: [] },
    contentPrepares: 0,
    fetchedClasses: [],
    drop: new Set(),
  };

  const fakeHash = (s: string): string => {
    let n = 0;
    for (let i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) >>> 0;
    return String(n);
  };

  const manifestPayload = (img: FakeImage): string => {
    let body = '';
    let classCount = 0;
    for (const d of img.dicts) {
      body += `D\t${d.index}\t${d.name}\n`;
      for (const c of img.classes.filter((c) => c.dictIndex === d.index)) {
        classCount++;
        body += `C\t${d.index}\t${c.className}\t${fakeHash(c.source)}\n`;
      }
    }
    return `S\t${classCount}\t0\n${body}`;
  };

  const contentPayload = (
    img: FakeImage,
    refs: { dictIndex: number; className: string }[],
  ): string => {
    let body = '';
    let count = 0;
    for (const r of refs) {
      if (state.drop.has(r.className)) continue; // simulate server omitting a class
      const c = img.classes.find((c) => c.dictIndex === r.dictIndex && c.className === r.className);
      if (!c) continue;
      count++;
      body += `${r.dictIndex}\t${r.className}\t${[...c.source].length}\n${c.source}`;
    }
    return `N\t${count}\t0\n${body}`;
  };

  const dictNameOf = (img: FakeImage, idx: number) => img.dicts.find((d) => d.index === idx)?.name;

  // syncClassBuildExpr: resolve dict by name, return `idx \t hash \n source`.
  const classPayload = (img: FakeImage, code: string): string => {
    const dn = code.match(/name asString asSymbol == #'((?:[^']|'')*)'/);
    const cn = code.match(/at: #'((?:[^']|'')*)'/);
    // This fake tracks the generated class-build idiom by hand. If it drifts (e.g. syncClassBuildExpr
    // changes how it names the dictionary or class), fail loudly HERE rather than returning '' — an
    // empty payload silently reads as "class not found" and surfaces as a puzzling sync result several
    // assertions later. classPayload is only called for 'class'-labeled codes, so a miss is a harness
    // bug, not a valid input.
    if (!dn || !cn)
      throw new Error(
        `exportManager test fake: class-build idiom not recognized — retarget classPayload's regex to match syncClassBuildExpr. Code was:\n${code}`,
      );
    const dictName = dn[1].replace(/''/g, "'");
    const className = cn[1].replace(/''/g, "'");
    const c = img.classes.find(
      (c) => c.className === className && dictNameOf(img, c.dictIndex) === dictName,
    );
    if (!c) return '';
    return `${c.dictIndex}\t${fakeHash(c.source)}\n${c.source}`;
  };

  const makeExecutor = () => {
    let stored: string | null = null;
    return (label: string, code: string, _max: number): string => {
      if (label.endsWith(':prepare')) {
        let payload: string;
        if (label.startsWith('manifest')) {
          payload = manifestPayload(state.image);
        } else if (label.startsWith('class')) {
          payload = classPayload(state.image, code);
        } else {
          state.contentPrepares++;
          const refs: { dictIndex: number; className: string }[] = [];
          const re = /\((\d+) '((?:[^']|'')*)'\)/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(code)) !== null) {
            const className = m[2].replace(/''/g, "'");
            refs.push({ dictIndex: parseInt(m[1], 10), className });
            state.fetchedClasses.push(className);
          }
          payload = contentPayload(state.image, refs);
        }
        const cm = code.match(/firstEnd := payload size min: (\d+)/);
        const chunk = cm ? parseInt(cm[1], 10) : payload.length;
        const cps = [...payload];
        if (cps.length > chunk) stored = payload;
        // prepare → `serverMs \t total \n <firstChunk>`
        return `0\t${cps.length}\n${cps.slice(0, Math.min(chunk, cps.length)).join('')}`;
      }
      if (label.endsWith(':fetch')) {
        const m = code.match(/copyFrom: (\d+) to: (\d+)/)!;
        // fetch → `serverMs \n <chunk>`
        return `0\n${[...(stored ?? '')].slice(parseInt(m[1], 10) - 1, parseInt(m[2], 10)).join('')}`;
      }
      if (label.endsWith(':release')) {
        stored = null;
        return '';
      }
      return '';
    };
  };

  return {
    setImage: (img: FakeImage) => {
      state.image = img;
    },
    setClassSource: (dictIndex: number, className: string, source: string) => {
      const c = state.image.classes.find(
        (c) => c.dictIndex === dictIndex && c.className === className,
      );
      if (c) c.source = source;
    },
    removeClass: (dictIndex: number, className: string) => {
      state.image.classes = state.image.classes.filter(
        (c) => !(c.dictIndex === dictIndex && c.className === className),
      );
    },
    addClass: (dictIndex: number, className: string, source: string) => {
      state.image.classes.push({ dictIndex, className, source });
    },
    renameDict: (index: number, name: string) => {
      const d = state.image.dicts.find((d) => d.index === index);
      if (d) d.name = name;
    },
    dropClass: (className: string) => state.drop.add(className),
    reset: () => {
      state.contentPrepares = 0;
      state.fetchedClasses = [];
      state.drop.clear();
    },
    contentPrepares: () => state.contentPrepares,
    fetchedClasses: () => state.fetchedClasses,
    makeExecutor,
    boundLimitExecutorAsync: vi.fn(
      (_session?: unknown, _onStart?: (cancel: () => void) => void, _stop?: AbortSignal) => {
        const exec = makeExecutor();
        return async (label: string, code: string, max: number) => exec(label, code, max);
      },
    ),
  };
});

vi.mock('../browserQueries', () => ({
  boundLimitExecutorAsync: h.boundLimitExecutorAsync,
}));

vi.mock('vscode', () => {
  const configValues: Record<string, unknown> = {};
  return {
    workspace: {
      getConfiguration: vi.fn(() => ({
        get: vi.fn((key: string, defaultValue?: unknown) => configValues[key] ?? defaultValue),
      })),
      workspaceFolders: [{ uri: { fsPath: '/mock/workspace' } }],
    },
    window: {
      showWarningMessage: vi.fn(),
      showInformationMessage: vi.fn(async () => undefined),
      showErrorMessage: vi.fn(async () => undefined),
      createOutputChannel: vi.fn(() => ({
        appendLine: vi.fn(),
        append: vi.fn(),
        dispose: vi.fn(),
      })),
      withProgress: vi.fn(
        async (_opts: unknown, task: (p: unknown, t: unknown) => Promise<void>) =>
          await task({ report: vi.fn() }, quietToken()),
      ),
    },
    commands: { executeCommand: vi.fn() },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    ProgressLocation: { Notification: 15 },
    __setConfigValue: (key: string, value: unknown) => {
      configValues[key] = value;
    },
    __resetConfig: () => {
      for (const k of Object.keys(configValues)) delete configValues[k];
    },
  };
});

import {
  ExportManager,
  claimSlot,
  isInsideRoot,
  stoppableSyncExecutor,
  writeOwner,
} from '../exportManager';
import { NbCancelledError } from '../nbRunner';
import { ActiveSession } from '../sessionManager';
import { GemStoneLogin } from '../loginTypes';
import * as vscode from 'vscode';
import { fakeActiveSession, startNonBlockingCall } from './fakeActiveSession';

function createMockSession(overrides?: Partial<GemStoneLogin>, gci: object = {}): ActiveSession {
  return fakeActiveSession({
    id: 1,
    gci,
    handle: {},
    login: {
      label: 'Test',
      version: '3.7.2',
      gem_host: 'localhost',
      stone: 'gs64stone',
      gs_user: 'DataCurator',
      gs_password: '',
      netldi: 'gs64ldi',
      host_user: '',
      host_password: '',
      ...overrides,
    },
    stoneVersion: '3.7.2',
  });
}

function defaultImage() {
  return {
    dicts: [
      { index: 1, name: 'UserGlobals' },
      { index: 2, name: 'Globals' },
    ],
    classes: [
      { dictIndex: 1, className: 'MyClass', source: '! fileout of MyClass\n' },
      { dictIndex: 1, className: 'OtherClass', source: '! fileout of OtherClass\n' },
      { dictIndex: 2, className: 'Array', source: '! fileout of Array\n' },
      { dictIndex: 2, className: 'String', source: '! fileout of String\n' },
    ],
  };
}

const setConfig = (key: string, value: unknown) =>
  (vscode as unknown as { __setConfigValue: (k: string, v: unknown) => void }).__setConfigValue(
    key,
    value,
  );

const setWorkspaceFolders = (paths: string[] | null) => {
  (vscode.workspace as unknown as { workspaceFolders: unknown }).workspaceFolders = paths
    ? paths.map((p) => ({ uri: { fsPath: p } }))
    : null;
};

// The setting name in a message is a link that opens it in Settings.
const MIRROR_SETTING_LINK =
  '[gemstone.mirrorFolder](command:workbench.action.openSettings?%5B%22gemstone.mirrorFolder%22%5D)';

// Holds the first write of one class file until release(), so a sync stays mid-write while
// a test asks for more work. `reached` settles once that write has begun.
function holdFirstWriteOf(fileName: string) {
  let release!: () => void;
  let arrived!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  let holding = true;
  const realWriteFile = fs.promises.writeFile.bind(fs.promises);
  const spy = vi
    .spyOn(fs.promises, 'writeFile')
    .mockImplementation(async (...args: Parameters<typeof fs.promises.writeFile>) => {
      if (holding && path.basename(String(args[0])) === fileName) {
        holding = false;
        arrived();
        await held;
      }
      return await realWriteFile(...args);
    });
  return { release, reached, restore: () => spy.mockRestore() };
}
type HeldWrite = ReturnType<typeof holdFirstWriteOf>;

// Counts open "Syncing GemStone classes" notices. Each run gets its own token, so a test
// can cancel the run it holds.
function countOpenProgress() {
  const counts = { open: 0, most: 0, tokens: [] as { isCancellationRequested: boolean }[] };
  vi.mocked(vscode.window.withProgress).mockImplementation(async (_opts, task) => {
    const token = quietToken();
    counts.tokens.push(token);
    counts.open++;
    counts.most = Math.max(counts.most, counts.open);
    try {
      return await task({ report: vi.fn() }, token);
    } finally {
      counts.open--;
    }
  });
  return counts;
}

// Tests that swap withProgress's behaviour get the shared one back after each test.
const sharedWithProgress = vi.mocked(vscode.window.withProgress).getMockImplementation()!;

const bootTime = () => Date.now() - os.uptime() * 1000;

describe('ExportManager (incremental sync)', () => {
  let manager: ExportManager;
  let tmpDir: string;
  let mirrorDir: string;
  let workspaceDir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    h.setImage(defaultImage());
    h.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemstone-export-test-'));
    mirrorDir = path.join(tmpDir, 'storage', 'mirror');
    workspaceDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(workspaceDir);
    setWorkspaceFolders([workspaceDir]);
    manager = new ExportManager({ defaultMirrorDir: mirrorDir });
  });

  afterEach(() => {
    vi.mocked(vscode.window.withProgress).mockReset().mockImplementation(sharedWithProgress);
    manager.dispose();
    (vscode as unknown as { __resetConfig: () => void }).__resetConfig();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const root = (s: ActiveSession) => manager.claimSessionRoot(s)!;

  describe('path layout', () => {
    it('keys the mirror by host/stone/user under the private storage folder', () => {
      const session = createMockSession();
      expect(root(session)).toBe(path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator'));
    });

    it('sanitizes unusual segments', () => {
      const session = createMockSession({ stone: 'weird/stone..name' });
      expect(root(session)).toBe(
        path.join(mirrorDir, 'localhost', 'weird_stone..name', 'DataCurator'),
      );
    });

    it('ignores the open folder', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      expect(fs.existsSync(path.join(workspaceDir, '.gemstone'))).toBe(false);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'))).toBe(true);
    });

    it('syncs with no folder open', async () => {
      setWorkspaceFolders(null);
      const session = createMockSession();
      await manager.exportSession(session);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'))).toBe(true);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    });
  });

  describe("looking up a session's folder", () => {
    // Editors look the folder up on every cursor move.
    it('claims nothing and touches no files', () => {
      const session = createMockSession();
      expect(manager.getSessionRoot(session)).toBeUndefined();
      expect(fs.existsSync(mirrorDir)).toBe(false);
    });

    it('finds the folder once a sync has claimed it', async () => {
      const session = createMockSession();
      await manager.exportSession(session, true);
      expect(manager.getSessionRoot(session)).toBe(
        path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator'),
      );
    });

    it('stays empty while the mirror folder cannot be written', async () => {
      const blocker = path.join(tmpDir, 'blocked');
      fs.writeFileSync(blocker, '');
      setConfig('mirrorFolder', blocker);
      const session = createMockSession();
      await manager.exportSession(session, true);
      expect(manager.getSessionRoot(session)).toBeUndefined();
    });

    it('gives a login that does not sync its plain folder without holding it', () => {
      const session = createMockSession({ sync_classes: false });
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      expect(manager.getSessionRoot(session)).toBe(base);
      expect(fs.existsSync(base)).toBe(false);
    });

    it('does not count a sibling _2 folder as inside the plain one', () => {
      const base = path.join(mirrorDir, 'DataCurator');
      expect(isInsideRoot(base, path.join(base, '1-UserGlobals', 'A.gs'))).toBe(true);
      expect(isInsideRoot(base, path.join(`${base}_2`, '1-UserGlobals', 'A.gs'))).toBe(false);
    });
  });

  describe('mirrorFolder setting', () => {
    it('puts the mirror under a plain path, with Jasper adding host/stone/user', () => {
      const custom = path.join(tmpDir, 'my-mirror');
      setConfig('mirrorFolder', custom);
      expect(root(createMockSession())).toBe(
        path.join(custom, 'localhost', 'gs64stone', 'DataCurator'),
      );
    });

    it('expands a leading ~ to the home directory', () => {
      setConfig('mirrorFolder', '~/mirror');
      expect(root(createMockSession())).toBe(
        path.join(os.homedir(), 'mirror', 'localhost', 'gs64stone', 'DataCurator'),
      );
    });

    it('reads a relative path against the home directory, not the open folder', () => {
      setConfig('mirrorFolder', 'mirror');
      expect(root(createMockSession())).toBe(
        path.join(os.homedir(), 'mirror', 'localhost', 'gs64stone', 'DataCurator'),
      );
    });

    it('takes placeholders literally', () => {
      const custom = path.join(tmpDir, '{session}');
      setConfig('mirrorFolder', custom);
      expect(root(createMockSession())).toBe(
        path.join(custom, 'localhost', 'gs64stone', 'DataCurator'),
      );
    });
  });

  describe('a mirror folder already in use', () => {
    const second = () => fakeActiveSessionWithId(2);

    function fakeActiveSessionWithId(id: number): ActiveSession {
      const s = createMockSession();
      return Object.assign(s, { id });
    }

    it('gives a second live session with the same login the next free _N folder', () => {
      const first = createMockSession();
      const base = root(first);
      expect(root(second())).toBe(`${base}_2`);
    });

    it('keeps a session on the folder it was given', () => {
      const first = createMockSession();
      const s2 = second();
      const assigned = root(s2);
      root(first);
      expect(root(s2)).toBe(assigned);
    });

    it('reuses the lowest free folder once its session is released', () => {
      const first = createMockSession();
      const base = root(first);
      expect(root(second())).toBe(`${base}_2`);
      manager.releaseSession(first.id);
      expect(root(fakeActiveSessionWithId(3))).toBe(base);
    });

    it('skips a folder held by another live process', () => {
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      fs.mkdirSync(base, { recursive: true });
      // The test runner's parent is alive and is not this process.
      fs.writeFileSync(
        path.join(base, '.jasper-owner.json'),
        JSON.stringify({ pid: process.ppid, host: os.hostname(), sessionId: 1, boot: bootTime() }),
      );
      expect(root(createMockSession())).toBe(`${base}_2`);
    });

    it('takes over a record left before this machine last started', () => {
      // Process numbers start over at boot, so the record's pid may now be an
      // unrelated live process; the test runner's parent stands in for one.
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      fs.mkdirSync(base, { recursive: true });
      const dayBefore = bootTime() - 24 * 60 * 60 * 1000;
      fs.writeFileSync(
        path.join(base, '.jasper-owner.json'),
        JSON.stringify({ pid: process.ppid, host: os.hostname(), sessionId: 1, boot: dayBefore }),
      );
      expect(root(createMockSession())).toBe(base);
    });

    it('never takes over a record from another machine, even one whose pid is dead here', () => {
      // A home shared over NFS: that machine's process can't be probed from this one.
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(
        path.join(base, '.jasper-owner.json'),
        JSON.stringify({ pid: 2 ** 22 + 12345, host: 'another-machine', sessionId: 1 }),
      );
      expect(root(createMockSession())).toBe(`${base}_2`);
    });

    // 2**22 is Linux's largest possible pid_max, so this pid can never be live.
    it('takes over a folder whose holder has exited', () => {
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(
        path.join(base, '.jasper-owner.json'),
        JSON.stringify({ pid: 2 ** 22 + 12345, host: os.hostname(), sessionId: 1 }),
      );
      expect(root(createMockSession())).toBe(base);
    });

    it('treats an unreadable holder record as held', () => {
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(path.join(base, '.jasper-owner.json'), '{not json');
      expect(root(createMockSession())).toBe(`${base}_2`);
    });

    it('does not overwrite a holder record that appears after the check', () => {
      // Two windows logging in at once: the other one writes its record between
      // our check and our write. An exclusive create loses that race cleanly.
      const dir = path.join(tmpDir, 'race');
      fs.mkdirSync(dir);
      const theirs = JSON.stringify({ pid: process.ppid, host: os.hostname(), sessionId: 9 });
      fs.writeFileSync(path.join(dir, '.jasper-owner.json'), theirs);
      expect(writeOwner(dir, 1)).toBe(false);
      expect(fs.readFileSync(path.join(dir, '.jasper-owner.json'), 'utf-8')).toBe(theirs);
    });

    it('moves a live session to a new mirrorFolder once the setting changes', async () => {
      // The "can't write" error tells the user to change the setting; that has to work
      // for the session it was shown about, without logging out.
      const blocker = path.join(tmpDir, 'blocked');
      fs.writeFileSync(blocker, '');
      setConfig('mirrorFolder', blocker);
      const session = createMockSession();
      await manager.exportSession(session, true);
      const fixed = path.join(tmpDir, 'fixed');
      setConfig('mirrorFolder', fixed);
      await manager.mirrorFolderChanged([session]);
      const r = path.join(fixed, 'localhost', 'gs64stone', 'DataCurator');
      expect(root(session)).toBe(r);
      expect(fs.existsSync(path.join(r, '1-UserGlobals', 'MyClass.gs'))).toBe(true);
      expect(fs.existsSync(path.join(r, '.jasper-owner.json'))).toBe(true);
    });

    it('does not keep a folder it could not claim', async () => {
      // A fallback folder has no holder record, so caching it would let another
      // window's session take it too once it becomes writable.
      const blocker = path.join(tmpDir, 'blocked');
      fs.writeFileSync(blocker, '');
      setConfig('mirrorFolder', blocker);
      const session = createMockSession();
      await manager.exportSession(session, true);
      fs.rmSync(blocker);
      await manager.refreshSession(session);
      const r = path.join(blocker, 'localhost', 'gs64stone', 'DataCurator');
      expect(fs.existsSync(path.join(r, '.jasper-owner.json'))).toBe(true);
    });

    it('does not claim a folder again for a session that has logged out', async () => {
      // A refresh queued just before logout fires after it.
      vi.useFakeTimers();
      try {
        const first = createMockSession();
        const base = root(first);
        manager.scheduleRefresh(first);
        manager.releaseSession(first.id);
        await vi.runAllTimersAsync();
        expect(fs.existsSync(path.join(base, '.jasper-owner.json'))).toBe(false);
        expect(manager.getSessionRoot(first)).toBeUndefined();
        expect(root(fakeActiveSessionWithId(3))).toBe(base);
      } finally {
        vi.useRealTimers();
      }
    });

    it('moves on to _2 when another window takes over the same stale record first', () => {
      // Both windows read the dead holder's record; only one may replace it.
      const base = path.join(mirrorDir, 'localhost', 'gs64stone', 'DataCurator');
      fs.mkdirSync(base, { recursive: true });
      const dead = JSON.stringify({ pid: 2 ** 22 + 12345, host: os.hostname(), sessionId: 1 });
      fs.writeFileSync(path.join(base, '.jasper-owner.json'), dead);
      const theirs = JSON.stringify({ pid: process.ppid, host: os.hostname(), sessionId: 9 });
      expect(
        claimSlot(base, 1, () => fs.writeFileSync(path.join(base, '.jasper-owner.json'), theirs)),
      ).toBe(false);
      expect(fs.readFileSync(path.join(base, '.jasper-owner.json'), 'utf-8')).toBe(theirs);
    });

    it('still claims on a filesystem without hard links', () => {
      // exFAT, FAT and some SMB or FUSE mounts refuse link(); claiming must not fail there.
      const dir = path.join(tmpDir, 'nolinks');
      const refuse = () => {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      };
      expect(writeOwner(dir, 1, refuse)).toBe(true);
      expect(JSON.parse(fs.readFileSync(path.join(dir, '.jasper-owner.json'), 'utf-8')).pid).toBe(
        process.pid,
      );
      expect(writeOwner(dir, 2, refuse)).toBe(false);
    });

    it('keeps live sessions on their folders when the setting changes to the same place', async () => {
      const first = createMockSession();
      const s2 = second();
      const a = root(first);
      const b = root(s2);
      setConfig('mirrorFolder', mirrorDir);
      await manager.mirrorFolderChanged([first, s2]);
      expect(root(s2)).toBe(b);
      expect(root(first)).toBe(a);
    });

    it('releases its holder record on release', () => {
      const first = createMockSession();
      const base = root(first);
      expect(fs.existsSync(path.join(base, '.jasper-owner.json'))).toBe(true);
      manager.releaseSession(first.id);
      expect(fs.existsSync(path.join(base, '.jasper-owner.json'))).toBe(false);
    });

    it('shows no message when it moves a session to _N', async () => {
      root(createMockSession());
      await manager.exportSession(second(), true);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });
  });

  describe('a mirror folder that cannot be written', () => {
    let blocker: string;

    beforeEach(() => {
      // A file where a directory has to go: mkdir fails for every user, root included.
      blocker = path.join(tmpDir, 'blocked');
      fs.writeFileSync(blocker, '');
      setConfig('mirrorFolder', blocker);
    });

    it('says so plainly, even on an automatic sync', async () => {
      await manager.exportSession(createMockSession(), true);
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining(blocker),
        expect.anything(),
      );
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining(MIRROR_SETTING_LINK),
        expect.anything(),
      );
    });

    it('says it once per session, not on every sync', async () => {
      const session = createMockSession();
      await manager.exportSession(session, true);
      await manager.refreshSession(session);
      expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    });

    it('does not throw', async () => {
      await expect(manager.exportSession(createMockSession(), true)).resolves.toBeUndefined();
    });
  });

  describe('first login', () => {
    // Nothing a user works with reads the mirror, so announcing where it lives is noise.
    it('shows no message about the mirror', async () => {
      fs.mkdirSync(path.join(workspaceDir, '.gemstone'));
      await manager.exportSession(createMockSession(), true);
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(workspaceDir, '.gemstone'))).toBe(true);
    });
  });

  describe('first sync', () => {
    it('creates dictionary directories with class files', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const r = root(session);
      expect(fs.readFileSync(path.join(r, '1-UserGlobals', 'MyClass.gs'), 'utf-8')).toBe(
        '! fileout of MyClass\n',
      );
      expect(fs.readFileSync(path.join(r, '1-UserGlobals', 'OtherClass.gs'), 'utf-8')).toBe(
        '! fileout of OtherClass\n',
      );
      expect(fs.readFileSync(path.join(r, '2-Globals', 'Array.gs'), 'utf-8')).toBe(
        '! fileout of Array\n',
      );
      expect(fs.readFileSync(path.join(r, '2-Globals', 'String.gs'), 'utf-8')).toBe(
        '! fileout of String\n',
      );
    });

    it('marks class files read-only', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const stat = fs.statSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'));
      expect(stat.mode & 0o222).toBe(0);
    });

    it('persists a manifest state file', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      expect(fs.existsSync(path.join(root(session), '.manifest.json'))).toBe(true);
    });

    it('fetches every class', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      expect(h.fetchedClasses().sort()).toEqual(['Array', 'MyClass', 'OtherClass', 'String']);
    });
  });

  describe('incremental re-sync', () => {
    it('fetches nothing when the image is unchanged', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      h.reset();
      await manager.refreshSession(session);
      expect(h.contentPrepares()).toBe(0);
      expect(h.fetchedClasses()).toEqual([]);
    });

    it('re-fetches only a changed class', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      h.reset();
      h.setClassSource(1, 'MyClass', '! fileout of MyClass v2\n');
      await manager.refreshSession(session);
      expect(h.fetchedClasses()).toEqual(['MyClass']);
      expect(
        fs.readFileSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'), 'utf-8'),
      ).toBe('! fileout of MyClass v2\n');
    });

    it('deletes a class removed from the image', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const file = path.join(root(session), '1-UserGlobals', 'OtherClass.gs');
      expect(fs.existsSync(file)).toBe(true);
      h.reset();
      h.removeClass(1, 'OtherClass');
      await manager.refreshSession(session);
      expect(fs.existsSync(file)).toBe(false);
      expect(h.fetchedClasses()).toEqual([]); // nothing fetched, only a delete
    });

    it('fetches a newly added class only', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      h.reset();
      h.addClass(1, 'BrandNew', '! fileout of BrandNew\n');
      await manager.refreshSession(session);
      expect(h.fetchedClasses()).toEqual(['BrandNew']);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'BrandNew.gs'))).toBe(true);
    });

    it('handles a dictionary rename: prunes the old dir, populates the new', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals'))).toBe(true);
      h.reset();
      h.renameDict(1, 'Renamed');
      await manager.refreshSession(session);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals'))).toBe(false);
      expect(fs.readFileSync(path.join(root(session), '1-Renamed', 'MyClass.gs'), 'utf-8')).toBe(
        '! fileout of MyClass\n',
      );
    });
  });

  describe('per-login gate', () => {
    it('does nothing when sync_classes is false', async () => {
      const session = createMockSession({ sync_classes: false });
      await manager.exportSession(session);
      expect(fs.existsSync(root(session))).toBe(false);
      expect(h.fetchedClasses()).toEqual([]);
    });

    it('syncs when sync_classes is true', async () => {
      const session = createMockSession({ sync_classes: true });
      await manager.exportSession(session);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'))).toBe(true);
    });
  });

  describe('syncClass (targeted single-class update)', () => {
    it('rewrites a changed class file and updates persisted state', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const file = path.join(root(session), '1-UserGlobals', 'MyClass.gs');
      h.setClassSource(1, 'MyClass', '! fileout of MyClass edited\n');

      await manager.syncClass(session, 'UserGlobals', 'MyClass');

      expect(fs.readFileSync(file, 'utf-8')).toBe('! fileout of MyClass edited\n');
      // State now matches the new content, so a follow-up sync fetches nothing.
      h.reset();
      await manager.refreshSession(session);
      expect(h.contentPrepares()).toBe(0);
    });

    it('creates the file and dir for a class not yet mirrored', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      h.addClass(1, 'FreshClass', '! fileout of FreshClass\n');

      await manager.syncClass(session, 'UserGlobals', 'FreshClass');

      expect(
        fs.readFileSync(path.join(root(session), '1-UserGlobals', 'FreshClass.gs'), 'utf-8'),
      ).toBe('! fileout of FreshClass\n');
    });

    it('writes a read-only file', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      h.setClassSource(1, 'MyClass', '! v2\n');
      await manager.syncClass(session, 'UserGlobals', 'MyClass');
      const stat = fs.statSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'));
      expect(stat.mode & 0o222).toBe(0);
    });

    it('is a no-op when the class is not found', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      await expect(manager.syncClass(session, 'UserGlobals', 'Ghost')).resolves.toBeUndefined();
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'Ghost.gs'))).toBe(false);
    });

    it('does nothing when sync is disabled for the login', async () => {
      const session = createMockSession({ sync_classes: false });
      await manager.syncClass(session, 'UserGlobals', 'MyClass');
      expect(fs.existsSync(root(session))).toBe(false);
    });
  });

  describe('removeClassFile (targeted delete)', () => {
    it('deletes the file and drops the persisted hash', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const file = path.join(root(session), '1-UserGlobals', 'MyClass.gs');
      expect(fs.existsSync(file)).toBe(true);

      manager.removeClassFile(session, 1, 'UserGlobals', 'MyClass');

      expect(fs.existsSync(file)).toBe(false);
      // Drop it from the image too; a follow-up sync should not flag a deletion.
      h.removeClass(1, 'MyClass');
      h.reset();
      await manager.refreshSession(session);
      expect(h.contentPrepares()).toBe(0);
    });

    it('does not create a state file when sync is disabled', () => {
      const session = createMockSession({ sync_classes: false });
      manager.removeClassFile(session, 1, 'UserGlobals', 'MyClass');
      expect(fs.existsSync(path.join(root(session), '.manifest.json'))).toBe(false);
    });
  });

  // A dictionary folder deleted on disk while its dictionary survived (the removal failed):
  // with its classes' saved hashes left in place, the next sync counts them unchanged.
  describe('forgetDictionary', () => {
    it('lets the next sync write a deleted dictionary folder back', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const dir = path.join(root(session), '1-UserGlobals');
      fs.rmSync(dir, { recursive: true, force: true });

      manager.forgetDictionary(session, 1, 'UserGlobals');
      await manager.refreshSession(session);

      expect(fs.existsSync(path.join(dir, 'MyClass.gs'))).toBe(true);
    });

    it('does not create a state file when sync is disabled', () => {
      const session = createMockSession({ sync_classes: false });

      manager.forgetDictionary(session, 1, 'UserGlobals');

      expect(fs.existsSync(path.join(root(session), '.manifest.json'))).toBe(false);
    });
  });

  describe('scheduleRefresh (debounced structural re-sync)', () => {
    it('coalesces rapid calls into a single refresh', async () => {
      vi.useFakeTimers();
      try {
        const session = createMockSession();
        const spy = vi.spyOn(manager, 'refreshSession').mockResolvedValue();
        manager.scheduleRefresh(session, 100);
        manager.scheduleRefresh(session, 100);
        manager.scheduleRefresh(session, 100);
        expect(spy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(120);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not schedule when sync is disabled', async () => {
      vi.useFakeTimers();
      try {
        const session = createMockSession({ sync_classes: false });
        const spy = vi.spyOn(manager, 'refreshSession').mockResolvedValue();
        manager.scheduleRefresh(session, 100);
        await vi.advanceTimersByTimeAsync(200);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('audit (missing classes are surfaced, not silently dropped)', () => {
    it('warns and skips the success toast when the server omits a requested class', async () => {
      const session = createMockSession();
      h.dropClass('Array'); // server silently omits Array from the content batch
      await manager.exportSession(session);

      expect(fs.existsSync(path.join(root(session), '2-Globals', 'Array.gs'))).toBe(false);
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'))).toBe(true);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('could not be written'),
      );
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
        expect.stringContaining('Synced GemStone classes'),
      );
    });

    it('does not record a missing class in state, so the next sync re-fetches it', async () => {
      const session = createMockSession();
      h.dropClass('Array');
      await manager.exportSession(session);
      h.reset(); // stop dropping
      await manager.refreshSession(session);
      expect(fs.existsSync(path.join(root(session), '2-Globals', 'Array.gs'))).toBe(true);
      expect(h.fetchedClasses()).toEqual(['Array']); // only the previously-missing one
    });
  });

  describe('a sync asked for while another runs on the same session', () => {
    const mirrorText = (s: ActiveSession, dir: string, file: string) =>
      fs.readFileSync(path.join(root(s), dir, file), 'utf-8');

    let hold: HeldWrite | undefined;
    afterEach(() => {
      hold?.restore();
      hold = undefined;
    });

    it('waits for the running sync instead of starting alongside it', async () => {
      const progress = countOpenProgress();
      hold = holdFirstWriteOf('MyClass.gs');
      const session = createMockSession();

      const first = manager.exportSession(session, true);
      await hold.reached;
      const second = manager.exportSession(session);
      await new Promise((r) => setTimeout(r, 20));
      expect(progress.open).toBe(1);

      hold.release();
      await Promise.all([first, second]);
      expect(progress.most).toBe(1);
    });

    it('runs once more afterwards, however many asked meanwhile', async () => {
      hold = holdFirstWriteOf('MyClass.gs');
      const session = createMockSession();

      const first = manager.exportSession(session, true);
      await hold.reached;
      const more = [
        manager.refreshSession(session),
        manager.exportSession(session),
        manager.refreshSession(session),
      ];
      hold.release();
      await Promise.all([first, ...more]);

      expect(h.boundLimitExecutorAsync).toHaveBeenCalledTimes(2);
    });

    it('picks up a change made after the running sync read the class', async () => {
      hold = holdFirstWriteOf('MyClass.gs');
      const session = createMockSession();

      const first = manager.exportSession(session, true);
      await hold.reached; // MyClass's old source is already fetched
      h.setClassSource(1, 'MyClass', '! fileout of MyClass v2\n');
      const second = manager.refreshSession(session);
      hold.release();
      await Promise.all([first, second]);

      expect(mirrorText(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass v2\n');
    });

    it('still reports the result to a user who asked during an automatic sync', async () => {
      hold = holdFirstWriteOf('MyClass.gs');
      const session = createMockSession();

      const first = manager.exportSession(session, true);
      await hold.reached;
      const second = manager.exportSession(session);
      hold.release();
      await Promise.all([first, second]);

      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        'GemStone classes already up to date.',
      );
    });

    it('lets the next sync start once the last one has ended', async () => {
      hold = holdFirstWriteOf('MyClass.gs');
      const session = createMockSession();
      const first = manager.exportSession(session, true);
      await hold.reached;
      hold.release();
      await first;

      h.setClassSource(1, 'MyClass', '! fileout of MyClass v2\n');
      await manager.refreshSession(session);

      expect(mirrorText(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass v2\n');
    });
  });

  describe('a class saved while a sync runs on the same session', () => {
    let hold: HeldWrite | undefined;
    afterEach(() => {
      hold?.restore();
      hold = undefined;
    });

    const myClassText = (s: ActiveSession) =>
      fs.readFileSync(path.join(root(s), '1-UserGlobals', 'MyClass.gs'), 'utf-8');

    // The sync has fetched MyClass's old source and is about to write it when the save lands.
    async function saveDuringSync(session: ActiveSession) {
      const held = holdFirstWriteOf('MyClass.gs');
      hold = held;
      const sync = manager.exportSession(session, true);
      await held.reached;
      h.setClassSource(1, 'MyClass', '! fileout of MyClass saved\n');
      const saved = manager.syncClass(session, 'UserGlobals', 'MyClass');
      return { sync, saved, held };
    }

    it('ends with the saved source in the mirror, not the source the sync read', async () => {
      const session = createMockSession();
      const { sync, saved, held } = await saveDuringSync(session);
      held.release();
      await Promise.all([sync, saved]);

      expect(myClassText(session)).toBe('! fileout of MyClass saved\n');
    });

    it('has the saved source in the mirror by the time the save resolves', async () => {
      const session = createMockSession();
      const { sync, saved, held } = await saveDuringSync(session);
      held.release();
      await saved;

      expect(myClassText(session)).toBe('! fileout of MyClass saved\n');
      await sync;
    });

    it('records the saved source, so the next sync fetches nothing', async () => {
      const session = createMockSession();
      const { sync, saved, held } = await saveDuringSync(session);
      held.release();
      await Promise.all([sync, saved]);

      h.reset();
      await manager.refreshSession(session);
      expect(h.contentPrepares()).toBe(0);
    });

    it('costs one class fetch after the sync, not another full sync', async () => {
      const progress = countOpenProgress();
      const session = createMockSession();
      const { sync, saved, held } = await saveDuringSync(session);
      const alsoSaved = [
        manager.syncClass(session, 'UserGlobals', 'OtherClass'),
        manager.syncClass(session, 'Globals', 'Array'),
      ];
      held.release();
      await Promise.all([sync, saved, ...alsoSaved]);

      expect(progress.most).toBe(1);
      expect(vscode.window.withProgress).toHaveBeenCalledTimes(1);
      // One executor for the sync, then one per saved class.
      expect(h.boundLimitExecutorAsync).toHaveBeenCalledTimes(4);
    });

    it('still writes directly when no sync is running', async () => {
      const session = createMockSession();
      await manager.exportSession(session, true);
      hold = holdFirstWriteOf('nothing-held.gs');
      h.setClassSource(1, 'MyClass', '! fileout of MyClass saved\n');

      await manager.syncClass(session, 'UserGlobals', 'MyClass');

      expect(myClassText(session)).toBe('! fileout of MyClass saved\n');
      expect(vscode.window.withProgress).toHaveBeenCalledTimes(1); // only the first sync
    });
  });

  describe('a sync while it waits for the stone', () => {
    /** Holds the next sync's first request whose label starts with `step`, until `release`. */
    function holdRequest(step: string, then: 'answer' | 'stop' = 'answer') {
      let reached!: () => void;
      let release!: () => void;
      const atRequest = new Promise<void>((r) => (reached = r));
      const released = new Promise<void>((r) => (release = r));
      h.boundLimitExecutorAsync.mockImplementationOnce(() => {
        const exec = h.makeExecutor();
        let held = false;
        return async (label: string, code: string, max: number) => {
          if (!held && label.startsWith(step)) {
            held = true;
            reached();
            await released;
            if (then === 'stop') throw new NbCancelledError();
          }
          return exec(label, code, max);
        };
      });
      return { atRequest, release };
    }

    it('lets the user change mirror files meanwhile', async () => {
      const session = createMockSession();
      const held = holdRequest('content');

      const sync = manager.exportSession(session, true);
      await held.atRequest;
      expect(manager.isWriting).toBe(false);
      held.release();
      await sync;

      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'))).toBe(true);
    });

    it('reports nothing and records nothing when a logout stops it', async () => {
      const session = createMockSession();
      const held = holdRequest('manifest', 'stop');

      const sync = manager.exportSession(session);
      await held.atRequest;
      const folder = manager.getSessionRoot(session)!;
      manager.releaseSession(session.id);
      held.release();
      await sync;

      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(folder, '.manifest.json'))).toBe(false);
    });

    it('writes no class once the session has logged out', async () => {
      const session = createMockSession();
      const held = holdRequest('content');

      const sync = manager.exportSession(session);
      await held.atRequest;
      const folder = manager.getSessionRoot(session)!;
      manager.releaseSession(session.id);
      held.release();
      await sync;

      expect(fs.existsSync(path.join(folder, '1-UserGlobals', 'MyClass.gs'))).toBe(false);
      expect(fs.existsSync(path.join(folder, '.manifest.json'))).toBe(false);
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });
  });

  describe("a sync gives way to the user's own calls", () => {
    // Lets the test start a call of the user's, as Execute It does.
    const startsCalls = { GciTsNbExecute: () => ({ success: true, err: { number: 0 } }) };
    const mirrored = (session: ActiveSession, cls: string) =>
      fs.existsSync(path.join(root(session), '1-UserGlobals', `${cls}.gs`));
    const gaveWay = () =>
      vi
        .mocked(manager.ensureLogChannel()!.appendLine)
        .mock.calls.some(([line]) => line.includes('gave way'));

    function holdManifest() {
      let reached!: () => void;
      let release!: () => void;
      const atRequest = new Promise<void>((r) => (reached = r));
      const released = new Promise<void>((r) => (release = r));
      h.boundLimitExecutorAsync.mockImplementationOnce(() => {
        const exec = h.makeExecutor();
        return async (label: string, code: string, max: number) => {
          if (label.startsWith('manifest')) {
            reached();
            await released;
          }
          return exec(label, code, max);
        };
      });
      return { atRequest, release };
    }

    it('stops without a message while the user runs something, then finishes once it ends', async () => {
      const session = createMockSession(undefined, startsCalls);
      const held = holdManifest();
      let finished = false;

      const sync = manager.exportSession(session).then(() => (finished = true));
      await held.atRequest;
      startNonBlockingCall(session);
      held.release();
      await vi.waitFor(() => expect(gaveWay()).toBe(true));

      expect(mirrored(session, 'MyClass')).toBe(false);
      expect(finished).toBe(false);
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();

      session.forgetUncollectedCall();
      await sync;
      expect(mirrored(session, 'MyClass')).toBe(true);
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it("writes a saved class once the user's run ends", async () => {
      const session = createMockSession(undefined, startsCalls);
      await manager.exportSession(session);
      h.addClass(1, 'FreshClass', '! fileout of FreshClass\n');
      startNonBlockingCall(session);

      const write = manager.syncClass(session, 'UserGlobals', 'FreshClass');
      await vi.waitFor(() => expect(gaveWay()).toBe(true));
      expect(mirrored(session, 'FreshClass')).toBe(false);

      session.forgetUncollectedCall();
      await write;
      expect(mirrored(session, 'FreshClass')).toBe(true);
    });

    it('stops waiting when the session logs out', async () => {
      const session = createMockSession(undefined, startsCalls);
      startNonBlockingCall(session);

      const sync = manager.exportSession(session);
      await vi.waitFor(() => expect(gaveWay()).toBe(true));
      manager.releaseSession(session.id);

      await sync;
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });
  });

  describe("a sync's Cancel", () => {
    function cancellableToken() {
      const listeners: (() => void)[] = [];
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: (listener: () => void) => {
          listeners.push(listener);
          return { dispose: () => {} };
        },
      };
      const cancel = () => {
        token.isCancellationRequested = true;
        for (const listener of listeners) listener();
      };
      return { token: token as unknown as vscode.CancellationToken, cancel };
    }

    it('starts no request after it', async () => {
      const sent = vi.fn(async () => 'answer');
      h.boundLimitExecutorAsync.mockImplementationOnce(() => sent);
      const { token, cancel } = cancellableToken();
      const { exec } = stoppableSyncExecutor(createMockSession(), token);

      cancel();

      await expect(exec('content:fetch', 'code', 10)).rejects.toBeInstanceOf(NbCancelledError);
      expect(sent).not.toHaveBeenCalled();
    });

    it('stops a request still waiting for the session', () => {
      const { token, cancel } = cancellableToken();
      stoppableSyncExecutor(createMockSession(), token);
      const waitingStop = h.boundLimitExecutorAsync.mock.lastCall?.[2];

      cancel();

      expect(waitingStop?.aborted).toBe(true);
    });
  });

  describe('mirror work on one session runs one job at a time', () => {
    let hold: HeldWrite | undefined;
    afterEach(() => {
      hold?.restore();
      hold = undefined;
    });

    const text = (s: ActiveSession, dir: string, file: string) =>
      fs.readFileSync(path.join(root(s), dir, file), 'utf-8');

    it('a full sync waits for a save that is still writing', async () => {
      const progress = countOpenProgress();
      const session = createMockSession();
      await manager.exportSession(session, true);
      hold = holdFirstWriteOf('MyClass.gs');
      h.setClassSource(1, 'MyClass', '! fileout of MyClass saved\n');

      const saved = manager.syncClass(session, 'UserGlobals', 'MyClass');
      await hold.reached;
      h.setClassSource(1, 'MyClass', '! fileout of MyClass committed\n');
      const sync = manager.refreshSession(session);
      await new Promise((r) => setTimeout(r, 20));
      expect(progress.tokens).toHaveLength(1); // only the first sync so far

      hold.release();
      await Promise.all([saved, sync]);
      expect(progress.tokens).toHaveLength(2);
      expect(text(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass committed\n');
      h.reset();
      await manager.refreshSession(session);
      expect(h.contentPrepares()).toBe(0); // the recorded hash matches the file
    });

    it('a second save of one class waits for the first and ends with the newer source', async () => {
      const session = createMockSession();
      await manager.exportSession(session, true);
      vi.mocked(h.boundLimitExecutorAsync).mockClear();
      hold = holdFirstWriteOf('MyClass.gs');

      h.setClassSource(1, 'MyClass', '! v2\n');
      const first = manager.syncClass(session, 'UserGlobals', 'MyClass');
      await hold.reached;
      h.setClassSource(1, 'MyClass', '! v3\n');
      const second = manager.syncClass(session, 'UserGlobals', 'MyClass');
      expect(h.boundLimitExecutorAsync).toHaveBeenCalledTimes(1);

      hold.release();
      await Promise.all([first, second]);
      expect(text(session, '1-UserGlobals', 'MyClass.gs')).toBe('! v3\n');
    });

    it('a failed sync still runs the sync asked for during it, and fails only its own caller', async () => {
      const session = createMockSession();
      hold = holdFirstWriteOf('MyClass.gs');
      vi.mocked(vscode.window.withProgress).mockImplementationOnce(async (_opts, task) => {
        await task({ report: vi.fn() }, quietToken());
        throw new Error('sync failed');
      });

      const failing = manager.exportSession(session, true);
      await hold.reached;
      h.setClassSource(1, 'MyClass', '! fileout of MyClass v2\n');
      const asked = manager.refreshSession(session);
      hold.release();

      await expect(failing).rejects.toThrow('sync failed');
      await expect(asked).resolves.toBeUndefined();
      expect(text(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass v2\n');
    });

    it('a save that a failed sync was to cover is still written', async () => {
      const session = createMockSession();
      await manager.exportSession(session, true);
      hold = holdFirstWriteOf('OtherClass.gs');
      h.setClassSource(1, 'OtherClass', '! fileout of OtherClass saved\n');
      const busy = manager.syncClass(session, 'UserGlobals', 'OtherClass');
      await hold.reached;

      vi.mocked(vscode.window.withProgress).mockRejectedValueOnce(new Error('sync failed'));
      const failing = manager.refreshSession(session);
      h.setClassSource(1, 'MyClass', '! fileout of MyClass saved\n');
      const saved = manager.syncClass(session, 'UserGlobals', 'MyClass');
      hold.release();

      await expect(failing).rejects.toThrow('sync failed');
      await Promise.all([busy, saved]);
      expect(text(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass saved\n');
    });

    const failNextSyncOn = (step: string) => () => {
      const failing = () => {
        const exec = h.makeExecutor();
        return (label: string, code: string, max: number) => {
          if (label.startsWith(step)) throw new Error('GCI error');
          return exec(label, code, max);
        };
      };
      h.boundLimitExecutorAsync.mockImplementationOnce(() => {
        const exec = failing();
        return async (label: string, code: string, max: number) => exec(label, code, max);
      });
    };

    it.each([
      ['whose manifest fetch fails', failNextSyncOn('manifest')],
      ['whose class fetch fails', failNextSyncOn('content')],
      ['that the server leaves the class out of', () => h.dropClass('MyClass')],
    ])('a save covered by a sync %s is still written', async (_, failSync) => {
      const session = createMockSession();
      await manager.exportSession(session, true);
      hold = holdFirstWriteOf('OtherClass.gs');
      h.setClassSource(1, 'OtherClass', '! fileout of OtherClass saved\n');
      const busy = manager.syncClass(session, 'UserGlobals', 'OtherClass');
      await hold.reached;

      const failing = manager.refreshSession(session);
      h.setClassSource(1, 'MyClass', '! fileout of MyClass saved\n');
      const saved = manager.syncClass(session, 'UserGlobals', 'MyClass');
      failSync();
      hold.release();

      await Promise.all([busy, failing, saved]);
      expect(text(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass saved\n');
    });

    it.each([
      ['its check for changes', 'manifest'],
      ['its class fetch', 'content'],
    ])("stops %s on the stone when the sync's notice is cancelled", async (_, step) => {
      const listeners: (() => void)[] = [];
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: (listener: () => void) => {
          listeners.push(listener);
          return { dispose: () => {} };
        },
      };
      vi.mocked(vscode.window.withProgress).mockImplementationOnce(
        async (_opts, task) =>
          await task({ report: vi.fn() }, token as unknown as vscode.CancellationToken),
      );
      const stopOnStone = vi.fn();
      let started!: () => void;
      const running = new Promise<void>((r) => (started = r));
      h.boundLimitExecutorAsync.mockImplementationOnce((_session, onStart) => {
        const exec = h.makeExecutor();
        return async (label: string, code: string, max: number) => {
          if (!label.startsWith(step)) return exec(label, code, max);
          return await new Promise<string>((_resolve, reject) => {
            onStart?.(() => {
              stopOnStone();
              reject(new Error('stopped'));
            });
            started();
          });
        };
      });
      const session = createMockSession();

      const sync = manager.exportSession(session);
      await running;
      token.isCancellationRequested = true;
      for (const listener of listeners) listener();
      await sync;

      expect(stopOnStone).toHaveBeenCalledOnce();
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'))).toBe(false);
    });

    it('a cancelled sync drops the syncs asked for during it, but still writes saves', async () => {
      const progress = countOpenProgress();
      const session = createMockSession();
      hold = holdFirstWriteOf('MyClass.gs');

      const cancelled = manager.exportSession(session, true);
      await hold.reached;
      const asked = [manager.refreshSession(session), manager.exportSession(session)];
      h.setClassSource(1, 'OtherClass', '! fileout of OtherClass saved\n');
      const saved = manager.syncClass(session, 'UserGlobals', 'OtherClass');
      progress.tokens[0].isCancellationRequested = true;
      hold.release();
      await Promise.all([cancelled, ...asked, saved]);

      expect(progress.tokens).toHaveLength(1);
      expect(text(session, '1-UserGlobals', 'OtherClass.gs')).toBe(
        '! fileout of OtherClass saved\n',
      );
    });

    it('a class deleted during a sync stays deleted, on disk and in the recorded state', async () => {
      const session = createMockSession();
      hold = holdFirstWriteOf('MyClass.gs');
      const sync = manager.exportSession(session, true);
      await hold.reached;

      h.removeClass(1, 'OtherClass');
      const file = path.join(root(session), '1-UserGlobals', 'OtherClass.gs');
      manager.removeClassFile(session, 1, 'UserGlobals', 'OtherClass');
      hold.release();
      await sync;
      await new Promise((r) => setTimeout(r, 20)); // the queued delete runs after the sync

      expect(fs.existsSync(file)).toBe(false);
      const state = JSON.parse(
        fs.readFileSync(path.join(root(session), '.manifest.json'), 'utf-8'),
      );
      expect(Object.keys(state.classes).some((k) => k.includes('OtherClass'))).toBe(false);
    });

    it('a sync asked for from inside the start of another still waits for it', async () => {
      const progress = countOpenProgress();
      const counting = vi.mocked(vscode.window.withProgress).getMockImplementation()!;
      const session = createMockSession();
      let fromInside: Promise<void> | undefined;
      vi.mocked(vscode.window.withProgress).mockImplementationOnce((opts, task) => {
        // VS Code runs the task at once, before the first sync's own code has awaited anything.
        fromInside = manager.refreshSession(session);
        return counting(opts, task);
      });

      await manager.exportSession(session, true);
      await fromInside;

      expect(progress.tokens).toHaveLength(2);
      expect(progress.most).toBe(1);
    });

    it('the last request for a class wins: a class deleted then created again is kept', async () => {
      const session = createMockSession();
      hold = holdFirstWriteOf('MyClass.gs');
      const sync = manager.exportSession(session, true);
      await hold.reached;

      manager.removeClassFile(session, 1, 'UserGlobals', 'MyClass');
      h.setClassSource(1, 'MyClass', '! fileout of MyClass again\n');
      const saved = manager.syncClass(session, 'UserGlobals', 'MyClass');
      hold.release();
      await Promise.all([sync, saved]);

      expect(text(session, '1-UserGlobals', 'MyClass.gs')).toBe('! fileout of MyClass again\n');
    });

    it('fills a new mirror folder chosen while a sync was running', async () => {
      const session = createMockSession();
      hold = holdFirstWriteOf('MyClass.gs');
      const sync = manager.exportSession(session, true);
      await hold.reached;

      const moved = path.join(tmpDir, 'moved');
      setConfig('mirrorFolder', moved);
      const changed = manager.mirrorFolderChanged([session]);
      hold.release();
      await sync.catch(() => undefined);
      await changed;

      const r = path.join(moved, 'localhost', 'gs64stone', 'DataCurator');
      expect(fs.readFileSync(path.join(r, '1-UserGlobals', 'MyClass.gs'), 'utf-8')).toBe(
        '! fileout of MyClass\n',
      );
    });

    it("fills a new mirror folder even when the old folder's sync is cancelled", async () => {
      const progress = countOpenProgress();
      const session = createMockSession();
      hold = holdFirstWriteOf('MyClass.gs');
      const sync = manager.exportSession(session, true);
      await hold.reached;

      const moved = path.join(tmpDir, 'moved');
      setConfig('mirrorFolder', moved);
      const changed = manager.mirrorFolderChanged([session]);
      progress.tokens[0].isCancellationRequested = true;
      hold.release();
      await sync;
      await changed;

      const r = path.join(moved, 'localhost', 'gs64stone', 'DataCurator');
      expect(fs.readFileSync(path.join(r, '1-UserGlobals', 'MyClass.gs'), 'utf-8')).toBe(
        '! fileout of MyClass\n',
      );
    });
  });

  describe('file events from the mirror', () => {
    let hold: HeldWrite | undefined;
    afterEach(() => {
      hold?.restore();
      hold = undefined;
    });

    it('are ignored until every write in progress has finished, across sessions', async () => {
      hold = holdFirstWriteOf('MyClass.gs');
      const one = createMockSession();
      const two = fakeActiveSession({
        id: 2,
        gci: {},
        handle: {},
        login: { ...one.login, gs_user: 'SystemUser' },
        stoneVersion: '3.7.2',
      });

      const slow = manager.exportSession(one, true);
      await hold.reached;
      await manager.exportSession(two, true); // runs alongside, and finishes first
      expect(manager.isWriting).toBe(true);

      hold.release();
      await slow;
      expect(manager.isWriting).toBe(false);
    });
  });

  describe('readOnlyMirror setting', () => {
    it('writes writable files when disabled (fewer syscalls on slow filesystems)', async () => {
      (vscode as unknown as { __setConfigValue: (k: string, v: unknown) => void }).__setConfigValue(
        'classSync.readOnlyMirror',
        false,
      );
      const session = createMockSession();
      await manager.exportSession(session);
      const stat = fs.statSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'));
      expect(stat.mode & 0o222).not.toBe(0); // writable
    });

    it('overwrites an existing read-only file on the next sync', async () => {
      const session = createMockSession();
      await manager.exportSession(session); // writes read-only files
      h.setClassSource(1, 'MyClass', '! fileout of MyClass v2\n');
      await manager.refreshSession(session); // must make it writable, rewrite, re-lock
      expect(
        fs.readFileSync(path.join(root(session), '1-UserGlobals', 'MyClass.gs'), 'utf-8'),
      ).toBe('! fileout of MyClass v2\n');
    });
  });

  describe('deleteSessionFiles', () => {
    it('removes the mirror and empty ancestors', async () => {
      const session = createMockSession();
      await manager.exportSession(session);
      const r = root(session);
      expect(fs.existsSync(r)).toBe(true);
      manager.deleteSessionFiles(session);
      expect(fs.existsSync(r)).toBe(false);
      // localhost/gs64stone now empty → cleaned up, but not the mirror folder itself
      expect(fs.existsSync(path.join(mirrorDir, 'localhost'))).toBe(false);
      expect(fs.existsSync(mirrorDir)).toBe(true);
    });

    it('is a no-op when the mirror does not exist', () => {
      expect(() => manager.deleteSessionFiles(createMockSession())).not.toThrow();
    });
  });

  describe('package.json', () => {
    const settings = () => {
      const pkg = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf-8'),
      );
      const group = pkg.contributes.configuration.find(
        (g: { properties?: Record<string, unknown> }) => g.properties?.['gemstone.mirrorFolder'],
      );
      return group.properties as Record<
        string,
        { description?: string; markdownDescription?: string; markdownDeprecationMessage?: string }
      >;
    };

    it('describes mirrorFolder as a plain folder, with no placeholders', () => {
      const s = settings()['gemstone.mirrorFolder'];
      const text = s.markdownDescription ?? s.description ?? '';
      expect(text).not.toMatch(/\{\w+\}/);
      expect(text).not.toContain('Go to Definition');
    });
  });
});
