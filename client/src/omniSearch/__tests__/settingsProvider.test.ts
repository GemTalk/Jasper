import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { OMNI_DEFAULTS } from '../omniConfig';
import { createOmniEngine, providersInScope } from '../omniEngine';
import { OmniConfig } from '../omniTypes';
import {
  createSettingsProvider,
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

  it('lists every one of Jasper’s real settings for a search on gemstone or jasper', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as unknown;
    const all = settingsFromManifest(pkg);
    const everything = { maxResultsPerCategory: 1000 };
    expect(searchIn(all, 'gemstone', everything)).toHaveLength(all.length);
    expect(searchIn(all, 'jasper', everything)).toHaveLength(all.length);
    expect(searchIn(all, 'GemStone', { ...everything, caseSensitive: true })).toHaveLength(
      all.length,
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

  it('needs every word of a several-word search, in any order', () => {
    expect(search('stone wait')).toEqual(['gemstone.loginTimeout']);
    expect(search('seconds preview')).toEqual([]);
  });

  it('finds a setting by its Settings-page title', () => {
    expect(search('Library Path')).toEqual(['gemstone.gciLibraryPath']);
  });

  it('finds a setting whose letters are scattered through its name, under Fuzzy only', () => {
    const list = [setting('gemstone.tabIndexMemo')];
    expect(searchIn(list, 'timeo')).toEqual(['gemstone.tabIndexMemo']);
    expect(searchIn(list, 'timeo', { matchMode: 'substring' })).toEqual([]);
  });

  it('matches the choices a setting offers', () => {
    expect(search('contiguous')).toEqual(['gemstone.omniSearch.matchMode']);
  });

  it('under Prefix, matches the start of any part of the key, not only the whole key', () => {
    expect(search('match', { matchMode: 'prefix' })).toEqual(['gemstone.omniSearch.matchMode']);
    expect(search('ode', { matchMode: 'prefix' })).toEqual([]);
  });

  it('under Prefix, matches the start of a description word, not its middle', () => {
    expect(search('wai', { matchMode: 'prefix' })).toEqual(['gemstone.loginTimeout']);
    expect(search('ait', { matchMode: 'prefix' })).toEqual([]);
  });

  it('respects case-sensitive matching', () => {
    expect(search('seconds', { caseSensitive: true, matchMode: 'substring' })).toEqual([]);
    expect(search('seconds', { caseSensitive: false, matchMode: 'substring' })).toEqual([
      'gemstone.loginTimeout',
    ]);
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

  it('falls back to the manifest default when VS Code reports nothing', () => {
    const d = settingDetails(matchMode, undefined);
    expect([d.value, d.source]).toEqual(['"fuzzy"', 'Default']);
  });
});
