import { GUIDE_INTRO, sortedAreas } from './symbolGuide';
import { describeSample } from './symbolSample';

/** The text of docs/reference/symbols.md. Pure, so the test can compare it with the checked-in file. */
export function renderSymbolGuideMarkdown(): string {
  const areas = sortedAreas();
  const lines = [
    '<!-- Generated from client/src/symbolGuide/symbolGuide.ts by `npm run generate:symbol-guide`. Edit that file, not this one. -->',
    '',
    "# What Jasper's symbols mean",
    '',
    ...GUIDE_INTRO.flatMap((p) => [p, '']),
    areas.map((a) => `[${a.title}](#${a.id})`).join(' · '),
  ];
  for (const area of areas) {
    lines.push(
      '',
      `<a id="${area.id}"></a>`,
      '',
      `## ${area.title}`,
      '',
      '| You see | It means |',
      '|---|---|',
    );
    for (const e of area.entries) lines.push(`| ${cell(describeSample(e))} | ${cell(e.meaning)} |`);
  }
  return lines.join('\n') + '\n';
}

/** Escapes a backslash first, so one already before a `|` can't cancel that pipe's escape. */
function cell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}
