import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { firstSentence, plainText } from '../omniSearch/providers/settingsProvider';

const pkgPath = path.resolve(__dirname, '..', '..', '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));

const commands: { command: string; title: string; category?: string }[] = pkg.contributes.commands;
// The manifest declares configuration as a list of sections.
const sections: { properties: Record<string, Record<string, string>> }[] = Array.isArray(
  pkg.contributes.configuration,
)
  ? pkg.contributes.configuration
  : [pkg.contributes.configuration];
const rootPath = sections
  .map((s) => s.properties?.['gemstone.rootPath'])
  .find((p): p is Record<string, string> => p !== undefined)!;

// The Settings editor renders a string setting as a text box and offers no
// folder picker, so the only way to a dialog from there is a command link in
// the description — the same shape the server-support setting already uses.
describe('choosing the GemStone folder from Settings', () => {
  it('links a command that exists', () => {
    const link = /\(command:([\w.]+)\)/.exec(rootPath.markdownDescription ?? '');
    expect(link).not.toBeNull();
    expect(commands.map((c) => c.command)).toContain(link![1]);
  });

  it('keeps the plain description too, for editors that show no markdown', () => {
    expect(rootPath.description).toBeDefined();
  });

  // A user connecting to a remote stone set this to a folder on the server.
  it('says the folder is on this computer, not on the server', () => {
    for (const text of [rootPath.description, rootPath.markdownDescription]) {
      expect(text).toMatch(/this computer/);
      expect(text).toMatch(/not .*server/);
    }
  });

  // Omni Search's row shows only the first sentence of what the Settings page shows.
  it('says so, and that on Windows it is not inside WSL, in the first sentence an Omni Search row shows', () => {
    const row = firstSentence(plainText(rootPath.markdownDescription));
    expect(row).toMatch(/this computer.*not on the server.*on Windows not inside WSL/);
  });

  it('says what an empty setting means', () => {
    for (const text of [rootPath.description, rootPath.markdownDescription]) {
      expect(text).toMatch(/empty\b.*~\/Documents\/GemStone/);
    }
  });

  it('says on Windows the login files need a Windows folder', () => {
    expect(rootPath.markdownDescription).toMatch(/Windows folder/);
  });
});
