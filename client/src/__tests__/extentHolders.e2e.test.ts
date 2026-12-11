import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  holderDetailsEnv,
  holderDetailsCommand,
  lsofHolderPids,
  parseHolderDetails,
  parseProcHolders,
  procHoldersScript,
  sessionHolders,
} from '../extentHolders';

/**
 * The extent probe against real processes holding a real file.
 *
 * The unit tests pin the parsers to captured output, which is only ever as
 * honest as the capture. This drives the actual probe on the actual machine,
 * and it exists because a faster-looking probe (`lsof -b`) was measured at
 * fifteen times the speed and returns *nothing at all* on a real extent — a
 * mocked test agreed with it happily. A probe that answers "nobody" for a
 * database with live gems would have Jasper stop a stone on top of them, so
 * this layer is worth exercising for real.
 *
 * Deterministic by construction: every wait polls for the condition with a
 * deadline rather than sleeping a guessed interval, each test owns a directory
 * nothing else can see, and every process it starts is killed by its own
 * teardown whether the test passed or not.
 */

/** Windows runs its servers inside WSL, where Jasper's probes go through
 *  `wsl.exe`; this harness has no way to spawn a holder on that side. */
const NOT_POSIX = process.platform === 'win32';
const ON_MAC = process.platform === 'darwin';

const PROBE_TIMEOUT_MS = 5_000;

function lsofAvailable(): boolean {
  try {
    execFileSync('sh', ['-c', 'command -v lsof'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Resolved at load, not in a `beforeAll`, so it can gate `skipIf`: a guard
 *  inside the body would let a machine without the probe report passing tests
 *  that asserted nothing. */
const NO_PROBE = NOT_POSIX || (ON_MAC && !lsofAvailable());

function succeeds(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** How to start a process in a mount namespace of its own, the way a container
 *  does. Unprivileged first; Ubuntu 23.10+ forbids that, and there `sudo`
 *  makes the namespace instead, where it may (CI). Undefined: skip. */
function namespaceLauncher(): 'unprivileged' | 'sudo' | undefined {
  if (process.platform !== 'linux') return undefined;
  const bindCheck = ['sh', '-c', 'mount --bind "$1" "$1"', 'check', os.tmpdir()];
  if (succeeds('unshare', ['-rm', ...bindCheck])) return 'unprivileged';
  if (succeeds('sudo', ['-n', 'unshare', '-m', ...bindCheck])) return 'sudo';
  return undefined;
}
const LAUNCHER = NO_PROBE ? undefined : namespaceLauncher();
const NO_NAMESPACES = LAUNCHER === undefined;

/** root opens a file whatever its mode, so it can't make one it cannot read. */
const IS_ROOT = process.getuid?.() === 0;

/** A Canadian user's locale, which on macOS prints `lstart` day first. Linux
 *  `ps` prints month first whatever the locale, so there it only supplies a
 *  UTF-8 character set (en_CA may not be installed on a CI runner). */
const USER_LOCALE = ON_MAC ? 'en_CA.UTF-8' : 'C.UTF-8';

/** The environment without any locale setting, for a test to add the user's. */
const NO_LOCALE = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key !== 'LANG' && !key.startsWith('LC_')),
);

/** The production probe, run for real: the `/proc` scan, or `lsof` on macOS.
 *  `userLocale` is the locale VS Code was started with. */
async function findHolders(extent: string, userLocale: Record<string, string> = {}) {
  const pids = ON_MAC
    ? await lsofHolderPids([extent], PROBE_TIMEOUT_MS)
    : parseProcHolders(
        execFileSync('sh', ['-c', procHoldersScript([extent])], {
          encoding: 'utf-8',
          timeout: PROBE_TIMEOUT_MS,
        }),
      );
  if (pids === undefined) throw new Error(`the scan could not identify ${extent}`);
  if (pids.length === 0) return [];
  return parseHolderDetails(
    execFileSync('sh', ['-c', holderDetailsCommand(pids)], {
      encoding: 'utf-8',
      timeout: PROBE_TIMEOUT_MS,
      env: { ...NO_LOCALE, ...userLocale, ...holderDetailsEnv(userLocale) },
    }),
  );
}

/** Poll until the predicate holds, or fail saying what was still true. Never a
 *  fixed sleep: a process takes an unknown moment to open a file, and a guess
 *  is either slow on every run or wrong on a loaded machine. */
async function waitFor<T>(
  describeFailure: string,
  produce: () => Promise<T>,
  holds: (value: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await produce();
  while (!holds(last) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    last = await produce();
  }
  if (!holds(last)) {
    throw new Error(`${describeFailure} within ${timeoutMs}ms; last saw ${JSON.stringify(last)}`);
  }
  return last;
}

describe('finding what holds an extent open, against real processes', () => {
  let dir: string;
  let extent: string;
  const started: ChildProcess[] = [];
  /** Holders not in a `started` process's group: a sudo-launched one's group
   *  leader is root's, which this user cannot signal. */
  const holderPids: number[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-extent-e2e-'));
    extent = path.join(dir, 'extent0.dbf');
    fs.writeFileSync(extent, 'not really an extent');
  });

  afterEach(async () => {
    for (const child of started.splice(0)) {
      try {
        // The whole group: the holder is a shell that forked a sleep, and
        // leaving either behind would hold the next test's file open.
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone, which is the outcome we wanted anyway.
      }
    }
    for (const pid of holderPids.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A process that really holds the extent open, the way a gem does.
   *
   * `extraArgs` land on the command line without being used, which is how a
   * holder is made to look like one of the stone's own housekeeping gems:
   * those name their stone in argv (`gem reclaimgcgem gs64stone 1`) and a
   * session's gem does not. That difference is the whole of `sessionHolders`.
   */
  function startHolder(...extraArgs: string[]): ChildProcess {
    return startHolderOf(extent, ...extraArgs);
  }

  function startHolderOf(file: string, ...extraArgs: string[]): ChildProcess {
    const child = spawn(
      'sh',
      ['-c', 'exec 3< "$1"; while : ; do sleep 1; done', 'holder', file, ...extraArgs],
      { detached: true, stdio: 'ignore' },
    );
    started.push(child);
    return child;
  }

  it.skipIf(NO_PROBE)('finds nothing when nothing has the extent open', async () => {
    expect(await findHolders(extent)).toEqual([]);
  });

  it.skipIf(NO_PROBE)(
    'finds a holder that opened the extent through a symlinked folder',
    async () => {
      const link = path.join(dir, 'via-link');
      fs.symlinkSync(dir, link);
      const holder = startHolderOf(path.join(link, 'extent0.dbf'));

      await waitFor(
        'the holder never appeared',
        () => findHolders(extent),
        (holders) => holders.some((h) => h.pid === holder.pid),
      );
    },
  );

  it.skipIf(NO_PROBE)(
    'finds a holder of the file an extent symlink points to, whatever its name',
    async () => {
      // A database can keep its extent elsewhere, with `extent0.dbf` only a link
      // to it. The holder's descriptor names the real file, not extent0.dbf.
      const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-extent-e2e-real-'));
      try {
        const real = path.join(realDir, 'db1.dbf');
        fs.writeFileSync(real, 'the real extent');
        fs.rmSync(extent);
        fs.symlinkSync(real, extent);
        const holder = startHolderOf(real);

        await waitFor(
          'the holder never appeared',
          () => findHolders(extent),
          (holders) => holders.some((h) => h.pid === holder.pid),
        );
      } finally {
        fs.rmSync(realDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(NO_NAMESPACES)(
    'finds a holder in another mount namespace that opened the extent through a bind mount',
    async () => {
      // A gem in a container. Its descriptor names a mount that exists only in
      // its own namespace, so the scanning shell's mountinfo cannot place it,
      // and the path it opened is not one this side can see at all.
      const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-extent-e2e-bind-'));
      // The holder reports its own pid: under `sudo` the spawned process is
      // sudo's, not the holder's.
      const pidFile = path.join(dir, 'holder.pid');
      const hold = 'echo $$ > "$3"; exec 3< "$2/extent0.dbf"; while : ; do sleep 1; done';
      // Under `sudo` the mount is made as root, then the holder drops back to
      // this user before opening the extent: the scan sees only this user's
      // processes, so a root-owned holder would be missed for the wrong reason.
      const [command, ...args] =
        LAUNCHER === 'sudo'
          ? [
              'sudo',
              '-n',
              'unshare',
              '-m',
              'sh',
              '-c',
              `mount --bind "$1" "$2" && exec setpriv --reuid=${process.getuid!()} ` +
                `--regid=${process.getgid!()} --init-groups sh -c "$4" holder "$1" "$2" "$3"`,
              'launcher',
              dir,
              mountPoint,
              pidFile,
              hold,
            ]
          : [
              'unshare',
              '-rm',
              'sh',
              '-c',
              `mount --bind "$1" "$2" && ${hold}`,
              'holder',
              dir,
              mountPoint,
              pidFile,
            ];
      try {
        started.push(spawn(command, args, { detached: true, stdio: 'ignore' }));

        const holderPid = await waitFor(
          'the holder never wrote its pid',
          async () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf-8')) : 0),
          (pid) => pid > 0,
        );
        holderPids.push(holderPid);

        await waitFor(
          'the holder never appeared',
          () => findHolders(extent),
          (holders) => holders.some((h) => h.pid === holderPid),
        );
      } finally {
        fs.rmSync(mountPoint, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(NO_PROBE)(
    'finds a holder of an extent whose name has glob characters in it',
    async () => {
      // `[1]` in a find pattern matches the character 1, not the text "[1]", so
      // an unescaped name would not even match itself.
      const odd = path.join(dir, 'extent[1]*?.dbf');
      fs.writeFileSync(odd, 'an oddly named extent');
      const holder = startHolderOf(odd);

      await waitFor(
        'the holder never appeared',
        () => findHolders(odd),
        (holders) => holders.some((h) => h.pid === holder.pid),
      );
    },
  );

  it.skipIf(NO_PROBE || ON_MAC || IS_ROOT)(
    'says it could not check, not that nobody holds it, when it cannot open the extent',
    async () => {
      // The scan identifies an extent by opening it. A holder of the user's own
      // on a file the user may not read would otherwise read as "nobody", and a
      // stop would go ahead without asking.
      const holder = startHolder();
      await waitFor(
        'the holder never appeared',
        () => findHolders(extent),
        (holders) => holders.some((h) => h.pid === holder.pid),
      );
      fs.chmodSync(extent, 0o000);

      const output = execFileSync('sh', ['-c', procHoldersScript([extent])], {
        encoding: 'utf-8',
        timeout: PROBE_TIMEOUT_MS,
      });

      expect(parseProcHolders(output)).toBeUndefined();
    },
  );

  it.skipIf(NO_PROBE || ON_MAC || IS_ROOT)(
    'says it could not check when only some of the extents can be opened',
    async () => {
      // The usual database has more than one extent. A readable extent0 must not
      // answer for an unreadable extent1 that something holds.
      const second = path.join(dir, 'extent1.dbf');
      fs.writeFileSync(second, 'the second extent');
      startHolderOf(second);
      fs.chmodSync(second, 0o000);

      const output = execFileSync('sh', ['-c', procHoldersScript([extent, second])], {
        encoding: 'utf-8',
        timeout: PROBE_TIMEOUT_MS,
      });

      expect(parseProcHolders(output)).toBeUndefined();
    },
  );

  it.skipIf(NO_PROBE || ON_MAC)('still finds a holder when another extent has gone', async () => {
    // Nothing can hold a file that is not there, so a missing extent is not a
    // gap in the answer.
    const holder = startHolder();
    const gone = path.join(dir, 'extent1.dbf');

    await waitFor(
      'the holder never appeared',
      async () =>
        parseProcHolders(
          execFileSync('sh', ['-c', procHoldersScript([extent, gone])], {
            encoding: 'utf-8',
            timeout: PROBE_TIMEOUT_MS,
          }),
        ),
      (pids) => pids?.includes(holder.pid!) ?? false,
    );
  });

  it.skipIf(NO_PROBE)('ignores a process holding another file of the same name', async () => {
    // Every database's first extent is called extent0.dbf.
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-extent-e2e-other-'));
    try {
      const other = path.join(otherDir, 'extent0.dbf');
      fs.writeFileSync(other, 'another database');
      const stranger = startHolderOf(other);
      const holder = startHolder();
      // Until the stranger has its file open, there is nothing to ignore.
      await waitFor(
        'the stranger never opened its file',
        () => findHolders(other),
        (holders) => holders.some((h) => h.pid === stranger.pid),
      );

      const found = await waitFor(
        'the holder never appeared',
        () => findHolders(extent),
        (holders) => holders.some((h) => h.pid === holder.pid),
      );

      expect(found.map((h) => h.pid)).not.toContain(stranger.pid);
    } finally {
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it.skipIf(NO_PROBE)('names the process that has the extent open', async () => {
    const holder = startHolder();

    const found = await waitFor(
      'the holder never appeared',
      () => findHolders(extent),
      (holders) => holders.some((h) => h.pid === holder.pid),
    );

    const mine = found.find((h) => h.pid === holder.pid)!;
    // The parser has to get every field off a real `ps` line, not just the pid.
    expect(mine.user).toBe(os.userInfo().username);
    expect(mine.startedAt).toMatch(/\d{4}$/);
    expect(mine.command).toContain('holder');
  });

  it.skipIf(NO_PROBE)('stops naming it once it has gone', async () => {
    const holder = startHolder();
    await waitFor(
      'the holder never appeared',
      () => findHolders(extent),
      (holders) => holders.some((h) => h.pid === holder.pid),
    );

    process.kill(-holder.pid!, 'SIGKILL');

    await waitFor(
      'the holder was still listed after it was killed',
      () => findHolders(extent),
      (holders) => !holders.some((h) => h.pid === holder.pid),
    );
  });

  it.skipIf(NO_PROBE)('tells a session process from one of the stone’s own', async () => {
    const stoneName = 'gs64stone_probe_e2e';
    const housekeeping = startHolder(stoneName);
    const session = startHolder();

    const found = await waitFor(
      'both holders never appeared together',
      () => findHolders(extent),
      (holders) =>
        holders.some((h) => h.pid === housekeeping.pid) &&
        holders.some((h) => h.pid === session.pid),
    );

    const attached = sessionHolders(found, stoneName);
    expect(attached.map((h) => h.pid)).toContain(session.pid);
    expect(attached.map((h) => h.pid)).not.toContain(housekeeping.pid);
  });

  it.skipIf(NO_PROBE)(
    'tells the stone’s own processes apart when the user’s date format puts the day first',
    async () => {
      const stoneName = 'gs64stone_probe_e2e';
      const housekeeping = startHolder(stoneName);

      const found = await waitFor(
        'the holder never appeared with its command',
        () => findHolders(extent, { LANG: USER_LOCALE, LC_ALL: USER_LOCALE }),
        (holders) => holders.some((h) => h.pid === housekeeping.pid && h.command !== ''),
      );

      expect(sessionHolders(found, stoneName).map((h) => h.pid)).not.toContain(housekeeping.pid);
    },
  );

  it.skipIf(NO_PROBE)('keeps a non-ASCII stone name intact in its holders’ commands', async () => {
    const stoneName = 'pâtisserie_probe_e2e';
    const housekeeping = startHolder(stoneName);

    const found = await waitFor(
      'the holder never appeared',
      () => findHolders(extent, { LANG: USER_LOCALE }),
      (holders) => holders.some((h) => h.pid === housekeeping.pid),
    );

    expect(found.find((h) => h.pid === housekeeping.pid)?.command).toContain(stoneName);
  });

  it.skipIf(NO_PROBE)(
    'keeps a non-ASCII stone name intact when the user sets only LC_ALL',
    async () => {
      const stoneName = 'pâtisserie_probe_e2e';
      const housekeeping = startHolder(stoneName);

      const found = await waitFor(
        'the holder never appeared',
        () => findHolders(extent, { LC_ALL: USER_LOCALE }),
        (holders) => holders.some((h) => h.pid === housekeeping.pid),
      );

      expect(found.find((h) => h.pid === housekeeping.pid)?.command).toContain(stoneName);
    },
  );

  it.skipIf(NO_PROBE)('reads every one of several holders, not just the first', async () => {
    const holders = [startHolder(), startHolder(), startHolder()];

    const found = await waitFor(
      'not all holders appeared',
      () => findHolders(extent),
      (seen) => holders.every((h) => seen.some((s) => s.pid === h.pid)),
    );

    for (const holder of holders) {
      expect(found.map((h) => h.pid)).toContain(holder.pid);
    }
  });
});
