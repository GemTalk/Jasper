import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { __configUpdates, __resetConfig, __setConfig } from '../__mocks__/vscode';
import {
  buildUnreadablePromptDeps,
  promptAboutUnreadableDesktopConfig,
  reportClaudeDesktopRegistration,
  UnreadablePromptDeps,
  __test,
} from '../claudeDesktopUnreadablePrompt';

const CONFIG = '/home/u/.config/Claude/claude_desktop_config.json';

function makeDeps(
  overrides: {
    choice?: string;
    warningOn?: boolean;
    replaceThrows?: Error;
    openRejects?: Error;
    turnOffRejects?: Error;
    fixedMeanwhile?: boolean;
  } = {},
) {
  const setting = { warningOn: overrides.warningOn ?? true };
  const deps = {
    configPath: CONFIG,
    problem: 'Expected double-quoted property name in JSON at position 32 (line 1 column 33)',
    isWarningOn: () => setting.warningOn,
    turnWarningOff: vi.fn(async () => {
      if (overrides.turnOffRejects) throw overrides.turnOffRejects;
      setting.warningOn = false;
    }),
    showWarningMessage: vi.fn(async () => overrides.choice),
    showInformationMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
    openFile: vi.fn(async (): Promise<unknown> => {
      if (overrides.openRejects) throw overrides.openRejects;
      return undefined;
    }),
    replaceFile: vi.fn((): { keptPath?: string } => {
      if (overrides.replaceThrows) throw overrides.replaceThrows;
      return overrides.fixedMeanwhile ? {} : { keptPath: `${CONFIG}.unreadable-2026-12-21` };
    }),
  } satisfies UnreadablePromptDeps;
  return { deps, setting };
}

describe('the warning about a Claude Desktop settings file Jasper left alone', () => {
  it('tells a Claude Desktop user to open and fix the file, and anyone else to replace it', async () => {
    const { deps } = makeDeps();

    await promptAboutUnreadableDesktopConfig(deps);

    const [message, ...buttons] = deps.showWarningMessage.mock.calls[0] as unknown as string[];
    expect(message).toMatch(/If you use Claude Desktop, click Open File/);
    expect(message).toMatch(/then reload the window \(Developer: Reload Window\)/);
    expect(message).toMatch(/If you don't use Claude Desktop, click Replace It/);
    expect(buttons).toEqual([__test.OPEN_FILE, __test.REPLACE_IT, __test.DONT_WARN_AGAIN]);
  });

  it('names the problem Jasper found in the file, rather than guessing at it', async () => {
    const { deps } = makeDeps();

    await promptAboutUnreadableDesktopConfig(deps);

    const [message] = deps.showWarningMessage.mock.calls[0] as unknown as string[];
    expect(message).toContain('line 1 column 33');
  });

  it('is shown on every start while the file still cannot be read', async () => {
    const { deps } = makeDeps();

    await promptAboutUnreadableDesktopConfig(deps);
    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.showWarningMessage).toHaveBeenCalledTimes(2);
  });

  it('is not shown once the user has turned the warning off', async () => {
    const { deps } = makeDeps({ warningOn: false });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.showWarningMessage).not.toHaveBeenCalled();
  });

  it("turns the warning off for good when the user picks Don't Warn Again, and names the setting that turns it back on", async () => {
    const { deps } = makeDeps({ choice: __test.DONT_WARN_AGAIN });

    await promptAboutUnreadableDesktopConfig(deps);
    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.turnWarningOff).toHaveBeenCalledTimes(1);
    expect(deps.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(deps.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining(__test.SETTING),
    );
    expect(deps.replaceFile).not.toHaveBeenCalled();
  });

  it("tells the user when Don't Warn Again couldn't turn the warning off, rather than failing silently", async () => {
    const { deps } = makeDeps({
      choice: __test.DONT_WARN_AGAIN,
      turnOffRejects: new Error('Unable to write into user settings'),
    });

    await expect(promptAboutUnreadableDesktopConfig(deps)).resolves.toBeUndefined();

    expect(deps.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Unable to write into user settings'),
    );
    expect(deps.showInformationMessage).not.toHaveBeenCalled();
  });

  it('opens the file when the user picks Open File, and changes nothing', async () => {
    const { deps } = makeDeps({ choice: __test.OPEN_FILE });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.openFile).toHaveBeenCalledWith(CONFIG);
    expect(deps.replaceFile).not.toHaveBeenCalled();
  });

  it('replaces the file when the user picks Replace It, and says where the old one was kept', async () => {
    const { deps } = makeDeps({ choice: __test.REPLACE_IT });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.replaceFile).toHaveBeenCalledTimes(1);
    expect(deps.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining(`${CONFIG}.unreadable-2026-12-21`),
    );
  });

  it("says why when the file can't be opened, such as one Jasper isn't allowed to read", async () => {
    const { deps } = makeDeps({
      choice: __test.OPEN_FILE,
      openRejects: new Error('EACCES: permission denied'),
    });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('EACCES: permission denied'),
    );
  });

  it('says nothing was replaced when the file was fixed after the warning appeared', async () => {
    const { deps } = makeDeps({ choice: __test.REPLACE_IT, fixedMeanwhile: true });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.showInformationMessage).toHaveBeenCalledWith(
      expect.stringMatching(/can be read now.*replaced nothing/),
    );
  });

  it('says why when the file could not be replaced', async () => {
    const { deps } = makeDeps({
      choice: __test.REPLACE_IT,
      replaceThrows: new Error('EACCES: permission denied'),
    });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('EACCES: permission denied'),
    );
  });

  it('changes nothing when the warning is dismissed', async () => {
    const { deps } = makeDeps({ choice: undefined });

    await promptAboutUnreadableDesktopConfig(deps);

    expect(deps.openFile).not.toHaveBeenCalled();
    expect(deps.replaceFile).not.toHaveBeenCalled();
    expect(deps.turnWarningOff).not.toHaveBeenCalled();
  });
});

describe('the warning in VS Code', () => {
  beforeEach(() => {
    __resetConfig();
    __configUpdates.length = 0;
  });

  it('is on unless the user has turned it off', () => {
    expect(buildUnreadablePromptDeps(CONFIG, 'p', '/ext', '/sock').isWarningOn()).toBe(true);

    __setConfig('jasper.mcp', 'warnWhenClaudeDesktopConfigUnreadable', false);

    expect(buildUnreadablePromptDeps(CONFIG, 'p', '/ext', '/sock').isWarningOn()).toBe(false);
  });

  it("turns off in the user's own settings, so it stays off in every workspace", async () => {
    await buildUnreadablePromptDeps(CONFIG, 'p', '/ext', '/sock').turnWarningOff();

    expect(__configUpdates).toContainEqual({
      section: 'jasper.mcp',
      key: 'warnWhenClaudeDesktopConfigUnreadable',
      value: false,
      target: vscode.ConfigurationTarget.Global,
    });
  });

  it('opens the settings file in an editor', async () => {
    await buildUnreadablePromptDeps(CONFIG, 'p', '/ext', '/sock').openFile(CONFIG);

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(CONFIG);
    expect(vscode.window.showTextDocument).toHaveBeenCalled();
  });

  it('is a setting VS Code knows, on by default, under the name the code reads', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf-8'),
    ) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown }> }[] };
    };
    const declared = pkg.contributes.configuration.find((c) => __test.SETTING in c.properties);

    expect(declared?.properties[__test.SETTING].default).toBe(true);
  });
});

describe('what Jasper does after trying to register with Claude Desktop', () => {
  function report(result: Parameters<typeof reportClaudeDesktopRegistration>[0]) {
    const deps = { log: vi.fn(), warnUnreadable: vi.fn() };
    reportClaudeDesktopRegistration(result, deps);
    return deps;
  }

  it('logs the problem and warns when the settings file could not be read', () => {
    const deps = report({
      path: CONFIG,
      updated: false,
      skipped: 'unreadable',
      problem: 'bad JSON',
    });

    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('bad JSON'));
    expect(deps.warnUnreadable).toHaveBeenCalledWith('bad JSON');
  });

  it("only logs, without a warning, when Claude Desktop isn't installed", () => {
    const deps = report({ path: CONFIG, updated: false, skipped: 'not-installed' });

    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("doesn't exist"));
    expect(deps.warnUnreadable).not.toHaveBeenCalled();
  });

  it('logs whether the file was updated or already right', () => {
    expect(report({ path: CONFIG, updated: true }).log).toHaveBeenCalledWith(
      expect.stringContaining('(updated)'),
    );
    expect(report({ path: CONFIG, updated: false }).log).toHaveBeenCalledWith(
      expect.stringContaining('(unchanged)'),
    );
  });
});
