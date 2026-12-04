import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

interface Command {
  command: string;
  title: string;
  category?: string;
}

interface MenuItem {
  command: string;
  when?: string;
}

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'package.json'), 'utf-8'),
);
const commands: Command[] = pkg.contributes.commands;
const commandPalette: MenuItem[] = pkg.contributes.menus.commandPalette;

/**
 * Whether the palette shows `command` while `gemstone.inspector.preferred` is
 * `preferred`. Understands only the `config.gemstone.inspector.preferred ==` /
 * `!=` clauses these entries use, and throws on anything else rather than guess.
 */
function offeredWhile(command: string, preferred: string): boolean {
  const when = commandPalette.find((m) => m.command === command)?.when;
  if (when === undefined) return true;
  if (when === 'false') return false;
  const clause = /^config\.gemstone\.inspector\.preferred (==|!=) '(\w+)'$/.exec(when);
  if (!clause) throw new Error(`unexpected when clause for ${command}: ${when}`);
  return clause[1] === '==' ? preferred === clause[2] : preferred !== clause[2];
}

const SWITCHES = [
  'gemstone.switchInspector',
  'gemstone.switchToEnhancedInspector',
  'gemstone.switchToBasicInspector',
];

const titleOf = (command: string) => commands.find((c) => c.command === command)?.title;

describe('switching Inspector from the Command Palette', () => {
  it('offers only the switch to the Enhanced Inspector while Inspect It opens the basic one', () => {
    expect(SWITCHES.filter((c) => offeredWhile(c, 'basic')).map(titleOf)).toEqual([
      'Switch to Enhanced Inspector',
    ]);
  });

  it.each(['auto', 'enhanced'])(
    'offers only the switch to the basic Inspector while the setting is %s',
    (preferred) => {
      expect(SWITCHES.filter((c) => offeredWhile(c, preferred)).map(titleOf)).toEqual([
        'Switch to Basic Inspector',
      ]);
    },
  );

  it('files both switches under GemStone', () => {
    const categories = SWITCHES.slice(1).map(
      (c) => commands.find((cmd) => cmd.command === c)?.category,
    );

    expect(categories).toEqual(['GemStone', 'GemStone']);
  });
});
