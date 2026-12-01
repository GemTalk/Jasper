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
  | { kind: 'trail'; title: string; steps: readonly FoundStep[] };

export type AnswerFormat = 'list' | 'byClass' | 'hierarchy' | 'trail' | 'text';

export const FORMAT_LABELS: Record<AnswerFormat, string> = {
  list: 'List',
  byClass: 'By Class',
  hierarchy: 'By Hierarchy',
  trail: 'Steps',
  text: 'Text in Chat',
};

const ALL_FORMATS = Object.keys(FORMAT_LABELS) as AnswerFormat[];

/** The chat tells kinds of answer apart by tool, before it has the data: see answerKind. */
export type AnswerKind = 'methods' | 'classes' | 'classesWithMethods' | 'hierarchy' | 'trail';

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
 *  or classes with their methods, from classes found without them. */
export function needsAssistant(data: AnswerData, format: AnswerFormat): boolean {
  return data.kind === 'classes' && !data.methods && (format === 'trail' || format === 'byClass');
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
  const names =
    data.kind === 'classes'
      ? data.classes.map((c) => c.className)
      : answerClasses(data).map((c) => c.className);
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
  for (const m of answerMethods(data).methods) {
    const key = `${m.dictName}\t${m.className}`;
    // dictIndex 0: not known here, so the class is found by its dictionary's name.
    if (!seen.has(key))
      seen.set(key, { dictIndex: 0, dictName: m.dictName, className: m.className });
  }
  return [...seen.values()];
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

function methodName(m: MethodSearchResult): string {
  return `\`${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}\``;
}

function withNote(text: string, note: string | undefined): string {
  return note ? `${text} — ${note}` : text;
}

/** The answer as Markdown for the chat, with each method written so the chat makes it a link. */
export function answerText(data: AnswerData): string {
  const lines = [`**${data.title}**`, ''];
  if (data.kind === 'trail') {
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
  } else {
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
