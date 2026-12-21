import { GemStoneLogin } from './loginTypes';
import { GemStoneDatabase } from './sysadminTypes';
import { versionsMatch } from './manager/versionMatch';
import { isThisMachine } from './thisMachine';

/**
 * True when a host name means this machine. `::1` counts: it is the IPv6
 * loopback, and a login on it would otherwise read as remote and quietly lose
 * the auto-start offer — the user would just see the original login failure
 * again, with nothing explaining why. NRS spellings bracket the address, so
 * both forms are accepted.
 */
export function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * True when a login targets a stone on this machine. Only a local stone can be
 * started by Jasper — starting a remote one would mean running `startstone`
 * over there, which the extension has no way to do.
 */
export function isLocalLogin(login: Pick<GemStoneLogin, 'gem_host'>): boolean {
  return isLocalHost(login.gem_host);
}

/**
 * The Jasper-managed database a login connects to, or undefined when the login
 * points somewhere Jasper does not manage (a remote host, a hand-rolled stone,
 * or a stone belonging to a different installed version).
 *
 * Matching on the stone name alone is not enough: the same stone name can exist
 * under two installed versions, and starting the wrong one would connect the
 * user to the wrong database. So the version must agree too — loosely, via
 * `versionsMatch`, because a login's version and a database.yaml's version are
 * recorded at different precisions.
 *
 * Pure (no vscode / fs) so it can be unit-tested directly.
 */
export function findDatabaseForLogin(
  login: GemStoneLogin,
  databases: GemStoneDatabase[],
): GemStoneDatabase | undefined {
  if (!isLocalLogin(login)) return undefined;
  return databases.find(
    (db) => db.config.stoneName === login.stone && versionsMatch(db.config.version, login.version),
  );
}

/**
 * The sessions logged into a database — the ones stopping its stone kills.
 *
 * Paired through `databaseOnThisMachine`, so a session inherits its care about
 * host and version: a login on a remote host, or on a same-named stone of a
 * different installed version, is not a session on *this* database and must not
 * be reaped when it stops. A login that names this machine by its host name or
 * an address of its own is one, and must be.
 */
export function sessionsOnDatabase<T extends { login: GemStoneLogin }>(
  db: GemStoneDatabase,
  sessions: T[],
  databases: GemStoneDatabase[],
): T[] {
  return sessions.filter((s) => databaseOnThisMachine(s.login, databases)?.path === db.path);
}

/**
 * Whether `login` reaches the stone of a database this machine made: its host
 * names this machine, by any spelling (`localhost`, its name, one of its
 * addresses, or the WSL guest's on Windows). A remote login that shares the
 * stone name must not inherit the database's directory, its database-scoped
 * actions, its running state or its session list.
 */
export function pairsWithDatabase(
  login: Pick<GemStoneLogin, 'gem_host' | 'stone' | 'version'>,
  db: { stoneName: string; version: string },
): boolean {
  return (
    isThisMachine(login.gem_host) &&
    login.stone === db.stoneName &&
    versionsMatch(db.version, login.version)
  );
}

/**
 * The Jasper-managed database whose stone `login` reaches, by
 * {@link pairsWithDatabase}; undefined for a stone on another host, even one
 * with the name of a database here. Broader than `findDatabaseForLogin`, which
 * gates starting a stone and so accepts only loopback names.
 */
export function databaseOnThisMachine<D extends { config: { stoneName: string; version: string } }>(
  login: Pick<GemStoneLogin, 'gem_host' | 'stone' | 'version'>,
  databases: readonly D[],
): D | undefined {
  return databases.find((d) => pairsWithDatabase(login, d.config));
}

export type SessionForTargetResult<S> =
  | { session: S }
  | { needLogin: string } // a database was clicked, but nobody is logged in to its stone
  | { noSession: true }; // Command Palette with no session at all

/**
 * The live session a command clicked on `target` runs over: the session a
 * Sessions view row carries; for a database, a session on THAT database's stone
 * by {@link pairsWithDatabase}: the selected session when it is on that stone,
 * since the user chose its login, else the first one there; never a session on
 * another host's stone of the same name. With no target, the selected session.
 */
export function sessionForTarget<
  S extends { login: Pick<GemStoneLogin, 'gem_host' | 'stone' | 'version'> },
>(
  target:
    { activeSession: S } | { db: { config: { stoneName: string; version: string } } } | undefined,
  sessions: readonly S[],
  selectedSession: S | undefined,
): SessionForTargetResult<S> {
  if (target && 'activeSession' in target) return { session: target.activeSession };
  if (target) {
    const { config } = target.db;
    const onIt = (s: S) => pairsWithDatabase(s.login, config);
    const session =
      selectedSession && onIt(selectedSession) ? selectedSession : sessions.find(onIt);
    return session ? { session } : { needLogin: config.stoneName };
  }
  return selectedSession ? { session: selectedSession } : { noSession: true };
}

/** Why `databaseOnThisMachine` found nothing for `login`, worded to end a refusal. */
export function noDatabaseOnThisMachineReason(
  login: Pick<GemStoneLogin, 'gem_host' | 'stone' | 'version'>,
): string {
  return isThisMachine(login.gem_host)
    ? `this machine has no Jasper-managed database for stone "${login.stone}" with GemStone ${login.version}`
    : `stone "${login.stone}" is on ${login.gem_host}, not on this machine`;
}
