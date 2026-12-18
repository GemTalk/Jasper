import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { PAGE_LINK_COMMANDS } from '../walkthroughPage';

// The Getting Started walkthrough and the Logins view's welcome text are authored
// as static package.json buttons (`command:...` links). Two problems have bitten
// users:
//   1. The walkthrough opened on "Connect to a stone", skipping the download-a-
//      version / create-a-database setup a first-time user needs.
//   2. The "Add a Login" buttons pointed at `gemstone.login`, which logs in to a
//      *selected* login and dereferences that item — so from a static button
//      (no item) it throws and nothing happens. Creating a new login is
//      `gemstone.addLogin`.
// These tests read the real package.json and guard both, plus keep the Reset
// command's title aligned with how the walkthrough actually re-triggers, and keep
// the connect page naming the login editor's download button as the editor does.

describe('Getting Started walkthrough content', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

  const walkthroughs: Array<{
    id: string;
    steps: Array<{
      id: string;
      title: string;
      description: string;
      media: { markdown: string };
    }>;
  }> = pkg.contributes?.walkthroughs ?? [];
  const gettingStarted = walkthroughs.find((w) => w.id === 'gemstoneGettingStarted');
  const steps = gettingStarted?.steps ?? [];

  const viewsWelcome: Array<{ view: string; contents: string }> =
    pkg.contributes?.viewsWelcome ?? [];
  const loginsWelcome = viewsWelcome.find((v) => v.view === 'gemstoneLogins');
  // The Databases view has two welcome variants (the WSL-missing prompt and the
  // normal one); the normal one is the entry that offers a new database.
  const databasesWelcome = viewsWelcome.find(
    (v) => v.view === 'gemstoneDatabases' && v.contents.includes('command:gemstone.newDatabase'),
  );

  const commands: Array<{ command: string; title: string }> = pkg.contributes?.commands ?? [];
  const resetCommand = commands.find((c) => c.command === 'gemstone.resetGettingStarted');

  // Matches an "Add a Login" (or any) button wired to the item-only connect
  // command — the closing paren pins it to `gemstone.login` and not the
  // legitimate `gemstone.addLogin`.
  const invokesConnectFromButton = /command:gemstone\.login\)/;

  it('guides setup (download + database) before connecting', () => {
    const setupIndex = steps.findIndex((s) =>
      s.description.includes('command:gemstone.quickSetup'),
    );
    const connectIndex = steps.findIndex((s) => s.id === 'connect');

    expect(setupIndex).toBeGreaterThanOrEqual(0);
    expect(connectIndex).toBeGreaterThanOrEqual(0);
    expect(setupIndex).toBeLessThan(connectIndex);
  });

  it('offers a notebook, blank or the tutorial, after the workspace steps', () => {
    const notebook = steps.find((s) => s.id === 'notebook');
    expect(notebook?.description).toContain('command:toSide:gemstone.openNotebook');
    expect(notebook?.description).toContain('command:toSide:gemstone.openTutorial');
    // Display It and Inspect It are done in the workspace, so the notebook step
    // follows them rather than splitting them from the workspace step.
    const index = (id: string) => steps.findIndex((s) => s.id === id);
    expect(index('notebook')).toBeGreaterThan(index('inspectIt'));
    expect(index('inspectIt')).toBeGreaterThan(index('openWorkspace'));
  });

  it('names creating a database in the setup step', () => {
    const setup = steps.find((s) => s.description.includes('command:gemstone.quickSetup'));

    expect(setup?.title.toLowerCase()).toContain('database');
  });

  it('without WSL, says a running server elsewhere needs no WSL, and keeps Install WSL', () => {
    // WSL is only for running a server here; a stone elsewhere needs only the
    // client libraries, so the prompt does not read as a requirement.
    const noWsl = viewsWelcome.find(
      (v) => v.view === 'gemstoneDatabases' && v.contents.includes('Install WSL'),
    );
    const contents = noWsl?.contents ?? '';
    expect(contents).toContain('needs no WSL');
    expect(contents).toContain('click + on Logins & Sessions');
    // One button, and it is the one this prompt is for.
    expect(contents.match(/\[[^\]]+\]\(/g)).toEqual(['[Install WSL](']);
  });

  it('wires the connect step’s "Add a Login" button to the new-login editor', () => {
    const connect = steps.find((s) => s.id === 'connect');

    expect(connect?.description).toContain('command:gemstone.addLogin');
  });

  it('never invokes the item-only connect command from a static walkthrough button', () => {
    const offenders = steps.filter((s) => invokesConnectFromButton.test(s.description));

    expect(offenders.map((s) => s.id)).toEqual([]);
  });

  it('wires the Logins view welcome "Add a Login" button to the new-login editor', () => {
    expect(loginsWelcome?.contents).toContain('command:gemstone.addLogin');
    expect(loginsWelcome?.contents).not.toMatch(invokesConnectFromButton);
  });

  // Each empty view offers the action that populates *it*: adding a login here,
  // not creating a database (that belongs to the Databases view). Keeping the
  // stone-setup actions out of this view keeps it from becoming a scrolling list
  // of steps that point "back" to things a user does elsewhere.
  it('keeps the Logins view welcome focused on adding a login', () => {
    expect(loginsWelcome?.contents).not.toContain('command:gemstone.quickSetup');
    expect(loginsWelcome?.contents).not.toContain('command:gemstone.openWalkthrough');
  });

  // Quick Setup is the one-step "I have no stone yet" path, so it belongs where a
  // missing database is surfaced — the Databases view — alongside the manual
  // path, which now opens the Databases & Versions panel on its form rather than
  // starting a chain of Quick Picks.
  it('offers Quick Setup and a new database from the Databases view welcome', () => {
    expect(databasesWelcome?.contents).toContain('command:gemstone.quickSetup');
    expect(databasesWelcome?.contents).toContain('command:gemstone.newDatabase');
  });

  // The page tells a remote user which login-editor button fetches a version's
  // client libraries, so it has to name the button the editor really shows.
  it('names the login editor’s download button on the connect page as the editor labels it', () => {
    const page = fs.readFileSync(path.join(repoRoot, 'resources/walkthrough/connect.md'), 'utf8');
    const editorHtml = fs.readFileSync(
      path.join(repoRoot, 'client/src/loginEditorHtml.ts'),
      'utf8',
    );
    const button = /id="downloadVersionBtn"[^>]*>([^<]+)</.exec(editorHtml)?.[1];
    expect(button).toBeDefined();
    expect(page).toContain(`**${button}**`);
  });

  // Reset re-arms two first-run surfaces: the walkthrough (auto-opens on startup)
  // and the Start Here status-bar button (shows on connect). The title names both
  // so the user knows what comes back, rather than describing a single trigger.
  it('names both surfaces the reset command restores', () => {
    const title = resetCommand?.title.toLowerCase();
    expect(title).toContain('walkthrough');
    expect(title).toContain('start here');
  });

  const readPage = (name: string) =>
    fs.readFileSync(path.join(repoRoot, 'resources/walkthrough', name), 'utf8');
  const settingDefault = (key: string): unknown => {
    const config = pkg.contributes?.configuration;
    const sections: Array<{ properties?: Record<string, { default?: unknown }> }> = Array.isArray(
      config,
    )
      ? config
      : [config];
    return sections.find((s) => s.properties?.[key])?.properties?.[key]?.default;
  };

  it('gives every step a page that exists', () => {
    for (const step of steps) {
      expect(step.media.markdown, step.id).toBeDefined();
      expect(fs.existsSync(path.join(repoRoot, step.media.markdown)), step.id).toBe(true);
    }
  });

  // Saving compiles into the session only; a new user who never hears of Commit
  // loses their work at logout.
  it('teaches Commit after the first expressions and before finding code', () => {
    const index = (id: string) => steps.findIndex((s) => s.id === id);
    expect(index('commit')).toBeGreaterThan(index('inspectIt'));
    expect(index('commit')).toBeLessThan(index('search'));
    expect(steps[index('commit')].description).toContain('command:gemstone.sessionCommit');
  });

  it('tells the user how to get classic inserted results, since Display It does not insert by default', () => {
    expect(settingDefault('gemstone.displayItMode')).toBe('overlay');
    expect(readPage('displayIt.md')).toMatch(/`gemstone\.displayItMode`\s+to `insert`/);
  });

  it('says how to switch to the Enhanced Inspector, since installing it does not', () => {
    expect(settingDefault('gemstone.inspector.preferred')).toBe('basic');
    expect(readPage('enhancedInspector.md')).toContain('Switch to Enhanced Inspector');
  });

  it('names only chords that exist, on the pages that list them', () => {
    const chords = new Set(
      (pkg.contributes?.keybindings ?? []).map((k: { key: string }) => k.key.toLowerCase()),
    );
    for (const page of ['displayIt.md', 'smalltalkers.md']) {
      const letters = [...readPage(page).matchAll(/`K` (?:then )?`([A-Z])`/g)].map((m) => m[1]);
      expect(letters.length, page).toBeGreaterThan(0);
      for (const letter of letters) {
        expect(chords.has(`ctrl+k ${letter.toLowerCase()}`), `${page}: K ${letter}`).toBe(true);
      }
    }
  });

  it('offers Add a Login once, on the connect step, and the setup step sends a user with a stone there', () => {
    const offering = steps.filter((s) => s.description.includes('command:gemstone.addLogin'));
    expect(offering.map((s) => s.id)).toEqual(['connect']);
    expect(steps.find((s) => s.id === 'setup')?.description).toContain('Connect to a stone');
  });

  // The install offer is a modal on first connect; meeting it unannounced reads as an error.
  it('warns of the server-support offer on the connect step, before the first login', () => {
    expect(steps.find((s) => s.id === 'connect')?.description).toContain('server support');
    expect(readPage('connect.md')).toContain('Install recommended GemStone support on');
  });

  it('sends a user looking for code to GemStone Search, not to Find Class', () => {
    expect(steps.some((s) => s.description.includes('command:gemstone.findClass'))).toBe(false);
    expect(steps.find((s) => s.id === 'search')?.description).toContain('command:gemstone.search');
  });

  it('says a session is needed before the first expression runs', () => {
    expect(steps.find((s) => s.id === 'displayIt')?.description).toMatch(/^Log in first/);
  });

  it('points at the Command Palette early, from the workspace step', () => {
    expect(steps.find((s) => s.id === 'openWorkspace')?.description).toContain('Command Palette');
  });

  it('says how to turn the workspace help text off, which is on by default', () => {
    expect(settingDefault('gemstone.workspace.helpText')).toBe(true);
    expect(readPage('workspace.md')).toContain('`gemstone.workspace.helpText`');
  });

  // VS Code hides a step's page when the editor is narrow; the link keeps it reachable.
  it('links every step to its own page, readable at any width, and says widening the window shows it', () => {
    for (const step of steps) {
      const page = path.basename(step.media.markdown, '.md');
      const link = `command:gemstone.openWalkthroughPage?${encodeURIComponent(JSON.stringify(page))}`;
      expect(step.description, step.id).toContain(`[open this step's page](${link})`);
      expect(step.description, step.id).toContain('Widen the window');
    }
  });

  it('links only to steps that exist, from step text and pages alike', () => {
    const ids = new Set(steps.map((s) => s.id));
    const texts = [
      ...steps.map((s) => s.description),
      ...steps.map((s) => readPage(path.basename(s.media.markdown))),
    ];
    const linked = texts.flatMap((t) =>
      [...t.matchAll(/command:gemstone\.openWalkthrough\?([^)\s]+)/g)].map((m) =>
        JSON.parse(decodeURIComponent(m[1])),
      ),
    );
    expect(linked).toContain('connect');
    for (const step of linked) expect(ids.has(step), String(step)).toBe(true);
  });

  // A narrow window shows a page in Jasper's own panel, which runs only the commands it allows.
  it('links pages only to commands that still work when the page opens on its own', () => {
    const pageCommands = steps.flatMap((s) =>
      [...readPage(path.basename(s.media.markdown)).matchAll(/\(command:([\w.]+)/g)].map(
        (m) => m[1],
      ),
    );
    expect(pageCommands).toContain('gemstone.installServerSupport');
    for (const command of pageCommands) expect(PAGE_LINK_COMMANDS, command).toContain(command);
  });

  // Opened beside the walkthrough, the workspace and its next step are on screen together.
  it('opens the workspace beside the walkthrough rather than over it', () => {
    expect(steps.find((s) => s.id === 'openWorkspace')?.description).toContain(
      '[Open Workspace](command:toSide:gemstone.openWorkspace)',
    );
  });

  // Run directly from the walkthrough, Display It and Inspect It find no text editor.
  it('runs Display It and Inspect It on the workspace sample, not on the walkthrough', () => {
    const link = (command: string) =>
      `command:gemstone.runWorkspaceSample?${encodeURIComponent(JSON.stringify(command))}`;
    expect(steps.find((s) => s.id === 'displayIt')?.description).toContain(
      `[Display It](${link('gemstone.displayIt')})`,
    );
    expect(steps.find((s) => s.id === 'inspectIt')?.description).toContain(
      `[Inspect It](${link('gemstone.inspectIt')})`,
    );
    expect(
      steps.some((s) => /\(command:gemstone\.(displayIt|inspectIt)\)/.test(s.description)),
    ).toBe(false);
  });

  it('explains VS Code before the Smalltalk map, and links it from the first step', () => {
    const index = (id: string) => steps.findIndex((s) => s.id === id);
    expect(index('vscodeBasics')).toBeGreaterThan(index('setup'));
    expect(index('vscodeBasics')).toBeLessThan(index('smalltalkers'));
    const link = 'command:gemstone.openWalkthrough?%22vscodeBasics%22';
    expect(steps[index('setup')].description).toContain(link);
    expect(readPage('smalltalkers.md')).toContain(link);
  });
});
