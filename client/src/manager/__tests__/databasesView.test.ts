// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// Evaluate databasesView.js in jsdom so it registers the global
// GemstoneDatabases, exactly as the panel does when it injects the file as a
// <script> tag.
beforeAll(() => {
  // The panel loads the shared hover tip ahead of its own script.
  new Function(fs.readFileSync(path.resolve(__dirname, '../../webview/hoverTip.js'), 'utf8'))();
  const source = fs.readFileSync(path.resolve(__dirname, '../databasesView.js'), 'utf8');
  new Function(source)();
});

type Host = { postMessage: ReturnType<typeof vi.fn> };

type Api = {
  init(refs: { root: HTMLElement }, api: Host): void;
  render(state: unknown): void;
};

function api(): Api {
  return (globalThis as unknown as { GemstoneDatabases: Api }).GemstoneDatabases;
}

const INSTALLED = {
  version: '3.7.5',
  fileName: '',
  url: '',
  size: 0,
  date: '2026-03-24',
  downloaded: false,
  extracted: true,
};

const LOCAL_BUILD = {
  version: '3.7.6',
  fileName: '',
  url: '',
  size: 0,
  date: '2026-08-01',
  downloaded: false,
  extracted: true,
  local: true,
  buildDescription: 'my own build',
};

function database(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dirName: 'db-1',
    version: '3.7.5',
    stoneName: 'gs64stone',
    ldiName: 'gs64ldi',
    baseExtent: 'extent0.dbf',
    path: '/root/db-1',
    stoneRunning: false,
    netldiRunning: false,
    processes: [],
    logins: [],
    availableExtents: ['extent0'],
    external: [],
    logFiles: [],
    confFiles: [],
    backupFiles: [],
    extentBackupFiles: [],
    ...overrides,
  };
}

function state(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: 'linux',
    windows: false,
    rootPath: '/root',
    versions: [INSTALLED],
    databases: [],
    logins: [],
    create: {
      versions: [{ version: '3.7.5', extents: ['extent0', 'extent1'] }],
      stoneNames: [],
      dbLdiNames: [],
      ldiNames: [],
      nfsWarning: false,
      rootPath: '/root',
    },
    ...overrides,
  };
}

let root: HTMLElement;
let host: Host;

function mount(s: Record<string, unknown> = state()): void {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById('root') as HTMLElement;
  host = { postMessage: vi.fn() };
  api().init({ root }, host);
  api().render(s);
}

/** The panel as it is before any state arrives: initialised, still a skeleton. */
function mountBare(): void {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById('root') as HTMLElement;
  host = { postMessage: vi.fn() };
  api().init({ root }, host);
}

/** Click the first element carrying this action, as a user would. */
function click(action: string): void {
  const el = root.querySelector<HTMLElement>(`[data-action="${action}"]`);
  if (!el) throw new Error(`no ${action} button on screen`);
  el.click();
}

function typeInto(field: string, value: string): void {
  const el = root.querySelector<HTMLInputElement>(`[data-create-field="${field}"]`);
  if (!el) throw new Error(`no ${field} field on screen`);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function typeIntoRegister(field: string, value: string): void {
  const el = root.querySelector<HTMLInputElement>(`[data-register-field="${field}"]`);
  if (!el) throw new Error(`no ${field} field on screen`);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** A message from the host, as VS Code relays it into the webview. */
function fromHost(msg: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { data: msg }));
}

/** A database registered from an installation Jasper did not create. */
function registeredDatabase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return database({
    dirName: 'db-2',
    stoneName: 'theirstone',
    ldiName: 'theirldi',
    baseExtent: undefined,
    availableExtents: [],
    registered: true,
    registeredReason:
      'Jasper did not create this database \u2014 it was registered from an existing ' +
      'installation, so Jasper does not modify its files.',
    productPath: '/opt/theirs/product',
    netldiPort: 46717,
    ...overrides,
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('what leads the panel', () => {
  function sectionOrder(): (string | undefined)[] {
    return Array.from(root.querySelectorAll('details.section')).map(
      (d) => (d as HTMLElement).dataset.section,
    );
  }

  it('puts databases first once something is installed', () => {
    mount(state({ databases: [database()] }));
    const sections = sectionOrder();
    expect(sections.indexOf('databases')).toBeLessThan(sections.indexOf('versions'));
  });

  // Versions used to lead here, on the reasoning that a machine with nothing
  // installed had no database to make yet. Register Existing… adopts an
  // installation from anywhere, so this machine can hold databases and no
  // installed version at once.
  it('puts databases first when nothing is installed too', () => {
    mount(state({ versions: [], create: { ...(state().create as object), versions: [] } }));
    const sections = sectionOrder();
    expect(sections.indexOf('databases')).toBeLessThan(sections.indexOf('versions'));
  });

  it('leads with a registered database rather than burying it under Versions', () => {
    mount(
      state({
        versions: [],
        databases: [registeredDatabase()],
        create: { ...(state().create as object), versions: [] },
      }),
    );
    expect(sectionOrder()[0]).toBe('databases');
    expect(root.querySelector('details.db-item[data-db]')).not.toBeNull();
  });
});

describe('where the panel says it is looking', () => {
  // It used to appear only when the folder was empty or unreadable, so two
  // windows pointed at different roots looked identical while all was well.
  it('names the folder even when nothing is wrong', () => {
    mount(state({ rootPath: '/somewhere/else', databases: [database()] }));
    expect(root.querySelector('.gm-where')?.textContent).toContain('/somewhere/else');
  });

  // The same key can be written in User or Workspace settings, and which
  // layer won is the difference between two windows reading two folders.
  it('names the layer the folder setting came from, and opens it', () => {
    mount(state({ rootFrom: 'Workspace settings' }));
    const lines = Array.from(root.querySelectorAll('.gm-where')).map((l) => l.textContent);
    expect(lines.join(' ')).toContain('gemstone.rootPath · Workspace settings');

    root.querySelector<HTMLElement>('[data-setting="gemstone.rootPath"]')?.click();
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'openSetting', id: 'gemstone.rootPath' }),
    );
  });

  // A root with no databases in it shows the login list in full beside "No
  // databases yet", which reads as a contradiction until this says otherwise.
  it('says logins are kept by Jasper rather than in that folder', () => {
    mount(state({ logins: [{ label: 'DataCurator on gs64stone', stone: 'gs64stone' }] }));
    expect(root.querySelector('.gm-where-logins')?.textContent).toContain(
      'kept by Jasper settings',
    );
  });

  // Logins are added and edited from the rows here and in the sidebar. Where
  // Jasper keeps them is its own business, and a reader sent to the raw JSON
  // would be editing a list with a keychain flag and a password field in it.
  it('never points at the setting behind them', () => {
    mount(state({ logins: [{ label: 'DataCurator on gs64stone', stone: 'gs64stone' }] }));
    expect(root.textContent).not.toContain('gemstone.logins');
    expect(root.querySelector('[data-setting="gemstone.logins"]')).toBeNull();
  });
});

describe('when the root path cannot be read', () => {
  // Listing nothing is what an empty folder does too, so the panel would
  // otherwise read as a machine with no versions and no databases on it.
  it('says so, rather than showing an empty machine', () => {
    mount(state({ rootProblem: "EACCES: permission denied, scandir '/root'", versions: [] }));
    expect(root.textContent).toContain('Cannot read');
    expect(root.textContent).toContain('/root');
    expect(root.querySelector('[data-action="chooseRoot"]')).not.toBeNull();
    expect(root.querySelector('[data-action="showLog"]')).not.toBeNull();
  });

  it('says nothing about it when the folder reads fine', () => {
    mount();
    expect(root.textContent).not.toContain('Cannot read');
  });
});

describe('when the host says an action failed', () => {
  // The message was posted and dropped: the panel cleared its busy flag and
  // redrew the unchanged state, so a refused action looked like one that had
  // simply done nothing at all.
  it('shows the reason rather than absorbing it', () => {
    mount();
    fromHost({ command: 'actionFailed', message: "EACCES: permission denied, mkdir '/nope'" });
    expect(root.querySelector('.gm-blocked')?.textContent).toContain('permission denied');
  });

  it('keeps it through the unchanged state that follows', () => {
    mount();
    fromHost({ command: 'actionFailed', message: 'could not register' });
    // The host always posts state after a failure; it is the same state as before.
    api().render(state());
    expect(root.textContent).toContain('could not register');
  });

  // Before the first state there was nothing to redraw the banner onto, so the
  // message was dropped and the tab kept its loading skeleton — with the reason
  // shown nowhere in the panel.
  it('shows the reason when nothing has been drawn yet', () => {
    mountBare();
    fromHost({ command: 'actionFailed', message: 'Invalid version: 3.7' });
    expect(root.querySelector('.skeleton')).toBeNull();
    expect(root.querySelector('.gm-blocked')?.textContent).toContain('Invalid version: 3.7');
  });

  // Dismiss would leave an empty tab, and the header's Refresh is part of a
  // screen that never rendered — so this failure carries the way out itself.
  it('offers a retry when it is the whole screen', () => {
    mountBare();
    fromHost({ command: 'actionFailed', message: 'Invalid version: 3.7' });
    click('refresh');
    expect(host.postMessage).toHaveBeenCalledWith(expect.objectContaining({ command: 'refresh' }));
  });

  // It described the attempt before this one. A panel still saying "permission
  // denied" after the permission is back is worse than one saying nothing.
  it('retires it when the next attempt is made', () => {
    mount();
    fromHost({ command: 'actionFailed', message: 'EACCES: permission denied' });
    expect(root.textContent).toContain('permission denied');

    click('refresh');
    api().render(state());

    expect(root.textContent).not.toContain('permission denied');
  });

  // The banner has room for the reason and no more; the log carries which
  // folder, what was being read and what would fix it.
  it('offers the log beside it', () => {
    mount();
    fromHost({ command: 'actionFailed', message: 'Invalid version: 3.7' });
    click('showLog');
    expect(host.postMessage).toHaveBeenCalledWith(expect.objectContaining({ command: 'showLog' }));
  });

  // Show log is how a reader follows the banner up, and any state push while
  // they are in the Output channel redraws the panel.
  it('keeps it through the next render after Show log', () => {
    mount();
    fromHost({ command: 'actionFailed', message: 'EACCES: permission denied' });
    click('showLog');
    api().render(state());
    expect(root.textContent).toContain('permission denied');
  });

  // A panel with nothing wrong has nothing in the log worth reading, so the way
  // there appears with the trouble rather than sitting in the header.
  it('does not offer it when nothing has gone wrong', () => {
    mount();
    expect(root.querySelector('[data-action="showLog"]')).toBeNull();
  });

  it('lets it be dismissed', () => {
    mount();
    fromHost({ command: 'actionFailed', message: 'could not register' });
    click('dismissFailure');
    expect(root.querySelector('.gm-blocked')).toBeNull();
  });
});

describe('a login with no database of its own', () => {
  // Logins are drawn under the database they target, matched by host, stone name
  // and version, so a login to a stone this machine has no database for matched
  // no row and was shown nowhere — it had saved, it was in the settings, and the panel simply
  // had no place to put it.
  function remoteLogin(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      label: 'DataCurator on gs64stone (berlin)',
      user: 'DataCurator',
      stone: 'gs64stone',
      version: '3.7.5.1',
      host: 'berlin',
      netldi: '50377',
      running: false,
      connected: false,
      current: false,
      sessions: [],
      ...overrides,
    };
  }

  it('is shown, rather than dropped for want of a row to sit under', () => {
    mount(state({ databases: [database()], logins: [remoteLogin()] }));
    const other = root.querySelector('details.section[data-section="otherLogins"]');
    expect(other).not.toBeNull();
    expect(other?.textContent).toContain('DataCurator');
  });

  it('says what makes it different, since no database above it does', () => {
    mount(state({ databases: [database()], logins: [remoteLogin()] }));
    const text = root.querySelector('details.section[data-section="otherLogins"]')?.textContent;
    // The label carries user, stone and host; the NetLDI and version follow it,
    // because no database row above supplies them here.
    expect(text).toContain('DataCurator on gs64stone (berlin)');
    expect(text).toContain('50377');
    expect(text).toContain('3.7.5.1');
  });

  it('offers the same actions the per-database rows do', () => {
    mount(state({ databases: [database()], logins: [remoteLogin()] }));
    const other = root.querySelector('details.section[data-section="otherLogins"]');
    for (const action of ['editLogin', 'deleteLogin', 'connectLogin']) {
      expect(other?.querySelector(`[data-action="${action}"]`)).not.toBeNull();
    }
  });

  it('offers its own New Login, since the per-database one prefills from a database', () => {
    mount(state({ databases: [database()], logins: [remoteLogin()] }));
    const add = root.querySelector(
      'details.section[data-section="otherLogins"] [data-action="addLogin"]',
    );
    expect(add).not.toBeNull();
    add?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(host.postMessage).toHaveBeenCalledWith(expect.objectContaining({ command: 'addLogin' }));
  });

  // Its sessions can only appear on the row itself: there is no database above it
  // carrying them, so without this a connected login here showed nothing for it.
  it('shows the sessions opened from it', () => {
    mount(
      state({
        databases: [database()],
        logins: [remoteLogin({ connected: true, sessions: [{ id: 7, current: true }] })],
      }),
    );
    const other = root.querySelector('details.section[data-section="otherLogins"]');
    expect(other?.querySelector('.session-block')).not.toBeNull();
    expect(other?.textContent).toContain('session 7');
  });

  it('captions one session and several differently', () => {
    mount(
      state({
        databases: [database()],
        logins: [
          remoteLogin({
            connected: true,
            sessions: [
              { id: 7, current: true },
              { id: 8, current: false },
            ],
          }),
        ],
      }),
    );
    const caption = root.querySelector(
      'details.section[data-section="otherLogins"] .session-caption',
    );
    expect(caption?.textContent).toBe('Sessions');
  });

  it('shows no session block when nothing is open', () => {
    mount(state({ databases: [database()], logins: [remoteLogin()] }));
    const other = root.querySelector('details.section[data-section="otherLogins"]');
    expect(other?.querySelector('.session-block')).toBeNull();
  });

  it('is there, closed, when every login already has a database', () => {
    mount(state({ databases: [database()], logins: [remoteLogin({ dirName: 'db-1' })] }));
    const other = root.querySelector<HTMLDetailsElement>(
      'details.section[data-section="otherLogins"]',
    );
    expect(other).not.toBeNull();
    expect(other?.open).toBe(false);
    expect(other?.querySelector('.section-count')?.textContent).toBe('0');
    expect(other?.querySelector('.section-body')?.textContent?.trim()).toBe('None yet.');
  });

  it('is there for someone with nothing set up yet, offering a new login', () => {
    mount(state({ versions: [], databases: [], logins: [] }));
    const add = root.querySelector(
      'details.section[data-section="otherLogins"] [data-action="addLogin"]',
    );
    expect(add).not.toBeNull();
    add?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(host.postMessage).toHaveBeenCalledWith(expect.objectContaining({ command: 'addLogin' }));
  });

  it('offers no button in its empty body, only the + in its header', () => {
    mount(state({ databases: [database()], logins: [] }));
    const body = root.querySelector('details.section[data-section="otherLogins"] .section-body');
    expect(body?.querySelector('button')).toBeNull();
  });

  it('opens once it has a login', () => {
    mount(state({ databases: [database()], logins: [remoteLogin()] }));
    const other = root.querySelector<HTMLDetailsElement>(
      'details.section[data-section="otherLogins"]',
    );
    expect(other?.open).toBe(true);
  });
});

describe('what the header says this machine has', () => {
  // The header said "No GemStone version on this machine yet" whenever nothing
  // was installed — denying the registered database listed directly beneath it,
  // which read as the registration not having landed.
  it('counts registered databases even with no version installed here', () => {
    mount(
      state({
        versions: [],
        databases: [registeredDatabase()],
        create: { ...(state().create as object), versions: [] },
      }),
    );
    const lead = root.querySelector('.gm-head-lead')?.textContent;
    expect(lead).toContain('1 database');
    expect(lead).not.toContain('No GemStone version on this machine yet');
  });

  it('still says the machine is bare when it holds nothing at all', () => {
    mount(
      state({
        versions: [],
        databases: [],
        create: { ...(state().create as object), versions: [] },
      }),
    );
    const lead = root.querySelector('.gm-head-lead')?.textContent;
    expect(lead).toContain('No GemStone version on this machine yet');
    // ...and names registering as a way forward, not only installing.
    expect(lead).toContain('register a database that already exists');
  });

  it('does not call a machine with client libraries bare', () => {
    const clientOnly = {
      version: '3.7.5',
      fileName: '',
      url: '',
      size: 0,
      date: '',
      downloaded: false,
      extracted: false,
      clientExtracted: true,
    };
    for (const installBlocked of [undefined, 'needs WSL']) {
      mount(
        state({
          versions: [clientOnly],
          databases: [],
          installBlocked,
          create: { ...(state().create as object), versions: [] },
        }),
      );
      const lead = root.querySelector('.gm-head-lead')?.textContent;
      expect(lead).not.toContain('No GemStone version on this machine yet');
      expect(lead).toContain('client libraries here log in to stones running elsewhere');
      // Installing a server is suggested only where one can be installed.
      expect(lead?.includes('Install a server')).toBe(!installBlocked);
    }
  });

  it('offers Register Existing with nothing installed, since it needs nothing installed', () => {
    mount(
      state({
        versions: [],
        databases: [],
        create: { ...(state().create as object), versions: [] },
      }),
    );
    expect(root.querySelector('[data-action="beginRegister"]')).not.toBeNull();
  });
});

describe('a version you built yourself', () => {
  // The Versions tree used to say this with a row icon and a tooltip. The panel
  // says it in the table, so the same facts have to survive the move.
  it('is marked Local rather than Installed', () => {
    mount(state({ versions: [LOCAL_BUILD] }));
    const row = root.querySelector('.versions-table tbody tr');
    expect(row?.textContent).toContain('3.7.6');
    expect(row?.querySelector('.badge-state')?.textContent).toBe('Local');
  });

  it('is removed by unregistering, so the folder you built is left alone', () => {
    mount(state({ versions: [LOCAL_BUILD] }));
    click('unregisterLocalVersion');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'unregisterLocalVersion', version: '3.7.6' }),
    );
  });

  it('says Remove for an installed version too, and deletes the product tree', () => {
    mount(state({ versions: [INSTALLED] }));
    const remove = root.querySelector('[data-action="uninstallVersion"]');
    expect(remove?.textContent).toContain('Remove');
    click('uninstallVersion');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'uninstallVersion', version: '3.7.5' }),
    );
  });
});

describe('getting a version in the first place', () => {
  // The one question the panel has to answer before any of the rest matters.
  it('offers a labelled way to install a new version, not a bare icon', () => {
    mount();
    const install = root.querySelector('[data-action="installNewVersion"]');
    expect(install).not.toBeNull();
    expect(install?.textContent).toContain('Install Version');
  });

  // The walkthrough belongs with the Quick Start panel that is coming, not with
  // the section for managing versions.
  it('does not carry the walkthrough button', () => {
    mount();
    expect(root.querySelector('[data-action="openWalkthrough"]')).toBeNull();
  });

  // Registering a link to a tree you built has gone. A tree put in the versions
  // folder is recognised on its own, and a stone already running from one is
  // adopted by Register Existing Database, which records where it really lives.
  it('does not offer to register a local build', () => {
    mount();
    expect(root.querySelector('[data-action="registerLocalVersion"]')).toBeNull();
  });

  it('puts the install button in the body when nothing is installed, beside the sentence saying so', () => {
    mount(state({ versions: [], create: { ...(state().create as object), versions: [] } }));
    // Scoped to Versions: Databases leads the panel now, so its own empty block
    // is the first `.empty` on screen.
    const empty = root.querySelector('details.section[data-section="versions"] .empty');
    expect(empty?.textContent).toContain('No GemStone version on this machine yet');
    expect(empty?.querySelector('[data-action="installNewVersion"]')).not.toBeNull();
    // ...and says where to put one you already have, since no button does that now.
    expect(empty?.textContent).toContain('/root');
  });

  it('asks the host to install when the button is pressed', () => {
    mount(state({ versions: [], create: { ...(state().create as object), versions: [] } }));
    click('installNewVersion');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'installNewVersion' }),
    );
  });
});

describe('the New Database form', () => {
  it('is not offered while there is no version to create from', () => {
    mount(state({ versions: [], create: { ...(state().create as object), versions: [] } }));
    expect(root.querySelector('[data-action="beginCreate"]')).toBeNull();
  });

  it('opens with the answers already filled in, so the common case is one press', () => {
    mount();
    click('beginCreate');
    expect(root.querySelector<HTMLSelectElement>('[data-create-field="version"]')?.value).toBe(
      '3.7.5',
    );
    expect(root.querySelector<HTMLSelectElement>('[data-create-field="extent"]')?.value).toBe(
      'extent0',
    );
    expect(root.querySelector<HTMLInputElement>('[data-create-field="stoneName"]')?.value).toBe(
      'gs64stone',
    );
    expect(root.querySelector<HTMLInputElement>('[data-create-field="ldiName"]')?.value).toBe(
      'gs64ldi',
    );
  });

  it('steps past names that are taken instead of proposing a clash', () => {
    mount(
      state({
        create: {
          ...(state().create as object),
          stoneNames: ['gs64stone', 'gs64stone2'],
          ldiNames: ['gs64ldi'],
        },
      }),
    );
    click('beginCreate');
    expect(root.querySelector<HTMLInputElement>('[data-create-field="stoneName"]')?.value).toBe(
      'gs64stone3',
    );
    expect(root.querySelector<HTMLInputElement>('[data-create-field="ldiName"]')?.value).toBe(
      'gs64ldi2',
    );
  });

  it('refuses a name that is already in use, and says which', () => {
    mount(state({ create: { ...(state().create as object), stoneNames: ['taken'] } }));
    click('beginCreate');
    typeInto('stoneName', 'taken');
    const wrap = root.querySelector('[data-cf-field="stoneName"]');
    expect(wrap?.classList.contains('cf-bad')).toBe(true);
    expect(wrap?.querySelector('.cf-problem')?.textContent).toContain('already exists');
    expect(root.querySelector<HTMLButtonElement>('[data-action="submitCreate"]')?.disabled).toBe(
      true,
    );
  });

  // The form is taller than the panel on a normal window, so a submit row at the
  // bottom put Create Database below the visible area: the one thing the form was
  // asking for was the one thing off screen. The action now leads the form, which is
  // visible regardless of panel height or scroll position, and the lead line says what
  // to do with the fields underneath. Position is not observable in jsdom, so what is
  // pinned here is document order — the action before the first field.
  it('puts Create Database ahead of the fields, with a line saying what to do', () => {
    mount();
    click('beginCreate');
    const lead = root.querySelector('.cf-lead');
    expect(lead).not.toBeNull();
    expect(lead?.querySelector('[data-action="submitCreate"]')).not.toBeNull();
    expect(lead?.querySelector('[data-action="cancelCreate"]')).not.toBeNull();
    expect(lead?.querySelector('.cf-note')?.textContent).toContain('Fill in the fields below');
    // And it really is before them, not merely in its own box: of the lead row and the
    // fields, taken in document order, the lead row comes first.
    const inOrder = Array.from(root.querySelectorAll('.cf-lead, [data-cf-field]'));
    expect(inOrder[0]?.className).toContain('cf-lead');
  });

  it('refuses a name with characters a stone name cannot carry', () => {
    mount();
    click('beginCreate');
    typeInto('stoneName', 'my stone');
    expect(root.querySelector('[data-cf-field="stoneName"] .cf-problem')?.textContent).toContain(
      'Letters, digits and underscore only',
    );
  });

  it('sends every answer at once when Create is pressed', () => {
    mount();
    click('beginCreate');
    typeInto('stoneName', 'demoStone');
    typeInto('ldiName', 'demoLdi');
    click('submitCreate');
    expect(host.postMessage).toHaveBeenCalledWith({
      command: 'createDatabase',
      version: '3.7.5',
      extent: 'extent0',
      stoneName: 'demoStone',
      ldiName: 'demoLdi',
      allowNfs: false,
    });
  });

  it('asks nothing of the host until Create is pressed', () => {
    mount();
    click('beginCreate');
    typeInto('stoneName', 'demoStone');
    expect(host.postMessage).not.toHaveBeenCalled();
  });

  // The whole reason the form replaced four Quick Picks: leaving VS Code to look
  // up a free NetLDI name used to throw away the three answers already given.
  it('keeps what has been typed when fresh state arrives mid-form', () => {
    mount();
    click('beginCreate');
    typeInto('stoneName', 'halfTyped');
    api().render(state({ databases: [database({ dirName: 'db-2', stoneName: 'other' })] }));
    expect(root.querySelector<HTMLInputElement>('[data-create-field="stoneName"]')?.value).toBe(
      'halfTyped',
    );
  });

  it('goes back to the lists on Cancel', () => {
    mount();
    click('beginCreate');
    expect(root.querySelector('[data-cf-field="stoneName"]')).not.toBeNull();
    click('cancelCreate');
    expect(root.querySelector('[data-cf-field="stoneName"]')).toBeNull();
    expect(root.querySelector('details.section[data-section="databases"]')).not.toBeNull();
  });

  it('warns about network storage in the form rather than in a modal', () => {
    mount(state({ create: { ...(state().create as object), nfsWarning: true } }));
    click('beginCreate');
    expect(root.querySelector('.cf-warn')?.textContent).toContain('network storage');
    click('submitCreate');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'createDatabase', allowNfs: false }),
    );
  });

  it('carries the override through when the warning is accepted', () => {
    mount(state({ create: { ...(state().create as object), nfsWarning: true } }));
    click('beginCreate');
    const box = root.querySelector<HTMLInputElement>('[data-create-field="allowNfs"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    click('submitCreate');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'createDatabase', allowNfs: true }),
    );
  });

  it('opens straight into the form when the host asks it to', () => {
    mount();
    expect(root.querySelector('[data-cf-field="stoneName"]')).toBeNull();
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'beginCreate' } }));
    expect(root.querySelector('[data-cf-field="stoneName"]')).not.toBeNull();
  });
});

describe('cancelling a form the panel was opened for', () => {
  it('closes the panel, because the user never asked to see it', () => {
    mount();
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'beginCreate' } }));
    click('cancelCreate');
    expect(host.postMessage).toHaveBeenCalledWith({ command: 'closePanel' });
  });

  it('goes back to the lists instead when the form was chosen from inside the panel', () => {
    mount();
    click('beginCreate');
    click('cancelCreate');
    expect(host.postMessage).not.toHaveBeenCalledWith({ command: 'closePanel' });
    expect(root.querySelector('details.section[data-section="databases"]')).not.toBeNull();
  });

  it('stays open after a database is actually created, so the new row can be seen', () => {
    mount();
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'beginCreate' } }));
    click('submitCreate');
    expect(host.postMessage).not.toHaveBeenCalledWith({ command: 'closePanel' });
  });
});

describe('the right-click menu', () => {
  // VS Code hands a webview the browser's Cut/Copy/Paste menu. Over a login name
  // or a database row those verbs do nothing, so the menu is noise.
  it('is suppressed over rows and buttons', () => {
    mount(state({ databases: [database()] }));
    const row = root.querySelector('.db-head') as HTMLElement;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    row.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('is left alone in the form, where those verbs are real', () => {
    mount();
    click('beginCreate');
    const box = root.querySelector('[data-create-field="stoneName"]') as HTMLElement;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    box.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('a database row', () => {
  it('offers what can be done without logging in', () => {
    mount(state({ databases: [database()] }));
    const toolbar = root.querySelector('.db-toolbar');
    expect(toolbar?.querySelector('[data-action="openDbInFinder"]')).not.toBeNull();
    expect(toolbar?.querySelector('[data-action="openDbTerminal"]')).not.toBeNull();
  });

  // Installing server support resolves a live session before it can do anything,
  // so a button for it on a row about a database on disk could only ever say
  // "log in first".
  it('does not offer installing server support, which needs a session', () => {
    mount(state({ databases: [database({ stoneRunning: true })] }));
    expect(root.querySelector('[data-action="installServerSupport"]')).toBeNull();
  });

  // The online backup belongs to the stone, not the database — that is where the
  // sidebar puts it, and it is only possible while the stone is up. The database
  // row carries the offline copy, which is only possible while it is down.
  it('keeps the online backup on the stone row and the offline one on its own', () => {
    mount(state({ databases: [database({ stoneRunning: false })] }));
    const toolbar = root.querySelector('.db-toolbar');
    expect(toolbar?.querySelector('[data-action="backupDatabase"]')).toBeNull();
    expect(toolbar?.querySelector('[data-action="offlineExtentBackup"]')).not.toBeNull();
  });

  it('lists log files newest first, each saying when it was written', () => {
    const march = Date.UTC(2026, 2, 18, 14, 32);
    mount(
      state({
        databases: [
          database({
            logFiles: [
              {
                name: 'older.log',
                path: '/root/db-1/log/older.log',
                modifiedMs: march - 86_400_000,
              },
              { name: 'newest.log', path: '/root/db-1/log/newest.log', modifiedMs: march },
            ],
          }),
        ],
      }),
    );
    const names = Array.from(root.querySelectorAll('.file-name')).map((n) => n.textContent);
    // The host hands them over already ordered; the view must not reorder them.
    expect(names[0]).toBe('older.log');
    const when = root.querySelector('.file-when')?.textContent ?? '';
    expect(when).toMatch(/\d{2} \w{3}/);
  });
});

describe('a login row', () => {
  function withLogin(overrides: Record<string, unknown>) {
    return state({
      databases: [
        database({
          logins: [
            {
              label: 'DataCurator on gs64stone (localhost)',
              user: 'DataCurator',
              stone: 'gs64stone',
              host: 'localhost',
              sessions: [],
              ...overrides,
            },
          ],
        }),
      ],
    });
  }

  // The row used to print the GemStone user alone, which says nothing about which
  // login it is once a database has more than one, and nothing at all in a list.
  it('is named by its full label — user, stone and host', () => {
    mount(withLogin({}));
    const row = root.querySelector('.db-login .db-login-user');
    expect(row?.textContent).toBe('DataCurator on gs64stone (localhost)');
  });

  it('offers Log in and shows no session row while none is open', () => {
    mount(withLogin({}));
    expect(root.querySelector('[data-action="connectLogin"]')).not.toBeNull();
    expect(root.querySelector('.db-session')).toBeNull();
  });

  // Saying "Log in" for a login that is already connected was the panel
  // disagreeing with the Logins & Sessions tree about the same fact.
  it('shows a session row with Log out once one is open', () => {
    mount(withLogin({ sessions: [{ id: 7, current: false }] }));
    expect(root.querySelector('.db-session')).not.toBeNull();
    click('logoutSession');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'logoutSession', sessionId: 7 }),
    );
  });

  it('offers that session its configuration, named by session', () => {
    mount(withLogin({ sessions: [{ id: 7, current: false }] }));
    click('showSessionConfiguration');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'showSessionConfiguration', sessionId: 7 }),
    );
  });

  // Colour alone says it to some readers and not others, so the current session
  // is called out three ways.
  it('marks the session the rest of Jasper is working in', () => {
    mount(withLogin({ sessions: [{ id: 7, current: true }] }));
    const row = root.querySelector('.db-session-current');
    expect(row).not.toBeNull();
    expect(row?.querySelector('.session-current-mark')).not.toBeNull();
    expect(row?.getAttribute('data-tip')).toContain('Display It');
  });

  it('leaves the login row offering Log in, so another session can be opened', () => {
    mount(withLogin({ sessions: [{ id: 7, current: true }] }));
    expect(root.querySelector('[data-action="connectLogin"]')).not.toBeNull();
  });

  it('shows every session a login has, not just the first', () => {
    mount(
      withLogin({
        sessions: [
          { id: 7, current: true },
          { id: 8, current: false },
        ],
      }),
    );
    expect(root.querySelectorAll('.db-session')).toHaveLength(2);
  });

  // The name its row carries in the stone's Session Processes.
  it("names each session 'Jasper session N' in its tooltip", () => {
    mount(withLogin({ sessions: [{ id: 7, current: true }] }));
    expect(root.querySelector('.db-session')!.getAttribute('data-tip')).toMatch(
      /^Jasper session 7: /,
    );
  });
});

describe('folder and terminal actions', () => {
  // Two rows offering the same pair of actions should not need reading twice.
  it('use the same icons in the same order on a version and on a database', () => {
    mount(state({ databases: [database()] }));
    const order = (root_: Element | null) =>
      Array.from(root_?.querySelectorAll('[data-action]') ?? [])
        .map((b) => b.getAttribute('data-action'))
        .filter((a) => a && /Folder|Finder|Terminal/.test(a));
    expect(order(root.querySelector('.db-toolbar'))).toEqual(['openDbInFinder', 'openDbTerminal']);
    expect(order(root.querySelector('.versions-table tbody tr'))).toEqual([
      'openVersionFolder',
      'openVersionTerminal',
    ]);
    const glyph = (sel: string) => root.querySelector(`[data-action="${sel}"] .codicon`)?.className;
    expect(glyph('openDbInFinder')).toBe(glyph('openVersionFolder'));
    expect(glyph('openDbTerminal')).toBe(glyph('openVersionTerminal'));
  });
});

describe('backing up a stopped database', () => {
  // The one backup that needs no session, so it is the one that belongs on a row
  // about a database on disk.
  it('is offered while the stone is down', () => {
    mount(state({ databases: [database({ stoneRunning: false })] }));
    click('offlineExtentBackup');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'offlineExtentBackup', dirName: 'db-1' }),
    );
  });

  // Copying a live extent without suspending checkpoints produces a file that
  // looks like a backup and is not one.
  it('is not offered while the stone is running', () => {
    mount(state({ databases: [database({ stoneRunning: true })] }));
    expect(root.querySelector('[data-action="offlineExtentBackup"]')).toBeNull();
  });

  // Both kinds are .dbf files restored in completely different ways. One list
  // offering one restore over both is how you destroy a database.
  it('lists extent copies apart from logical backups, with no restore action', () => {
    mount(
      state({
        databases: [
          database({
            backupFiles: [{ name: 'logical.dbf', path: '/b/logical.dbf', modifiedMs: 1 }],
            extentBackupFiles: [
              { name: 'extent0-20260831-153000.dbf', path: '/e/extent0.dbf', modifiedMs: 2 },
            ],
          }),
        ],
      }),
    );
    const groups = Array.from(root.querySelectorAll('.file-root')).map((g) => ({
      title: g.querySelector('.file-root-name')?.textContent,
      restores: g.querySelectorAll('[data-action="restoreBackup"]').length,
    }));
    const logical = groups.find((g) => g.title === 'Backups');
    const extents = groups.find((g) => g.title === 'Extent backups');
    expect(logical?.restores).toBe(1);
    expect(extents?.restores).toBe(0);
  });
});

describe('session actions', () => {
  // Defaults describe the autoBegin session almost everyone has: inside a
  // transaction, so Commit applies and Begin has nothing to do.
  function mountSession(current = false, session = {}) {
    mount(
      state({
        databases: [
          database({
            logins: [
              {
                label: 'DataCurator on gs64stone',
                user: 'DataCurator',
                stone: 'gs64stone',
                host: 'localhost',
                sessions: [
                  {
                    id: 3,
                    current,
                    transactionState: 'Auto-Begin',
                    canCommit: true,
                    canBegin: false,
                    autoCommit: 'off',
                    ...session,
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
  }

  function rowCommands(): (string | null)[] {
    const row = root.querySelector('.db-session')!;
    return Array.from(row.querySelectorAll('[data-cmd]')).map((b) => b.getAttribute('data-cmd'));
  }

  // A session is a session: someone who found Commit in the sidebar should not
  // have to wonder whether the panel can do it.
  // Export Classes is deliberately absent: the sidebar's session row does not
  // show it as a button either (it is right-click only there).
  // The one deliberate difference is Set Transaction Mode, which the sidebar keeps
  // on its context menu: the panel has no per-row context menu, so it is a button
  // here — the last one, away from Commit and Abort, since switching aborts.
  it('offers the Logins & Sessions row’s actions, plus the mode switch it keeps on a menu', () => {
    mountSession();
    const row = root.querySelector('.db-session')!;
    expect(rowCommands()).toEqual([
      'gemstone.selectSession',
      'gemstone.sessionCommit',
      'gemstone.sessionAbort',
      'gemstone.autoCommit.toggle',
      'gemstone.fullLogicalBackup',
      'gemstone.fullLogicalRestore',
      'gemstone.setTransactionMode',
    ]);
    expect(row.querySelector('[data-action="showSessionConfiguration"]')).not.toBeNull();
    expect(row.querySelector('[data-action="logoutSession"]')).not.toBeNull();
  });

  // Auto-commit (issue #254) is per session, so the row that names a session is where it
  // belongs — and it must read the same here as in the Logins & Sessions tree, or the two
  // places describe the same state differently. The toggle with a state-picked glyph, not the
  // tree's on/off pair (a webview chooses its own icon at render time), and on a failed row the
  // button that resolves the failure, so the button never turns auto-commit off unasked.
  it.each([
    ['off', 'auto-commit off', 'codicon-sync', null, 'toggle'],
    ['on', 'auto-commit ON', 'codicon-sync-ignored', 'ac-warn', 'toggle'],
    ['failed', 'auto-commit FAILED', 'codicon-error', 'ac-err', 'recover'],
  ] as const)(
    'says the auto-commit state, and its button shows what a click does: %s',
    (status, word, glyph, tone, cmd) => {
      mountSession(false, { autoCommit: status });
      const row = root.querySelector('.db-session')!;

      const label = row.querySelector('.session-autocommit')!;
      expect(label.textContent).toBe(word);
      // Tinted only for the two states worth catching without reading — so "off" carries no
      // tone class at all, and the other two carry exactly one.
      expect(Array.from(label.classList).filter((c) => c.startsWith('ac-'))).toEqual(
        tone ? [tone] : [],
      );

      const button = row.querySelector(`[data-cmd="gemstone.autoCommit.${cmd}"]`)!;
      expect(button.querySelector(`.${glyph}`)).not.toBeNull();
    },
  );

  it('flips auto-commit for the session the row names', () => {
    mountSession(false, { autoCommit: 'on' });
    root.querySelector<HTMLElement>('[data-cmd="gemstone.autoCommit.toggle"]')!.click();
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'sessionAction',
        action: 'gemstone.autoCommit.toggle',
        sessionId: 3,
      }),
    );
  });

  // The same rule the Logins & Sessions rows follow: offer Begin and Commit only
  // where the stone would accept them, so no button is on screen that can only
  // fail.
  it('offers Begin instead of Commit on a manual session that is outside a transaction', () => {
    mountSession(false, {
      transactionState: 'Manual · not in transaction',
      canCommit: false,
      canBegin: true,
    });
    expect(rowCommands()).toContain('gemstone.sessionBegin');
    expect(rowCommands()).not.toContain('gemstone.sessionCommit');
  });

  it('offers neither on a transactionless session', () => {
    mountSession(false, { transactionState: 'Transactionless', canCommit: false, canBegin: false });
    expect(rowCommands()).not.toContain('gemstone.sessionBegin');
    expect(rowCommands()).not.toContain('gemstone.sessionCommit');
  });

  it('keeps Abort and the mode switch on every session, whatever mode it is in', () => {
    mountSession(false, { transactionState: 'Transactionless', canCommit: false, canBegin: false });
    expect(rowCommands()).toContain('gemstone.sessionAbort');
    expect(rowCommands()).toContain('gemstone.setTransactionMode');
  });

  it('says which transaction mode the session is in, beside its number', () => {
    mountSession(false, { transactionState: 'Manual · in transaction' });
    expect(root.querySelector('.session-tx-mode')?.textContent).toBe('Manual · in transaction');
  });

  it('says nothing about the mode before it has been read', () => {
    mountSession(false, { transactionState: undefined });
    expect(root.querySelector('.session-tx-mode')).toBeNull();
  });

  it('sends the command name and the session together', () => {
    mountSession();
    const commit = root.querySelector<HTMLElement>('[data-cmd="gemstone.sessionCommit"]')!;
    commit.click();
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'sessionAction',
        action: 'gemstone.sessionCommit',
        sessionId: 3,
      }),
    );
  });

  // Making the current session active again does nothing.
  it('does not offer Make Active on the session that already is', () => {
    mountSession(true);
    expect(root.querySelector('[data-cmd="gemstone.selectSession"]')).toBeNull();
  });

  it('indents sessions under their login and says what they are', () => {
    mountSession();
    const block = root.querySelector('.session-block');
    expect(block).not.toBeNull();
    expect(block?.querySelector('.session-caption')?.textContent?.trim()).toBe('Session');
    expect(block?.querySelector('.db-session')).not.toBeNull();
  });
});

describe('a database summary row', () => {
  // The version belongs to the name, not stranded at the other end of the row.
  it('puts the version next to the stone name', () => {
    mount(state({ databases: [database()] }));
    const parts = Array.from(root.querySelectorAll('.db-head > span')).map((n) => n.className);
    expect(parts.indexOf('db-version mono')).toBe(parts.indexOf('db-name') + 1);
  });
});

describe('the stone and NetLDI rows', () => {
  const proc = (type: string, name: string) => ({
    type,
    name,
    pid: 111,
    status: 'OK',
    responding: true,
  });

  // The sidebar puts it on a running stone; the panel must not disagree about
  // what can be done to a server.
  it('offers an online extent backup on a running stone', () => {
    mount(
      state({
        databases: [database({ stoneRunning: true, processes: [proc('stone', 'gs64stone')] })],
      }),
    );
    click('backupDatabase');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'backupDatabase', dirName: 'db-1' }),
    );
  });

  // Its offline counterpart is the database-row button, for a stone that is down.
  it('does not offer it on a stopped stone', () => {
    mount(state({ databases: [database({ stoneRunning: false })] }));
    expect(root.querySelector('[data-action="backupDatabase"]')).toBeNull();
  });

  it('offers to restart a server that was started outside Jasper', () => {
    mount(
      state({
        databases: [
          database({
            stoneRunning: true,
            processes: [proc('stone', 'gs64stone')],
            external: [{ type: 'stone', pid: 111 }],
          }),
        ],
      }),
    );
    click('restartExternalServers');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'restartExternalServers', dirName: 'db-1' }),
    );
  });

  // Jasper cannot stop what it did not start, so a Stop that would fail is not
  // offered — the restart above is the action that actually helps.
  it('does not offer Stop for a server it cannot stop', () => {
    mount(
      state({
        databases: [
          database({
            stoneRunning: true,
            processes: [proc('stone', 'gs64stone')],
            external: [{ type: 'stone', pid: 111 }],
          }),
        ],
      }),
    );
    expect(root.querySelector('[data-action="stopStone"]')).toBeNull();
  });
});

describe("a stone's sessions, under Session Processes", () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 5,
    serial: 9,
    user: 'ewinger',
    gemPid: 39811,
    host: 'elsewhere.example',
    age: '3h',
    stuck: false,
    canStop: true,
    canKill: false,
    tip: 'In a transaction.',
    ...overrides,
  });
  const running = (stoneSessions: unknown) =>
    state({ databases: [database({ stoneRunning: true, stoneSessions })] });
  const listed = (...rows: unknown[]) => ({ key: 'db:db-1', kind: 'sessions', rows });
  const groupTitled = (title: string) =>
    Array.from(root.querySelectorAll<HTMLElement>('details.db-item .db-group')).find((g) =>
      g.querySelector('.db-group-title')?.textContent?.startsWith(title),
    )!;
  const rowEl = (serial: number) =>
    root.querySelector<HTMLElement>(`[data-stone-session="db:db-1|${serial}"]`);

  it('lists each session in a group of its own beside Processes, with its gem, host and age', () => {
    mount(
      running(
        listed(
          row(),
          row({ id: 2, serial: 1, user: 'SymbolUser', systemGem: 'symbolgem', canStop: false }),
        ),
      ),
    );

    const list = groupTitled('Session Processes');
    expect(list.querySelector('.db-group-title')!.textContent).toBe('Session Processes · 2');
    expect(list.parentElement).toBe(groupTitled('Processes').parentElement);
    expect(groupTitled('Processes').querySelector('[data-stone-session]')).toBeNull();
    expect(rowEl(9)!.textContent).toContain(
      'GemStone session 5 · gem 39811 · elsewhere.example · 3h',
    );
    expect(rowEl(1)!.textContent).toContain('system: symbolgem');
  });

  it("gives the stone's commit-record backlog in the header, and says when it asks for aborts", () => {
    const headerDesc = () =>
      groupTitled('Session Processes').querySelector('.group-desc')?.textContent;
    mount(running({ ...listed(row()), commitRecords: 1, abortThreshold: 20 }));
    expect(headerDesc()).toBe('1 commit record');
    mount(running({ ...listed(row()), commitRecords: 3, abortThreshold: 20 }));
    expect(headerDesc()).toBe('3 commit records');
    mount(running({ ...listed(row()), commitRecords: 27, abortThreshold: 20 }));
    expect(headerDesc()).toBe('27 commit records — the stone asks for aborts at 20');
  });

  it('shows nothing of the kind while the stone is down', () => {
    mount(state({ databases: [database({ stoneRunning: false })] }));
    expect(root.querySelector('.stone-sessions')).toBeNull();
  });

  it('offers Stop and Kill only where the host says they can work', () => {
    mount(
      running(
        listed(
          row(),
          row({ serial: 3, canKill: true }),
          row({ serial: 1, canStop: false, systemGem: 'symbolgem' }),
        ),
      ),
    );
    expect(rowEl(9)!.querySelector('[data-action="stopStoneSession"]')).not.toBeNull();
    expect(rowEl(9)!.querySelector('[data-action="killStoneSession"]')).toBeNull();
    expect(rowEl(3)!.querySelector('[data-action="killStoneSession"]')).not.toBeNull();
    expect(
      rowEl(9)!.querySelector('[data-action="stopStoneSession"]')!.getAttribute('data-tip'),
    ).toBe('Stop GemStone session 5 — anything it hasn’t committed will be lost');
    expect(
      rowEl(3)!.querySelector('[data-action="killStoneSession"]')!.getAttribute('data-tip'),
    ).toMatch(/^Kill GemStone session /);
    expect(rowEl(1)!.querySelector('button')).toBeNull();
  });

  it('names the row it acts on by stone and serial number', () => {
    mount(running(listed(row({ canKill: true }))));
    rowEl(9)!.querySelector<HTMLElement>('[data-action="killStoneSession"]')!.click();
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'killStoneSession', name: 'db:db-1', serial: 9 }),
    );
    click('refreshStoneSessions');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'refreshStoneSessions', name: 'db:db-1' }),
    );
  });

  it("marks this window's own session, and the flags", () => {
    mount(
      running(
        listed(
          row({ jasperSessionId: 2, stuck: true }),
          row({ serial: 3, heldBackCommitRecords: 27 }),
        ),
      ),
    );
    expect(rowEl(9)!.textContent).toContain('Jasper session 2');
    expect(rowEl(9)!.textContent).toContain('still running a stopped run');
    expect(rowEl(9)!.classList.contains('row-warn')).toBe(true);
    expect(rowEl(3)!.textContent).toContain('⧗ holds back 27 commit records');
  });

  it('says a holder of the oldest commit record is one of several', () => {
    mount(running(listed(row({ heldBackCommitRecords: 27, backlogHolders: 3 }))));
    expect(rowEl(9)!.textContent).toContain('⧗ one of 3 sessions holding back 27 commit records');
  });

  it('says what stands in for the list when there is none', () => {
    mount(
      running({
        key: 'db:db-1',
        kind: 'message',
        message: 'Log in to see the sessions on this stone',
        detail: 'GemStone lists a stone’s sessions only to a session logged in to it.',
      }),
    );
    expect(groupTitled('Session Processes').textContent).toContain(
      'Log in to see the sessions on this stone',
    );
  });

  // Two logins to one stone elsewhere share one list.
  it('lists a stone with no database here once, under Other Logins', () => {
    const login = (user: string) => ({
      label: `${user} on far (elsewhere.example)`,
      user,
      stone: 'far',
      version: '3.7.5',
      host: 'elsewhere.example',
      netldi: 'farldi',
      running: true,
      connected: true,
      sessions: [],
    });
    mount(
      state({
        logins: [login('DataCurator'), login('SystemUser')],
        otherStoneSessions: [
          {
            key: 'stone:elsewhere.example/far',
            kind: 'sessions',
            rows: [row()],
            stone: 'far',
            host: 'elsewhere.example',
          },
        ],
      }),
    );
    const other = root.querySelector('[data-section="otherLogins"]') as HTMLElement;
    expect(other.querySelectorAll('.stone-sessions')).toHaveLength(1);
    expect(other.textContent).toContain('Session Processes on far (elsewhere.example) · 1');
  });

  it('opens the panel at the row Show in Sessions asks for, and keeps it marked', () => {
    mount(running(listed(row(), row({ serial: 3 }))));
    const item = root.querySelector('details.db-item') as HTMLDetailsElement;
    expect(item.open).toBe(false);

    fromHost({ command: 'revealStoneSession', key: 'db:db-1', serial: 3 });

    expect((root.querySelector('details.db-item') as HTMLDetailsElement).open).toBe(true);
    expect(rowEl(3)!.classList.contains('row-reveal')).toBe(true);
    expect(rowEl(9)!.classList.contains('row-reveal')).toBe(false);
    api().render(running(listed(row(), row({ serial: 3 }))));
    expect(rowEl(3)!.classList.contains('row-reveal')).toBe(true);
  });
});

describe('pinging a session', () => {
  function mountSession() {
    mount(
      state({
        databases: [
          database({
            logins: [
              {
                label: 'DataCurator on gs64stone',
                user: 'DataCurator',
                stone: 'gs64stone',
                host: 'localhost',
                sessions: [{ id: 1, current: true }],
              },
            ],
          }),
        ],
      }),
    );
  }

  it('asks the host to ping the session the button belongs to', () => {
    mountSession();
    click('pingSession');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'pingSession', sessionId: 1 }),
    );
  });

  // A success needs no dismissing — it says so and gets out of the way.
  it('shows a positive result beside the row, and clears it after 5s', () => {
    vi.useFakeTimers();
    try {
      mountSession();
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            command: 'pingResult',
            sessionId: 1,
            tone: 'ok',
            message: 'Session 1 is active.',
          },
        }),
      );
      const notice = root.querySelector('.db-session .ping-result.ok');
      expect(notice).not.toBeNull();
      expect(notice!.textContent).toContain('active');
      expect(notice!.querySelector('[data-action="dismissPing"]')).toBeNull();

      vi.advanceTimersByTime(5000);
      expect(root.querySelector('.ping-result')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A failure carries the stone's own words, so it stays until read — and can be
  // copied, because those words are what you paste into a bug report.
  it('keeps a failure up with Copy and Dismiss, and does not clear it', () => {
    vi.useFakeTimers();
    try {
      mountSession();
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            command: 'pingResult',
            sessionId: 1,
            tone: 'warn',
            message: 'Session 1 did not respond — session is busy.',
          },
        }),
      );
      const notice = root.querySelector('.ping-result.warn');
      expect(notice!.querySelector('[data-action="copyNotice"]')).not.toBeNull();

      vi.advanceTimersByTime(10000);
      expect(root.querySelector('.ping-result.warn')).not.toBeNull();

      click('dismissPing');
      expect(root.querySelector('.ping-result')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Two sessions, one answer: it has to land on the row that asked.
  it('shows the result only on the session it belongs to', () => {
    mount(
      state({
        databases: [
          database({
            logins: [
              {
                label: 'DataCurator on gs64stone',
                user: 'DataCurator',
                stone: 'gs64stone',
                host: 'localhost',
                sessions: [
                  { id: 1, current: true },
                  { id: 2, current: false },
                ],
              },
            ],
          }),
        ],
      }),
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { command: 'pingResult', sessionId: 2, tone: 'ok', message: 'Session 2 is active.' },
      }),
    );
    const rows = root.querySelectorAll('.db-session');
    expect(rows[0].querySelector('.ping-result')).toBeNull();
    expect(rows[1].querySelector('.ping-result')).not.toBeNull();
  });
});

describe('every way into the New Database form', () => {
  // All three openings must show the form. Two of them used to post a bare
  // `createDatabase` message, which the host reads as a filled-in form — every
  // field arrived undefined and a database directory was written describing a
  // version of "undefined".
  it.each([
    ['the panel header', () => mount(state({ databases: [database()] }))],
    ['the Databases section header', () => mount(state({ databases: [database()] }))],
    ['the empty state', () => mount(state({ databases: [] }))],
  ])('opens the form and asks the host for nothing — %s', (_where, setup) => {
    setup();
    const buttons = root.querySelectorAll<HTMLElement>('[data-action="beginCreate"]');
    expect(buttons.length).toBeGreaterThan(0);
    buttons[buttons.length - 1].click();
    expect(root.querySelector('[data-cf-field="stoneName"]')).not.toBeNull();
    expect(host.postMessage).not.toHaveBeenCalled();
  });

  // With nothing installed there is no version to pick, so New Database… is
  // withheld and the empty text names the two ways out instead.
  it('is not offered at all when no version is installed', () => {
    mount(
      state({
        versions: [],
        databases: [],
        create: { ...(state().create as object), versions: [] },
      }),
    );
    expect(root.querySelector('[data-action="beginCreate"]')).toBeNull();
    const databases = root.querySelector('details.section[data-section="databases"] .empty');
    expect(databases?.textContent).toContain('install a GemStone version to make one');
    // Registering needs nothing installed, so it is named here as the other way in.
    expect(databases?.textContent).toContain('Register Existing');
  });

  it('has no button left that posts a create without the answers', () => {
    mount(state({ databases: [database()] }));
    expect(root.querySelector('[data-action="createDatabase"]')).toBeNull();
    mount(state({ databases: [] }));
    expect(root.querySelector('[data-action="createDatabase"]')).toBeNull();
  });
});

describe('a Windows machine with no WSL', () => {
  // There is no local server there, so nothing is ever extracted, downloaded or
  // local — but a version can still have its Windows *client* installed. The
  // table was permanently empty, and the client actions, which only exist on a
  // rendered row, were unreachable.
  const CLIENT_ONLY = {
    version: '3.7.5',
    fileName: '',
    url: '',
    size: 0,
    date: '2026-03-24',
    downloaded: false,
    extracted: false,
    clientExtracted: true,
  };

  it('still lists a version whose Windows client is installed', () => {
    mount(state({ windows: true, versions: [CLIENT_ONLY] }));
    const row = root.querySelector('.versions-table tbody tr');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('3.7.5');
  });

  it('reaches the Windows client actions, which only exist on a row', () => {
    mount(state({ windows: true, versions: [CLIENT_ONLY] }));
    expect(root.querySelector('[data-action="openClientFolder"]')).not.toBeNull();
    expect(root.querySelector('[data-action="deleteClient"]')).not.toBeNull();
  });
});

describe('downloading only what a login needs', () => {
  // A remote stone needs only a few files for its version on this machine, not
  // the server. The panel offers that beside Install Version…, in the words the
  // login page uses, on every platform.
  const CLIENT_ONLY = {
    version: '3.7.4',
    fileName: '',
    url: '',
    size: 0,
    date: '',
    downloaded: false,
    extracted: false,
    clientExtracted: true,
  };

  for (const windows of [false, true]) {
    it(`is offered from the Versions header ${windows ? 'on Windows' : 'on Linux and macOS'}`, () => {
      mount(state({ windows }));
      const button = root.querySelector<HTMLElement>(
        'details.section[data-section="versions"] [data-action="downloadVersionFiles"]',
      );
      expect(button?.textContent).toContain('Download Client Libraries…');
      button!.click();
      expect(host.postMessage).toHaveBeenCalledWith({ command: 'downloadVersionFiles' });
    });
  }

  it('is offered beside Install Version… when nothing is on this machine', () => {
    mount(state({ versions: [], create: { ...(state().create as object), versions: [] } }));
    const empty = root.querySelector('details.section[data-section="versions"] .empty');
    expect(empty?.querySelector('[data-action="installNewVersion"]')).not.toBeNull();
    expect(empty?.querySelector('[data-action="downloadVersionFiles"]')).not.toBeNull();
    expect(empty?.textContent).toContain('log in to a stone on another machine');
  });

  it('turns Install Version… off, with the reason, where a server cannot be installed', () => {
    // A Windows host without WSL: the client libraries are the only way in.
    for (const versions of [[], [CLIENT_ONLY]]) {
      mount(state({ windows: true, installBlocked: 'needs WSL', versions }));
      const install = root.querySelector<HTMLButtonElement>(
        'details.section[data-section="versions"] [data-action="installNewVersion"]',
      );
      expect(install?.disabled).toBe(true);
      expect(install?.getAttribute('data-tip')).toBe('needs WSL');
      const files = root.querySelector<HTMLButtonElement>('[data-action="downloadVersionFiles"]');
      expect(files?.disabled).toBe(false);
    }
  });

  it('leaves Install Version… on where a server can be installed', () => {
    mount(state({ windows: true }));
    const install = root.querySelector<HTMLButtonElement>('[data-action="installNewVersion"]');
    expect(install?.disabled).toBe(false);
  });

  it('a version with only those files reads as such, and Remove removes only them', () => {
    mount(state({ versions: [INSTALLED, CLIENT_ONLY] }));
    const row = Array.from(root.querySelectorAll('.versions-table tbody tr')).find((r) =>
      r.textContent?.includes('3.7.4'),
    )!;
    expect(row.textContent).toContain('Client libraries only');
    expect(row.querySelector('.state-client')?.getAttribute('data-tip')).toContain(
      'log in to a stone of this version on another machine',
    );
    expect(row.querySelector('[data-action="uninstallVersion"]')).toBeNull();
    expect(row.querySelector('[data-action="openVersionTerminal"]')).toBeNull();
    (row.querySelector('[data-action="deleteClient"]') as HTMLElement).click();
    expect(host.postMessage).toHaveBeenCalledWith({ command: 'deleteClient', version: '3.7.4' });
  });

  it('counts client libraries in the Versions header, not as nothing', () => {
    const count = () =>
      root.querySelector('details.section[data-section="versions"] .section-count')?.textContent;
    mount(state({ versions: [CLIENT_ONLY] }));
    expect(count()).toBe('0 servers · 1 client libraries only');
    mount(state({ versions: [INSTALLED, CLIENT_ONLY] }));
    expect(count()).toBe('1 server · 1 client libraries only');
    // Without any, the count reads as it always has.
    mount(state({ versions: [INSTALLED] }));
    expect(count()).toBe('1 installed');
  });

  it('a full install that also has the login files can remove either one', () => {
    mount(state({ versions: [{ ...INSTALLED, clientExtracted: true }] }));
    expect(root.querySelector('[data-action="uninstallVersion"]')).not.toBeNull();
    expect(root.querySelector('[data-action="deleteClient"]')).not.toBeNull();
  });

  it('does not offer the files again for a full install off Windows, which already has them', () => {
    mount(state({ windows: false, versions: [INSTALLED] }));
    expect(root.querySelector('[data-action="installClient"]')).toBeNull();
  });

  it('offers them on a Windows row, whose server install cannot serve a Windows login', () => {
    mount(state({ windows: true, versions: [INSTALLED] }));
    expect(root.querySelector('[data-action="installClient"]')).not.toBeNull();
  });

  // The catalog's size is the whole server's download; a login-only row that
  // showed it claimed hundreds of MB on disk for a few MB of files.
  it('a login-only row gives the size of its files, not of the server download', () => {
    mount(
      state({ versions: [{ ...CLIENT_ONLY, size: 472 * 1024 ** 2, clientSize: 27 * 1024 ** 2 }] }),
    );
    const size = root.querySelector('.versions-table tbody tr td.v-num')!.textContent;
    expect(size).toContain('27');
    expect(size).not.toContain('472');
  });

  it('a full install keeps the size of its download even when it also has login files', () => {
    mount(
      state({
        versions: [
          {
            ...INSTALLED,
            size: 472 * 1024 ** 2,
            clientExtracted: true,
            clientSize: 27 * 1024 ** 2,
          },
        ],
      }),
    );
    expect(root.querySelector('.versions-table tbody tr td.v-num')!.textContent).toContain('472');
  });
});

describe('the form the host opens the panel into', () => {
  /** A panel whose script has loaded but which the host has not sent a state to yet. */
  // The host posts `beginCreate` ahead of the first state now, so the form is not
  // held behind a call to the download site. Arriving first, it has nothing to
  // draw from — and a form built out of no state is a version dropdown with no
  // versions in it, briefly, before the real one replaces it.
  it('waits for a state rather than drawing itself out of nothing', () => {
    mountBare();
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'beginCreate' } }));
    expect(root.querySelector('.create-form')).toBeNull();
    expect(root.querySelector('.skeleton')).not.toBeNull();
  });

  it('is the first thing drawn when that state arrives — the lists never show', () => {
    mountBare();
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'beginCreate' } }));
    api().render(state({ databases: [database()] }));
    expect(root.querySelector('[data-cf-field="stoneName"]')).not.toBeNull();
    expect(root.querySelector('details.section[data-section="databases"]')).toBeNull();
  });
});

describe('asking for a database on a machine with no version', () => {
  /** A fresh install: nothing downloaded, nothing unpacked, nothing to copy. */
  function nothingInstalled(): Record<string, unknown> {
    return state({
      versions: [],
      databases: [],
      create: { ...(state().create as object), versions: [] },
    });
  }

  function openFormOnEmptyMachine(): void {
    mount(nothingInstalled());
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'beginCreate' } }));
  }

  // The sidebar's + and its New Database… command do not know what is installed,
  // so they can ask for a form that has nothing to offer: an empty version
  // dropdown, an empty extent dropdown, a Create that can never be pressed, and
  // Cancel as the only way back to the panel that would have explained it.
  it('shows the lists and says why, instead of a form that cannot be filled in', () => {
    openFormOnEmptyMachine();
    expect(root.querySelector('.create-form')).toBeNull();
    expect(root.querySelector('details.section[data-section="versions"]')).not.toBeNull();
    expect(root.querySelector('.gm-blocked')?.textContent).toContain(
      'New Database needs a GemStone version to copy from',
    );
  });

  // The message is the sentence only. The Versions section is on screen below and
  // leads with the install button, so a copy in the message made two Install
  // Version… — three, with the one the section header also carried.
  it('offers the way of getting a version exactly once', () => {
    openFormOnEmptyMachine();
    expect(root.querySelectorAll('[data-action="installNewVersion"]')).toHaveLength(1);
  });

  it('puts that one pair beside the sentence explaining them', () => {
    openFormOnEmptyMachine();
    const install = root.querySelector<HTMLElement>(
      'details.section[data-section="versions"] .empty-acts [data-action="installNewVersion"]',
    );
    expect(install).not.toBeNull();
    install?.click();
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'installNewVersion' }),
    );
  });

  it('takes the message away once a version is installed', () => {
    openFormOnEmptyMachine();
    api().render(state());
    expect(root.querySelector('.gm-blocked')).toBeNull();
  });

  // Cancel used to be the only way out, and on a panel opened only for the form
  // it closes the panel outright — so the machine that most needed the Versions
  // list was the one that could not get to it. There is no form to cancel now.
  it('needs no Cancel, because there is no form to escape from', () => {
    openFormOnEmptyMachine();
    expect(root.querySelector('[data-action="cancelCreate"]')).toBeNull();
    expect(host.postMessage).not.toHaveBeenCalledWith({ command: 'closePanel' });
  });
});

describe('what a server button looks like', () => {
  const RUNNING = database({
    stoneRunning: true,
    processes: [{ type: 'stone', name: 'gs64stone', pid: 111, status: 'OK', responding: true }],
  });

  // Red stops, green starts — the same colouring the database's own power button
  // carries. Beside a coloured button, an uncoloured pair of glyphs reads as
  // decoration rather than the two controls that actually run the servers.
  it('colours Stop the way the database power button is coloured', () => {
    mount(state({ databases: [RUNNING] }));
    const stop = root.querySelector('[data-action="stopStone"]');
    expect(stop?.className).toContain('power-stop');
  });

  it('colours Start the same way', () => {
    mount(state({ databases: [database()] }));
    const start = root.querySelector('[data-action="startStone"]');
    expect(start?.className).toContain('power-start');
  });
});

describe('the whole-database power control', () => {
  it('offers Start on a stopped database and Stop on a running one', () => {
    mount(state({ databases: [database()] }));
    expect(root.querySelector('[data-action="startDatabase"]')).not.toBeNull();
    expect(root.querySelector('[data-action="stopDatabase"]')).toBeNull();

    mount(state({ databases: [database({ stoneRunning: true })] }));
    expect(root.querySelector('[data-action="stopDatabase"]')).not.toBeNull();
    expect(root.querySelector('[data-action="startDatabase"]')).toBeNull();
  });

  it('withholds it from a database with a server started outside Jasper', () => {
    // Jasper cannot stop that server, and starting the other half beside it
    // would only collide with it — the same reason the per-server rows withhold
    // their own toggles, so the two must not disagree.
    mount(
      state({
        databases: [database({ external: [{ type: 'stone', pid: 9001 }] })],
      }),
    );

    expect(root.querySelector('[data-action="startDatabase"]')).toBeNull();
    expect(root.querySelector('[data-action="stopDatabase"]')).toBeNull();
    expect(root.querySelector('[data-action="startStone"]')).toBeNull();
  });
});

describe('hover explanations', () => {
  function hover(el: Element): void {
    el.dispatchEvent(new Event('pointerover', { bubbles: true }));
  }

  const withDatabase = () => mount(state({ databases: [database()] }));

  // The browser's own tooltip waits about a second and a half. On the pair of
  // unlabelled icons beside the Extent dropdown that reads as no tooltip at all,
  // so the panel carries its text in data-tip and draws the bubble itself.
  it('leaves no button explaining itself through a native title', () => {
    withDatabase();
    root.querySelector('details.db-item')?.setAttribute('open', '');
    expect(root.querySelector('[title]')).toBeNull();
    expect(
      root
        .querySelector('.db-toolbar-tools [data-action="openDbTerminal"]')
        ?.getAttribute('data-tip'),
    ).toBe('Open a terminal for this database');
  });

  it('draws its own bubble after a short beat', () => {
    vi.useFakeTimers();
    try {
      withDatabase();
      const button = root.querySelector('[data-action="refresh"]') as HTMLElement;
      hover(button);
      expect(document.querySelector('.gs-hover-tip')).toBeNull();
      vi.advanceTimersByTime(200);
      expect(document.querySelector('.gs-hover-tip')?.textContent).toContain(
        'Read this machine again',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes it away when the pointer moves off', () => {
    vi.useFakeTimers();
    try {
      withDatabase();
      hover(root.querySelector('[data-action="refresh"]') as HTMLElement);
      vi.advanceTimersByTime(200);
      expect(document.querySelector('.gs-hover-tip')).not.toBeNull();
      root.dispatchEvent(new Event('pointerleave'));
      expect(document.querySelector('.gs-hover-tip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A redraw replaces the element the bubble was measured against, so a bubble
  // left behind would point at nothing.
  it('takes it away when the panel redraws', () => {
    vi.useFakeTimers();
    try {
      withDatabase();
      hover(root.querySelector('[data-action="refresh"]') as HTMLElement);
      vi.advanceTimersByTime(200);
      api().render(state({ databases: [database()] }));
      expect(document.querySelector('.gs-hover-tip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Keyboard focus has already waited; there is no pointer drifting across rows
  // to protect the reader from.
  it('shows at once for a reader who tabbed to the button', () => {
    withDatabase();
    (root.querySelector('[data-action="refresh"]') as HTMLElement).dispatchEvent(
      new Event('focusin', { bubbles: true }),
    );
    expect(document.querySelector('.gs-hover-tip')).not.toBeNull();
  });
});

describe('names with an ampersand in them', () => {
  // The button helper escapes the explanation it is handed, so a caller that
  // escapes first has it escaped twice and a stone called "A&B" explains itself
  // as "A&amp;B" — read out loud by a screen reader exactly as it is written.
  it('reads a stone name back as it was typed', () => {
    mount(
      state({
        databases: [
          database({
            stoneName: 'A&B',
            logins: [
              {
                label: 'DataCurator on A&B',
                user: 'Q&A',
                stone: 'A&B',
                host: 'localhost',
                sessions: [],
              },
            ],
          }),
        ],
      }),
    );

    const login = root.querySelector('[data-action="connectLogin"]');
    expect(login?.getAttribute('data-tip')).toBe('Log in to A&B as Q&A');
  });

  it('reads a process name back as it was typed', () => {
    mount(
      state({
        databases: [
          database({
            processes: [{ name: 'A&B', type: 'stone', pid: 111, status: 'OK', responding: false }],
          }),
        ],
      }),
    );

    const remove = root.querySelector('[data-action="deleteStaleLock"]');
    expect(remove?.getAttribute('data-tip')).toBe('Remove the stale lock file for A&B');
  });
});

// ── Registering an existing database ──────────────────────────────────────
// The other way a database gets onto the panel: it was already here. What these
// pin is the difference the user has to be able to see — and the actions that
// difference rules out.

describe('the Register Existing form', () => {
  it('cannot be submitted before a product directory has been chosen', () => {
    mount();
    click('beginRegister');
    const submit = root.querySelector<HTMLButtonElement>('[data-action="submitRegister"]');
    expect(submit?.disabled).toBe(true);
    // And it says which answer is missing, rather than a dead button.
    expect(root.textContent).toContain('Choose the GemStone product directory');
  });

  // Same shape as the New Database form, and for the same reason. The mid-form
  // "Choose Folder…" row must NOT be swept into it: it is a control that belongs beside
  // the field it fills in, which is why the lead row has a class of its own rather than
  // the styling hanging off every .cf-actions.
  it('leads with Register Database, leaving Choose Folder beside its field', () => {
    mount();
    click('beginRegister');
    const lead = root.querySelector('.cf-lead');
    expect(lead).not.toBeNull();
    expect(lead?.querySelector('[data-action="submitRegister"]')).not.toBeNull();
    expect(lead?.querySelector('.cf-note')?.textContent).toContain('Fill in the fields below');
    const picker = root.querySelector('[data-action="pickProduct"]');
    expect(picker).not.toBeNull();
    expect(picker?.closest('.cf-lead')).toBeNull();
    expect(picker?.closest('.cf-actions')).not.toBeNull();
  });

  it('asks the host for the directory, since a webview cannot open one', () => {
    mount();
    click('beginRegister');
    click('pickProduct');
    expect(host.postMessage).toHaveBeenCalledWith({ command: 'pickProductDirectory' });
  });

  it('shows the version the host read from the tree, and never offers to type one', () => {
    mount();
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/opt/theirs/product',
      version: '3.7.5.1',
      description: 'branch 3.7.5.1',
      servers: [],
    });
    expect(root.textContent).toContain('3.7.5.1');
    expect(root.querySelector('[data-register-field="version"]')).toBeNull();
    // Nothing of it is running, which the form says is still registerable.
    expect(root.textContent).toContain('Nothing of this installation is running');
  });

  it('fills the names, port and directories in from a server already running there', () => {
    mount();
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/opt/theirs/product',
      version: '3.7.5.1',
      servers: [
        {
          type: 'stone',
          name: 'theirstone',
          pid: 2818260,
          globalDir: '/opt/gemstone',
          confPath: '/opt/theirs/product/data/system.conf',
        },
        { type: 'netldi', name: 'theirldi', pid: 2818359, port: 46717 },
      ],
    });

    expect(root.querySelector<HTMLInputElement>('[data-register-field="stoneName"]')?.value).toBe(
      'theirstone',
    );
    expect(root.querySelector<HTMLInputElement>('[data-register-field="ldiName"]')?.value).toBe(
      'theirldi',
    );
    expect(root.querySelector<HTMLInputElement>('[data-register-field="netldiPort"]')?.value).toBe(
      '46717',
    );
    expect(root.textContent).toContain('pid 2818260');

    click('submitRegister');
    // The directories go with it: they are what let Jasper stop the stone it
    // has just adopted, and only a running server could tell us them.
    expect(host.postMessage).toHaveBeenCalledWith({
      command: 'registerDatabase',
      productPath: '/opt/theirs/product',
      stoneName: 'theirstone',
      ldiName: 'theirldi',
      netldiPort: 46717,
      confPath: '/opt/theirs/product/data/system.conf',
      globalDir: '/opt/gemstone',
    });
  });

  it('relays the host\u2019s complaint about a folder that is not a product tree', () => {
    mount();
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/home/me/Documents',
      problem: 'That folder is not a GemStone product directory.',
    });
    expect(root.textContent).toContain('not a GemStone product directory');
    expect(root.querySelector<HTMLButtonElement>('[data-action="submitRegister"]')?.disabled).toBe(
      true,
    );
  });

  it('refuses a NetLDI name another database already carries, but not a running one', () => {
    // The NetLDI being adopted is normally up under that very name, so the
    // running list cannot be the one this checks — only the databases' own.
    mount(
      state({
        create: {
          ...(state().create as object),
          dbLdiNames: ['theirldi'],
          ldiNames: ['theirldi', 'gs64ldi'],
        },
      }),
    );
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/opt/theirs/product',
      version: '3.7.5.1',
      servers: [],
    });
    typeIntoRegister('stoneName', 'theirstone');
    typeIntoRegister('ldiName', 'theirldi');
    expect(root.textContent).toContain('A NetLDI called "theirldi" is already registered.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="submitRegister"]')?.disabled).toBe(
      true,
    );

    // A name only a running NetLDI holds is exactly what registering adopts.
    typeIntoRegister('ldiName', 'gs64ldi');
    expect(root.querySelector<HTMLButtonElement>('[data-action="submitRegister"]')?.disabled).toBe(
      false,
    );
  });

  it('puts the form back, answers and all, when the host refuses the registration', () => {
    // Resetting the form on submit meant the reason appeared over the lists with
    // every answer gone — including the product directory, which can only be
    // re-chosen through the folder dialog.
    mount();
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/opt/theirs/product',
      version: '3.7.5.1',
      servers: [],
    });
    typeIntoRegister('stoneName', 'theirstone');
    typeIntoRegister('ldiName', 'theirldi');
    click('submitRegister');
    // Closed on submit, the way Create closes: the new row is the confirmation.
    expect(root.querySelector('[data-action="submitRegister"]')).toBeNull();

    fromHost({
      command: 'actionFailed',
      message: 'A stone called "theirstone" is already registered.',
    });

    expect(root.textContent).toContain('already registered');
    expect(root.querySelector('[data-action="submitRegister"]')).not.toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-register-field="stoneName"]')?.value).toBe(
      'theirstone',
    );
    expect(root.querySelector<HTMLInputElement>('[data-register-field="ldiName"]')?.value).toBe(
      'theirldi',
    );
    expect(root.textContent).toContain('/opt/theirs/product');
  });

  it('starts clean the next time, once a registration has landed', () => {
    mount();
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/opt/theirs/product',
      version: '3.7.5.1',
      servers: [],
    });
    typeIntoRegister('stoneName', 'theirstone');
    typeIntoRegister('ldiName', 'theirldi');
    click('submitRegister');

    // No refusal: the host answers with the state carrying the new row.
    fromHost({ command: 'state', state: state({ databases: [registeredDatabase()] }) });

    click('beginRegister');
    expect(root.querySelector<HTMLInputElement>('[data-register-field="stoneName"]')?.value).toBe(
      '',
    );
    expect(root.textContent).toContain('Choose the GemStone product directory');
  });

  it('rejects a port that is not a number, and keeps it optional', () => {
    mount();
    click('beginRegister');
    fromHost({
      command: 'productPicked',
      productPath: '/opt/theirs/product',
      version: '3.7.5.1',
      servers: [],
    });
    typeIntoRegister('stoneName', 'theirstone');
    typeIntoRegister('ldiName', 'theirldi');
    typeIntoRegister('netldiPort', 'forty-six');
    expect(root.querySelector<HTMLButtonElement>('[data-action="submitRegister"]')?.disabled).toBe(
      true,
    );

    typeIntoRegister('netldiPort', '');
    expect(root.querySelector<HTMLButtonElement>('[data-action="submitRegister"]')?.disabled).toBe(
      false,
    );
  });
});

describe('a registered database on the list', () => {
  it('is marked as registered and says where it came from', () => {
    mount(state({ databases: [registeredDatabase()] }));
    const row = root.querySelector('.db-item');
    expect(row?.textContent).toContain('registered');
    expect(row?.textContent).toContain('/opt/theirs/product');
    expect(row?.textContent).toContain('NetLDI port 46717');
  });

  it('shows Delete greyed out with the reason on hover, rather than hiding it', () => {
    mount(state({ databases: [registeredDatabase()] }));
    const del = root.querySelector<HTMLButtonElement>('[data-action="deleteDatabase"]');
    expect(del).not.toBeNull();
    expect(del?.disabled).toBe(true);
    // A disabled button receives no hover of its own, so the reason hangs on
    // the wrapper — which is what the tooltip layer reads.
    const wrap = del?.closest('.db-disabled-wrap');
    expect(wrap?.getAttribute('data-tip')).toContain('Jasper did not create this database');
  });

  it('offers Unregister instead, which drops only the record', () => {
    mount(state({ databases: [registeredDatabase()] }));
    click('unregisterDatabase');
    expect(host.postMessage).toHaveBeenCalledWith({
      command: 'unregisterDatabase',
      dirName: 'db-2',
      login: undefined,
      name: undefined,
      version: undefined,
      folder: undefined,
      path: undefined,
      sessionId: undefined,
      action: undefined,
    });
  });

  it('offers no extent chooser: the extent is the installation\u2019s own file', () => {
    mount(state({ databases: [registeredDatabase()] }));
    expect(root.querySelector('[data-select="replaceExtent"]')).toBeNull();
    // ...while a database Jasper created still has one.
    mount(state({ databases: [database()] }));
    expect(root.querySelector('[data-select="replaceExtent"]')).not.toBeNull();
  });

  it('offers no extent backup, which would copy files Jasper does not own', () => {
    mount(state({ databases: [registeredDatabase()] }));
    expect(root.querySelector('[data-action="offlineExtentBackup"]')).toBeNull();
    mount(state({ databases: [database()] }));
    expect(root.querySelector('[data-action="offlineExtentBackup"]')).not.toBeNull();
  });

  it('replaces the power button with the reason when another version holds the name', () => {
    mount(
      state({
        databases: [
          registeredDatabase({
            versionMismatch:
              'The stone running under this name is GemStone 3.6.2, but this database is registered as 3.7.5.',
          }),
        ],
      }),
    );
    expect(root.querySelector('[data-action="startDatabase"]')).toBeNull();
    expect(root.querySelector('[data-action="stopDatabase"]')).toBeNull();
    expect(root.textContent).toContain('version mismatch');
    expect(root.querySelector('[data-tip*="GemStone 3.6.2"]')).not.toBeNull();
  });
});

describe('a login row in the panel', () => {
  function mountLogin(): void {
    mount(
      state({
        databases: [
          database({
            logins: [
              {
                label: 'DataCurator on gs64stone',
                user: 'DataCurator',
                stone: 'gs64stone',
                host: 'localhost',
                sessions: [],
              },
            ],
          }),
        ],
      }),
    );
  }

  it('offers removal beside the edit, the way the rest of the panel does', () => {
    // The panel could create logins and not delete them: the only route to
    // deleting one was the Logins & Sessions tree.
    mountLogin();
    const row = root.querySelector('.db-login')!;
    const actions = Array.from(row.querySelectorAll('[data-action]')).map((b) =>
      b.getAttribute('data-action'),
    );
    expect(actions).toEqual(['editLogin', 'deleteLogin', 'connectLogin']);
  });

  it('says Delete Login, the same words the command uses', () => {
    mountLogin();
    const del = root.querySelector('[data-action="deleteLogin"]');
    expect(del?.getAttribute('data-tip')).toBe('Delete Login');
  });

  it('names the login it is deleting, since the host looks it up by label', () => {
    mountLogin();
    click('deleteLogin');
    expect(host.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'deleteLogin', login: 'DataCurator on gs64stone' }),
    );
  });
});
