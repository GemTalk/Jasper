import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { OMNI_DEFAULTS } from '../omniConfig';
import { createOmniEngine, providersInScope } from '../omniEngine';
import { OmniConfig } from '../omniTypes';
import {
  createSettingsProvider,
  firstSentence,
  plainText,
  settingDetails,
  SettingEntry,
  settingsFromManifest,
  settingTitle,
} from '../providers/settingsProvider';

const MANIFEST = {
  contributes: {
    configuration: [
      {
        title: 'GemStone Search',
        properties: {
          'gemstone.omniSearch.previewPane': {
            type: 'boolean',
            default: true,
            markdownDescription: 'Show the **source preview** beside the results.',
          },
          'gemstone.omniSearch.matchMode': {
            type: 'string',
            default: 'fuzzy',
            enum: ['fuzzy', 'substring', 'prefix'],
            enumDescriptions: ['Letters in order.', 'One contiguous run.', 'The start only.'],
            description: 'How a search term matches a name.',
          },
        },
      },
      {
        title: 'GemStone',
        properties: {
          'gemstone.loginTimeout': {
            type: 'number',
            default: 30,
            description: 'Seconds to wait for a stone to answer before giving up.',
          },
          'gemstone.gciLibraryPath': {
            type: 'string',
            default: '',
            description: 'Folder holding the GCI library used to log in.',
          },
        },
      },
    ],
  },
};

const entries = settingsFromManifest(MANIFEST);
const cfg = (over: Partial<OmniConfig> = {}): OmniConfig => ({ ...OMNI_DEFAULTS, ...over });
const searchIn = (list: SettingEntry[], term: string, over: Partial<OmniConfig> = {}): string[] =>
  (
    createSettingsProvider(() => list).search(term, cfg(over), { isCancelled: false }) as {
      label: string;
    }[]
  ).map((r) => r.label);
const search = (term: string, over: Partial<OmniConfig> = {}): string[] =>
  searchIn(entries, term, over);
const setting = (key: string, description = ''): SettingEntry => ({
  key,
  title: settingTitle(key),
  section: 'GemStone',
  description,
  rawDescription: description,
  defaultValue: undefined,
});

describe('reading settings from the manifest', () => {
  it('lists every contributed setting with its section and Settings-page title', () => {
    expect(entries.map((e) => [e.key, e.section, e.title])).toEqual([
      ['gemstone.omniSearch.previewPane', 'GemStone Search', 'Omni Search: Preview Pane'],
      ['gemstone.omniSearch.matchMode', 'GemStone Search', 'Omni Search: Match Mode'],
      ['gemstone.loginTimeout', 'GemStone', 'Login Timeout'],
      ['gemstone.gciLibraryPath', 'GemStone', 'Gci Library Path'],
    ]);
  });

  it('matches against the words a reader sees, not the markdown punctuation', () => {
    expect(entries[0].description).toBe('Show the source preview beside the results.');
    expect(plainText('See `#gemstone.loginTimeout#` and [the docs](https://x).')).toBe(
      'See gemstone.loginTimeout and the docs.',
    );
  });

  it('lists every setting in Jasper’s real manifest, and nothing from anywhere else', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as { contributes: { configuration: Array<{ properties: Record<string, unknown> }> } };
    const declared = pkg.contributes.configuration.flatMap((s) => Object.keys(s.properties));
    expect(settingsFromManifest(pkg).map((e) => e.key)).toEqual(declared);
  });

  it('lists every one of Jasper’s real settings while the box is empty', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as unknown;
    const all = settingsFromManifest(pkg);
    expect(searchIn(all, '')).toHaveLength(all.length);
    expect(searchIn(all, '   ')).toHaveLength(all.length);
  });

  it('keeps underscores inside a name, removing only underscores that mark emphasis', () => {
    expect(plainText('Edit `claude_desktop_config.json` or _this_ or __that__.')).toBe(
      'Edit claude_desktop_config.json or this or that.',
    );
    expect(plainText('Edit claude_desktop_config.json, not *that*.')).toBe(
      'Edit claude_desktop_config.json, not that.',
    );
  });

  it('keeps every character inside code as it is written', () => {
    expect(plainText('In `~/.nvm/versions/node/*/bin` (`*` is every version), or `**/x_y_`.')).toBe(
      'In ~/.nvm/versions/node/*/bin (* is every version), or **/x_y_.',
    );
  });

  it('skips a malformed manifest rather than failing', () => {
    expect(settingsFromManifest(undefined)).toEqual([]);
    expect(settingsFromManifest({ contributes: {} })).toEqual([]);
  });

  it('titles a setting the way the Settings page does', () => {
    expect(settingTitle('gemstone.omniSearch.maxServerScan')).toBe('Omni Search: Max Server Scan');
    expect(settingTitle('jasper.mcp.enabled')).toBe('Mcp: Enabled');
  });
});

describe('searching settings', () => {
  it('finds a setting by a word only its description contains', () => {
    expect(search('seconds')).toEqual(['gemstone.loginTimeout']);
  });

  it('finds a setting by a name with underscores its description mentions', () => {
    const list = [setting('jasper.mcp.config', plainText('Writes `claude_desktop_config.json`.'))];
    expect(searchIn(list, 'claude_desktop_config')).toEqual(['jasper.mcp.config']);
  });

  it('lists only the settings that really say gemstone or jasper, with no word that matches them all', () => {
    const list = [
      setting('mcp.port', 'Port Jasper listens on.'),
      setting('agent.depth', 'How deep.'),
    ];
    expect(searchIn(list, 'jasper')).toEqual(['mcp.port']);
    expect(searchIn(list, 'jas')).toEqual(['mcp.port']);
    expect(searchIn(list, 'gemstone')).toEqual([]);
  });

  it('never lists more settings as more of a word is typed', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as unknown;
    const all = settingsFromManifest(pkg);
    for (const word of ['jasper', 'gemstone', 'session', 'timeout', 'stone']) {
      const counts = [...word].map((_, n) => searchIn(all, word.slice(0, n + 1)).length);
      expect(counts, word).toEqual([...counts].sort((a, b) => b - a));
    }
  });

  it('lets a piece of gemstone or jasper still narrow a several-word search', () => {
    const list = [
      setting('gemstone.a', 'One stone per session.'),
      setting('gemstone.b', 'Shared by every session.'),
    ];
    expect(searchIn(list, 'per session')).toEqual(['gemstone.a']);
  });

  it('needs every word of a several-word search, in any order', () => {
    expect(search('stone wait')).toEqual(['gemstone.loginTimeout']);
    expect(search('seconds preview')).toEqual([]);
  });

  it('finds a setting by its Settings-page title', () => {
    expect(search('Library Path')).toEqual(['gemstone.gciLibraryPath']);
  });

  it('matches plain substrings whatever the Match Mode, never scattered letters', () => {
    const list = [setting('gemstone.tabIndexMemo')];
    for (const matchMode of ['fuzzy', 'substring', 'prefix'] as const) {
      expect(searchIn(list, 'timeo', { matchMode })).toEqual([]);
      expect(searchIn(list, 'dexme', { matchMode })).toEqual(['gemstone.tabIndexMemo']);
    }
  });

  it('matches the descriptions of the choices a setting offers', () => {
    expect(search('contiguous')).toEqual(['gemstone.omniSearch.matchMode']);
  });

  it('matches a choice by its value when the choices have no descriptions', () => {
    const list = settingsFromManifest({
      contributes: {
        configuration: {
          properties: {
            'gemstone.sessionMode': {
              type: 'string',
              enum: ['single', 'multiple'],
              description: 'How many sessions may be open.',
            },
          },
        },
      },
    });
    expect(searchIn(list, 'multiple')).toEqual(['gemstone.sessionMode']);
  });

  it('respects case-sensitive matching', () => {
    expect(search('seconds', { caseSensitive: true, matchMode: 'substring' })).toEqual([]);
    expect(search('seconds', { caseSensitive: false, matchMode: 'substring' })).toEqual([
      'gemstone.loginTimeout',
    ]);
  });

  it('highlights every searched word found in the key, joining words that touch', () => {
    const [row] = createSettingsProvider(() => entries).search('login time', cfg(), {
      isCancelled: false,
    }) as { ranges: Array<[number, number]> }[];
    expect(row.ranges).toEqual([[9, 18]]);
  });

  it('highlights where a name match sits in the key', () => {
    const [row] = createSettingsProvider(() => entries).search('timeout', cfg(), {
      isCancelled: false,
    }) as { ranges: Array<[number, number]> }[];
    expect(row.ranges).toEqual([[14, 21]]);
  });

  it('lists matches strictly A–Z, however well each matched', async () => {
    const list = [
      setting('gemstone.zz'),
      setting('gemstone.aaaaaaaaaaaaLong'),
      setting('gemstone.mm'),
      setting('agent.port', 'Which port gemstone listens on.'),
    ];
    const engine = createOmniEngine({
      providers: [createSettingsProvider(() => list)],
      config: cfg(),
    });
    await engine.setScope('settings');
    const view = await engine.search('gemstone');
    expect(view?.rows.map((r) => r.label)).toEqual([
      'agent.port',
      'gemstone.aaaaaaaaaaaaLong',
      'gemstone.mm',
      'gemstone.zz',
    ]);
  });

  it('lists every setting for an empty box on its tab, while other tabs still show nothing', async () => {
    const list = [setting('gemstone.b'), setting('gemstone.a')];
    const engine = createOmniEngine({
      providers: [createSettingsProvider(() => list)],
      config: cfg(),
    });
    expect((await engine.search(''))?.rows).toEqual([]);
    const view = await engine.setScope('settings');
    expect(view?.rows.map((r) => r.label)).toEqual(['gemstone.a', 'gemstone.b']);
  });

  it('lists all of Jasper’s settings at the default results cap, with no Load more', async () => {
    const all = settingsFromManifest(
      JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8')),
    );
    expect(all.length).toBeGreaterThan(OMNI_DEFAULTS.maxResultsPerCategory);
    const engine = createOmniEngine({
      providers: [createSettingsProvider(() => all)],
      config: cfg(),
    });
    const view = await engine.setScope('settings');
    expect(view?.rows).toHaveLength(all.length);
    expect(view?.hasMore).toBe(false);
  });

  it('never runs in a plain All search, only from its own tab', () => {
    const provider = createSettingsProvider(() => entries);
    expect(providersInScope([provider], null)).toEqual([]);
    expect(providersInScope([provider], 'settings')).toEqual([provider]);
  });

  it('opens the Settings page on the one setting a row stands for', () => {
    const [row] = createSettingsProvider(() => entries).search('seconds', cfg(), {
      isCancelled: false,
    }) as { action: unknown }[];
    expect(row.action).toEqual({ kind: 'openSetting', key: 'gemstone.loginTimeout' });
  });
});

describe('the one-line description on a setting row', () => {
  it('stops at the end of the first sentence', () => {
    expect(firstSentence('Seconds to wait. Zero waits forever.')).toBe('Seconds to wait.');
  });

  it('reads past e.g. and i.e. rather than stopping inside them', () => {
    expect(firstSentence('Paths to GCI libraries (e.g. 3.7.1). Keyed by version.')).toBe(
      'Paths to GCI libraries (e.g. 3.7.1).',
    );
    expect(firstSentence('The stone, i.e. the database. More.')).toBe(
      'The stone, i.e. the database.',
    );
  });

  it('keeps a description with no sentence end whole', () => {
    expect(firstSentence('No full stop here')).toBe('No full stop here');
  });

  it('never cuts any of Jasper’s real settings off inside an e.g. or i.e.', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as unknown;
    const cut = settingsFromManifest(pkg)
      .map((e) => firstSentence(e.description))
      .filter((line) => /\b(e\.g|i\.e)\.$/i.test(line));
    expect(cut).toEqual([]);
  });
});

describe('what the preview pane shows for a setting', () => {
  const matchMode = entries.find((e) => e.key === 'gemstone.omniSearch.matchMode') as SettingEntry;

  it('shows the default as the value when nothing sets it', () => {
    const d = settingDetails(matchMode, { defaultValue: 'fuzzy' });
    expect([d.value, d.source, d.modified]).toEqual(['"fuzzy"', 'Default', false]);
  });

  it('takes the value from the most specific place that sets it, and flags it as modified', () => {
    const d = settingDetails(matchMode, {
      defaultValue: 'fuzzy',
      globalValue: 'substring',
      workspaceValue: 'prefix',
    });
    expect([d.value, d.source, d.modified, d.defaultValue]).toEqual([
      '"prefix"',
      'Workspace',
      true,
      '"fuzzy"',
    ]);
  });

  it('lists every choice with its description and marks the current one', () => {
    const d = settingDetails(matchMode, { defaultValue: 'fuzzy', globalValue: 'substring' });
    expect(d.options).toEqual([
      { value: 'fuzzy', description: 'Letters in order.', current: false },
      { value: 'substring', description: 'One contiguous run.', current: true },
      { value: 'prefix', description: 'The start only.', current: false },
    ]);
  });

  it('takes a workspace value over the user’s, as VS Code does', () => {
    const d = settingDetails(matchMode, {
      defaultValue: 'fuzzy',
      globalValue: 'substring',
      workspaceValue: 'prefix',
    });
    expect([d.value, d.source, d.modified]).toEqual(['"prefix"', 'Workspace', true]);
  });

  it('does not call a value modified when the user set it to the default', () => {
    const d = settingDetails(matchMode, { defaultValue: 'fuzzy', globalValue: 'fuzzy' });
    expect([d.value, d.source, d.modified]).toEqual(['"fuzzy"', 'User', false]);
  });

  it('carries a deprecation notice as plain text, whichever form the manifest used', () => {
    const [plain, markdown] = settingsFromManifest({
      contributes: {
        configuration: {
          properties: {
            'gemstone.old': { deprecationMessage: 'Use gemstone.new.' },
            'gemstone.older': { markdownDeprecationMessage: 'Use `#gemstone.new#` **instead**.' },
          },
        },
      },
    });
    expect(settingDetails(plain, undefined).deprecationMessage).toBe('Use gemstone.new.');
    expect(settingDetails(markdown, undefined).deprecationMessage).toBe(
      'Use gemstone.new instead.',
    );
  });

  it('falls back to the manifest default when VS Code reports nothing', () => {
    const d = settingDetails(matchMode, undefined);
    expect([d.value, d.source]).toEqual(['"fuzzy"', 'Default']);
  });
});
