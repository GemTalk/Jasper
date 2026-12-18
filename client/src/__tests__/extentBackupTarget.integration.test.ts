import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Real GCI, but stub the `vscode` module the query layer pulls in via gciLog.
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { useIntegrationTest } from './useIntegrationTest';
import { GciLibrary } from '../gciLibrary';
import * as q from '../browserQueries';
import { ActiveSession } from '../activeSession';
import { testActiveSession } from './testActiveSession';
import { extentFileNames } from '../queries/extentBackup';
import { resolveExtentBackupSession, runOnlineExtentBackup } from '../manager/extentBackupManager';
import { databaseOnThisMachine } from '../databaseForLogin';
import { refreshWslNetworkInfo } from '../wslBridge';
import type { DatabaseNode } from '../manager/databaseTreeProvider';
import type { GemStoneDatabase } from '../sysadminTypes';

/**
 * Online Extent Backup and Full Logical Restore act on files of a database on
 * this machine, through a live session. These run against the test stone and
 * check that the session and the database are paired only when the session's
 * stone is that database: a stone on another host with the same name must not
 * get this machine's database (https://github.com/GemTalk/Jasper/issues/1118).
 *
 * The other host is played by the test stone itself, under a login that names
 * a host other than this machine; only the login is read to pair them. On
 * Windows the test stone runs in WSL and its login names the WSL guest, which
 * counts as this machine once the WSL probe has run, as the commands run it.
 */
describe('extent backup and logical restore pair a session with its own database (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  beforeAll(async () => {
    await refreshWslNetworkInfo();
  });

  let dbPath: string;
  beforeEach(() => {
    dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'extent-backup-target-'));
  });
  afterEach(() => {
    fs.rmSync(dbPath, { recursive: true, force: true });
  });

  const localSession = (): ActiveSession => testActiveSession(gci, handle);
  const sessionOnAnotherHost = (): ActiveSession => {
    const live = localSession();
    return new ActiveSession(
      live.id,
      gci,
      handle,
      { ...live.login, gem_host: 'teamserver.example.com' },
      live.stoneVersion,
    );
  };
  // A Jasper-managed database on this machine with the test stone's name and version.
  const localDatabase = (): GemStoneDatabase => {
    const { stone, version } = localSession().login;
    return {
      dirName: 'db-1',
      path: dbPath,
      config: { stoneName: stone, version } as GemStoneDatabase['config'],
    };
  };
  const stoneNode = (db: GemStoneDatabase): DatabaseNode =>
    ({ kind: 'stone', db, status: 'running' }) as unknown as DatabaseNode;
  const checkpointsSuspended = (session: ActiveSession): string =>
    q.executeFetchString(session, 'System checkpointStatus first printString').trim();

  it('pairs a session on the test stone with this machine’s database of its name and version', () => {
    const session = localSession();
    const db = localDatabase();

    expect(resolveExtentBackupSession(stoneNode(db), [session], undefined)).toEqual({ session });
    expect(databaseOnThisMachine(session.login, [db])).toBe(db);
  });

  // On Windows the stone's extents are WSL paths, which the test's plain fs
  // cannot see; the command reaches them through the WSL file helpers.
  it.skipIf(process.platform === 'win32')(
    'backs up the stone’s own extents, with its checkpoints paused, when the session is on this machine',
    async () => {
      const session = localSession();
      const db = localDatabase();
      const execute = (code: string) => q.executeFetchString(session, code);
      vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([
        vscode.Uri.file(path.join(dbPath, 'backups')),
      ]);

      const copied: string[] = [];
      const pausedDuringCopy: string[] = [];
      const ok = await runOnlineExtentBackup({
        execute,
        stoneName: session.login.stone,
        dbPath: db.path,
        dataDir: path.join(db.path, 'data'),
        listDataFiles: (dir) => fs.readdirSync(dir),
        ensureDir: (dir) => fs.mkdirSync(dir, { recursive: true }),
        // Recorded, not copied: the test stone's extents are hundreds of MB.
        copyFile: (src) => {
          pausedDuringCopy.push(checkpointsSuspended(session));
          copied.push(src);
        },
        fileExists: (p) => fs.existsSync(p),
      });

      expect(ok).toBe(true);
      expect(copied).toEqual(extentFileNames(execute));
      expect(pausedDuringCopy.every((paused) => paused === 'true')).toBe(true);
      expect(checkpointsSuspended(session)).toBe('false');
    },
    30000,
  );

  it('does not back up or restore this machine’s database from a session on another host’s stone of the same name', () => {
    const teamServer = sessionOnAnotherHost();
    const db = localDatabase();

    expect(resolveExtentBackupSession(stoneNode(db), [teamServer], teamServer)).toEqual({
      needLogin: db.config.stoneName,
    });
    expect(databaseOnThisMachine(teamServer.login, [db])).toBeUndefined();
  });
});
