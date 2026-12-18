import { describe, it, expect } from 'vitest';
import * as os from 'os';

import { databaseOnThisMachine, noDatabaseOnThisMachineReason } from '../databaseForLogin';
import type { GemStoneDatabase } from '../sysadminTypes';
import type { GemStoneLogin } from '../loginTypes';

function database(dirName: string, stoneName: string, version: string): GemStoneDatabase {
  return { dirName, path: `/dbs/${dirName}`, config: { stoneName, version } } as GemStoneDatabase;
}
function login(stone: string, gem_host: string, version: string): GemStoneLogin {
  return { stone, gem_host, version } as GemStoneLogin;
}

const local362 = database('db-1', 'gs64stone', '3.6.2');
const local375 = database('db-2', 'gs64stone', '3.7.5');

describe('a backup or restore acts only on the database its session reaches on this machine', () => {
  it('finds no database for a stone on another host, even when a local one has its name', () => {
    expect(
      databaseOnThisMachine(login('gs64stone', 'teamserver.example.com', '3.6.2'), [local362]),
    ).toBeUndefined();
  });

  it('finds the database whose stone the login reaches on this machine', () => {
    expect(databaseOnThisMachine(login('gs64stone', 'localhost', '3.6.2'), [local362])).toBe(
      local362,
    );
  });

  it('counts this machine’s own host name as this machine', () => {
    expect(databaseOnThisMachine(login('gs64stone', os.hostname(), '3.6.2'), [local362])).toBe(
      local362,
    );
  });

  it('picks the database of the login’s version when two versions share the stone name', () => {
    expect(
      databaseOnThisMachine(login('gs64stone', 'localhost', '3.7.5'), [local362, local375]),
    ).toBe(local375);
  });

  it('finds no database for a stone on this machine whose name no database has', () => {
    expect(
      databaseOnThisMachine(login('otherstone', 'localhost', '3.6.2'), [local362]),
    ).toBeUndefined();
  });

  it('finds no database when no local stone of the login’s version has its name', () => {
    expect(
      databaseOnThisMachine(login('gs64stone', 'localhost', '3.7.1'), [local362]),
    ).toBeUndefined();
  });
});

describe('a refused backup or restore says why the session has no database here', () => {
  it('names the other host when the stone is not on this machine', () => {
    expect(
      noDatabaseOnThisMachineReason(login('gs64stone', 'teamserver.example.com', '3.6.2')),
    ).toBe('stone "gs64stone" is on teamserver.example.com, not on this machine');
  });

  it('names the stone and version when this machine has no such database', () => {
    expect(noDatabaseOnThisMachineReason(login('gs64stone', 'localhost', '3.7.1'))).toBe(
      'this machine has no Jasper-managed database for stone "gs64stone" with GemStone 3.7.1',
    );
  });
});
