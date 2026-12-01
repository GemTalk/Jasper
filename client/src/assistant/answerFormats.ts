import type { ClassNameEntry } from '../queries/getAllClassNames';
import type { MethodSearchResult } from '../queries/methodSearch';
import { MethodNote, methodNoteKey } from './queries/startingPoints';
import type { FoundStep } from './queries/trail';
import { ClassChain, hierarchyTree } from './queries/hierarchy';

/** What one of the Jasper Assistant's list tools found, kept so it can be shown again another way. */
export type AnswerData =
  | {
      kind: 'methods';
      title: string;
      methods: readonly MethodSearchResult[];
      highlight?: readonly string[];
      notes?: ReadonlyMap<string, MethodNote>;
    }
  | {
      kind: 'classes';
      title: string;
      classes: readonly ClassNameEntry[];
      methods?: readonly MethodSearchResult[];
      notes?: ReadonlyMap<string, MethodNote>;
      /** Their superclasses, when the answer is a hierarchy: shown from Object down. */
      chains?: readonly ClassChain[];
    }
  | { kind: 'trail'; title: string; steps: readonly FoundStep[] }
  | { kind: 'table'; title: string; columns: readonly string[]; rows: readonly TableRow[] };

/** A row of a table, and the class or method it opens, when it stands for one. */
export interface TableRow {
  cells: readonly string[];
  opens?: { kind: 'class'; entry: ClassNameEntry } | { kind: 'method'; method: MethodSearchResult };
}

export type AnswerFormat = 'list' | 'byClass' | 'hierarchy' | 'trail' | 'table' | 'text';

export const FORMAT_LABELS: Record<AnswerFormat, string> = {
  list: 'List',
  byClass: 'By Class',
  hierarchy: 'By Hierarchy',
  trail: 'Steps',
  table: 'Table',
  text: 'Text in Chat',
};

const ALL_FORMATS = Object.keys(FORMAT_LABELS) as AnswerFormat[];

/** The chat tells kinds of answer apart by tool, before it has the data: see answerKind. */
export type AnswerKind =
  'methods' | 'classes' | 'classesWithMethods' | 'hierarchy' | 'trail' | 'table';

export function answerKind(data: AnswerData): AnswerKind {
  if (data.kind === 'classes') {
    if (data.chains) return 'hierarchy';
    return data.methods ? 'classesWithMethods' : 'classes';
  }
  return data.kind;
}

/** For each kind of answer, the formats offered as buttons, the first shown at once; every other
 *  format is under More…, since the user may want one that does not fit. */
export const SUGGESTED_FORMATS: Record<AnswerKind, AnswerFormat[]> = {
  methods: ['list', 'byClass', 'hierarchy', 'text'],
  classes: ['list', 'hierarchy', 'text'],
  classesWithMethods: ['byClass', 'hierarchy', 'list', 'text'],
  hierarchy: ['hierarchy', 'list', 'text'],
  trail: ['trail', 'list', 'byClass', 'text'],
  table: ['table', 'text'],
};

export function defaultFormat(data: AnswerData): AnswerFormat {
  return SUGGESTED_FORMATS[answerKind(data)][0];
}

/** The buttons for each kind of answer, as the chat draws them. */
export function formatMenu(): Record<
  AnswerKind,
  { suggested: { id: AnswerFormat; label: string }[]; more: { id: AnswerFormat; label: string }[] }
> {
  const entry = (id: AnswerFormat) => ({ id, label: FORMAT_LABELS[id] });
  const menu = {} as ReturnType<typeof formatMenu>;
  for (const kind of Object.keys(SUGGESTED_FORMATS) as AnswerKind[]) {
    const suggested = SUGGESTED_FORMATS[kind];
    menu[kind] = {
      suggested: suggested.map(entry),
      more: ALL_FORMATS.filter((f) => !suggested.includes(f)).map(entry),
    };
  }
  return menu;
}

/** Whether Jasper cannot show `data` as `format` from what it has, and the assistant must: steps
 *  or classes with their methods, from classes found without them, or a list from a table whose
 *  rows open nothing. */
export function needsAssistant(data: AnswerData, format: AnswerFormat): boolean {
  const wantsMethods = format === 'trail' || format === 'byClass';
  if (data.kind === 'table') {
    if (format === 'table' || format === 'text') return false;
    return wantsMethods
      ? answerMethods(data).methods.length === 0
      : answerClasses(data).length === 0;
  }
  return data.kind === 'classes' && !data.methods && wantsMethods;
}

const HOW_TO_SHOW: Partial<Record<AnswerFormat, string>> = {
  trail:
    'as a trail with show_trail_in_search: the methods of these classes a reader should read to ' +
    'answer the question it came from, in a sensible order, each with a note',
  byClass:
    'with each class followed by its methods that answer the question it came from, using ' +
    'show_methods_in_search',
};

/** What the assistant is told, in front of the user's request, to show `data` as `format`. */
export function showAsContext(data: AnswerData, format: AnswerFormat): string {
  const classes = answerClasses(data).map((c) => c.className);
  const names =
    classes.length === 0 && data.kind === 'table'
      ? data.rows.map((r) => r.cells[0] ?? '')
      : classes;
  const listed =
    names.slice(0, 100).join(', ') + (names.length > 100 ? `, and ${names.length - 100} more` : '');
  return (
    `The user wants your answer "${data.title}" (${listed}) shown again ` +
    `${HOW_TO_SHOW[format] ?? `as ${FORMAT_LABELS[format]}`}. It does not fit that format well, ` +
    'so do your best, and say in one sentence what you chose to show.'
  );
}

/** The answer's methods, in its order, each step's note as a method note. */
export function answerMethods(data: AnswerData): {
  methods: readonly MethodSearchResult[];
  notes?: ReadonlyMap<string, MethodNote>;
} {
  if (data.kind === 'table') {
    return {
      methods: data.rows.flatMap((r) => (r.opens?.kind === 'method' ? [r.opens.method] : [])),
    };
  }
  if (data.kind === 'trail') {
    const notes = new Map<string, MethodNote>();
    for (const s of data.steps) {
      const m = s.method;
      notes.set(methodNoteKey(m.className, m.isMeta, m.selector), { text: s.note, tip: s.note });
    }
    return { methods: data.steps.map((s) => s.method), notes };
  }
  return { methods: data.methods ?? [], notes: data.notes };
}

/** The answer's classes; for methods, the classes they are in, in the order first met. */
export function answerClasses(data: AnswerData): ClassNameEntry[] {
  if (data.kind === 'classes') return [...data.classes];
  const seen = new Map<string, ClassNameEntry>();
  const add = (c: ClassNameEntry) => {
    const key = `${c.dictName}\t${c.className}`;
    if (!seen.has(key)) seen.set(key, c);
  };
  if (data.kind === 'table') {
    for (const r of data.rows) {
      if (r.opens?.kind === 'class') add(r.opens.entry);
      // dictIndex 0: not known here, so the class is found by its dictionary's name.
      if (r.opens?.kind === 'method') add(classOf(r.opens.method));
    }
    return [...seen.values()];
  }
  for (const m of answerMethods(data).methods) add(classOf(m));
  return [...seen.values()];
}

function classOf(m: MethodSearchResult): ClassNameEntry {
  return { dictIndex: 0, dictName: m.dictName, className: m.className };
}

/** The answer as a table: its own, or one made from its methods or classes, a row each. */
export function answerTable(data: AnswerData): { columns: string[]; rows: TableRow[] } {
  if (data.kind === 'table') return { columns: [...data.columns], rows: [...data.rows] };
  if (data.kind === 'trail') {
    return {
      columns: ['Step', 'Method', 'Note'],
      rows: data.steps.map((s, i) => ({
        cells: [String(i + 1), plainMethodName(s.method), s.note],
        opens: { kind: 'method', method: s.method },
      })),
    };
  }
  const { methods, notes } = answerMethods(data);
  if (methods.length > 0) {
    const noted = methods.map((m) => notes?.get(methodNoteKey(m.className, m.isMeta, m.selector)));
    const withNotes = noted.some((n) => n);
    return {
      columns: ['Class', 'Selector', 'Category', 'Dictionary', ...(withNotes ? ['Note'] : [])],
      rows: methods.map((m, i) => ({
        cells: [
          `${m.className}${m.isMeta ? ' class' : ''}`,
          m.selector,
          m.category,
          m.dictName,
          ...(withNotes ? [noted[i]?.text ?? ''] : []),
        ],
        opens: { kind: 'method', method: m },
      })),
    };
  }
  const chains = data.kind === 'classes' ? data.chains : undefined;
  const superclassOf = new Map(
    (chains ?? []).map((chain) => [chain[chain.length - 1].className, chain[chain.length - 2]]),
  );
  return {
    columns: ['Class', 'Dictionary', ...(chains ? ['Superclass'] : [])],
    rows: answerClasses(data).map((c) => ({
      cells: [
        c.className,
        c.dictName,
        ...(chains ? [superclassOf.get(c.className)?.className ?? ''] : []),
      ],
      opens: { kind: 'class', entry: c },
    })),
  };
}

/** The answer as steps to read in order: a list's methods become main steps, noted as they were. */
export function answerSteps(data: AnswerData): FoundStep[] {
  if (data.kind === 'trail') return [...data.steps];
  const { methods, notes } = answerMethods(data);
  return methods.map((m) => ({
    method: m,
    note: notes?.get(methodNoteKey(m.className, m.isMeta, m.selector))?.text ?? '',
  }));
}

function plainMethodName(m: MethodSearchResult): string {
  return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
}

function methodName(m: MethodSearchResult): string {
  return `\`${plainMethodName(m)}\``;
}

/** The most rows of a table written into the chat: a longer one is for its tab. */
export const TEXT_TABLE_ROWS = 100;

function markdownTable(columns: readonly string[], rows: readonly TableRow[]): string[] {
  const cell = (text: string) => text.replace(/\|/g, '\\|');
  const line = (cells: readonly string[]) => `| ${cells.map(cell).join(' | ')} |`;
  const shown = rows.slice(0, TEXT_TABLE_ROWS);
  return [
    line(columns),
    line(columns.map(() => '---')),
    ...shown.map((r) => line(columns.map((_, i) => r.cells[i] ?? ''))),
    ...(rows.length > shown.length ? ['', `…and ${rows.length - shown.length} more rows.`] : []),
  ];
}

function withNote(text: string, note: string | undefined): string {
  return note ? `${text} — ${note}` : text;
}

/** The answer as Markdown for the chat, with each method written so the chat makes it a link. */
export function answerText(data: AnswerData): string {
  const lines = [`**${data.title}**`, ''];
  if (data.kind === 'table') {
    lines.push(...markdownTable(data.columns, data.rows));
  } else if (data.kind === 'trail') {
    data.steps.forEach((s, i) => {
      const indent = '   '.repeat(s.depth ?? 0);
      lines.push(`${indent}${i + 1}. ${withNote(methodName(s.method), s.note)}`);
    });
  } else if (data.kind === 'classes' && data.chains) {
    for (const node of hierarchyTree(data.chains, false)) {
      const name = node.listed ? `**${node.entry.className}**` : node.entry.className;
      lines.push(`${'   '.repeat(node.depth)}- ${name}`);
    }
  } else if (data.kind === 'classes') {
    for (const c of data.classes) {
      lines.push(`- **${c.className}** (${c.dictName})`);
      for (const m of (data.methods ?? []).filter(
        (m) => m.className === c.className && m.dictName === c.dictName,
      )) {
        const note = data.notes?.get(methodNoteKey(m.className, m.isMeta, m.selector))?.text;
        lines.push(`   - ${withNote(methodName(m), note)}`);
      }
    }
  } else if (data.kind === 'methods') {
    data.methods.forEach((m, i) => {
      const note = data.notes?.get(methodNoteKey(m.className, m.isMeta, m.selector))?.text;
      lines.push(`${i + 1}. ${withNote(methodName(m), note)}`);
    });
  }
  return lines.join('\n');
}

/** The answers shown in this window, by title, so Show Answer As can show one again. The newest
 *  of two with the same title wins: its banner is the one nearest the end of the chat. */
export class AnswerStore {
  private readonly byTitle = new Map<string, AnswerData>();

  constructor(private readonly max = 100) {}

  remember(data: AnswerData): void {
    this.byTitle.delete(data.title);
    this.byTitle.set(data.title, data);
    while (this.byTitle.size > this.max) {
      this.byTitle.delete(this.byTitle.keys().next().value as string);
    }
  }

  get(title: string): AnswerData | undefined {
    return this.byTitle.get(title);
  }
}
