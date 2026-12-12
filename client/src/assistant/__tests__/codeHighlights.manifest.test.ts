import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import { SYMBOLS } from '../../symbolGuide/symbolGuide';
import { HIGHLIGHTS_CONTEXT, LINE_BACKGROUND } from '../codeHighlights';

const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../../../package.json'), 'utf8'),
) as {
  contributes: {
    colors: { id: string; defaults: Record<string, string | null> }[];
    commands: { command: string; icon?: string }[];
    menus: Record<string, { command: string; when?: string }[]>;
  };
};

const COMMANDS = [
  'gemstone.assistantHighlights.next',
  'gemstone.assistantHighlights.previous',
  'gemstone.assistantHighlights.clear',
];

describe("the assistant's highlights in package.json", () => {
  it('contribute every colour the highlights draw in, for light, dark and both high-contrast themes', () => {
    const used = [
      SYMBOLS.assistantHighlight.color,
      SYMBOLS.assistantHighlightedTab.color,
      LINE_BACKGROUND,
    ];

    const contributed = used.map((id) => pkg.contributes.colors.find((c) => c.id === id));

    expect(contributed.map((c) => c?.id)).toEqual(used);
    for (const c of contributed) {
      expect(Object.keys(c!.defaults).sort()).toEqual([
        'dark',
        'highContrast',
        'highContrastLight',
        'light',
      ]);
    }
  });

  it('put Next, Previous and Clear in the title bar of an editor with highlights, and only there', () => {
    const titleBar = pkg.contributes.menus['editor/title'].filter((m) =>
      COMMANDS.includes(m.command),
    );
    const palette = pkg.contributes.menus.commandPalette.filter((m) =>
      COMMANDS.includes(m.command),
    );

    expect(titleBar.map((m) => m.command).sort()).toEqual([...COMMANDS].sort());
    expect([...titleBar, ...palette].every((m) => m.when === HIGHLIGHTS_CONTEXT)).toBe(true);
    expect(palette).toHaveLength(COMMANDS.length);
    expect(
      COMMANDS.every((id) => pkg.contributes.commands.some((c) => c.command === id && c.icon)),
    ).toBe(true);
  });
});
