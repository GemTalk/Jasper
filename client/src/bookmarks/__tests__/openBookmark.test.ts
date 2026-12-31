import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import { openBookmark, OpenDeps } from '../openBookmark';
import type { CodeBookmark } from '../bookmarkStore';
import type { BookmarkLocation } from '../queries/locateBookmark';
import type { ActiveSession } from '../../activeSession';

const method: CodeBookmark = {
  kind: 'method',
  dictionary: 'UserGlobals',
  className: 'Account',
  isMeta: true,
  selector: 'new',
};
const klass: CodeBookmark = { kind: 'class', dictionary: 'UserGlobals', className: 'Account' };

function deps(
  session: { id: number } | undefined,
  location: BookmarkLocation | Error = {
    found: true,
    dictIndex: 4,
    dictName: 'Banking',
    category: 'instance creation',
  },
) {
  return {
    session: vi.fn(() => session as ActiveSession | undefined),
    locate: vi.fn(async () => {
      if (location instanceof Error) throw location;
      return location;
    }),
    openUri: vi.fn(async (_uri: vscode.Uri) => {}),
    reveal: vi.fn(async (_uri: vscode.Uri) => {}),
    inspect: vi.fn(),
    inform: vi.fn(),
    fail: vi.fn(),
  } satisfies OpenDeps;
}

describe('opening a bookmark', () => {
  it('opens a method in the active session, in the dictionary the stone has it in', async () => {
    const d = deps({ id: 3 });

    await openBookmark({ kind: 'code', bookmark: method }, d);

    const uri = d.openUri.mock.calls[0][0];
    expect(uri.authority).toBe('3');
    expect(uri.path).toBe('/Banking/Account/class/instance creation/new');
    expect(uri.query).toBe('dict=4');
  });

  it('takes you to the method in the Explorer too', async () => {
    const d = deps({ id: 3 });

    await openBookmark({ kind: 'code', bookmark: method }, d);

    expect(d.reveal.mock.calls[0][0]).toBe(d.openUri.mock.calls[0][0]);
  });

  it('takes you to a class in the Explorer, without opening its definition', async () => {
    const d = deps({ id: 3 }, { found: true, dictIndex: 4, dictName: 'Banking', category: '' });

    await openBookmark({ kind: 'code', bookmark: klass }, d);

    expect(d.reveal.mock.calls[0][0].path).toBe('/Banking/Account/definition/Account');
    expect(d.openUri).not.toHaveBeenCalled();
  });

  it('asks you to log in, and looks nothing up, when there is no session', async () => {
    const d = deps(undefined);

    await openBookmark({ kind: 'code', bookmark: method }, d);

    expect(d.inform).toHaveBeenCalledWith('Log in to open bookmarks.');
    expect(d.locate).not.toHaveBeenCalled();
  });

  it('says a class is not on this stone, and opens no editor', async () => {
    const d = deps({ id: 3 }, { found: false, missing: 'class' });

    await openBookmark({ kind: 'code', bookmark: method }, d);

    expect(d.inform).toHaveBeenCalledWith("Account isn't on this stone.");
    expect(d.openUri).not.toHaveBeenCalled();
  });

  it('says a method is not on this stone, and opens no editor', async () => {
    const d = deps({ id: 3 }, { found: false, missing: 'method' });

    await openBookmark({ kind: 'code', bookmark: method }, d);

    expect(d.inform).toHaveBeenCalledWith("Account class>>new isn't on this stone.");
    expect(d.openUri).not.toHaveBeenCalled();
  });

  it('reports a lookup that fails, and opens no editor', async () => {
    const d = deps({ id: 3 }, new Error('The session is busy.'));

    await openBookmark({ kind: 'code', bookmark: method }, d);

    expect(d.fail).toHaveBeenCalledWith("Couldn't open Account class>>new: The session is busy.");
    expect(d.openUri).not.toHaveBeenCalled();
  });

  it('inspects a bookmarked object in the session it belongs to', async () => {
    const session = { id: 3 };
    const d = deps(session);

    await openBookmark(
      { kind: 'object', bookmark: { sessionId: 3, oop: 5001n, label: 'an Account' } },
      d,
    );

    expect(d.inspect).toHaveBeenCalledWith(session, 5001n, 'an Account');
  });

  it('never inspects an object bookmark in a session other than its own', async () => {
    const d = deps({ id: 4 });

    await openBookmark(
      { kind: 'object', bookmark: { sessionId: 3, oop: 5001n, label: 'an Account' } },
      d,
    );

    expect(d.inspect).not.toHaveBeenCalled();
    expect(d.inform).toHaveBeenCalledWith('an Account belongs to another session.');
  });
});
