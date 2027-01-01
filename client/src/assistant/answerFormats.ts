import type { ClassNameEntry } from '../queries/getAllClassNames';
import type { MethodSearchResult } from '../queries/methodSearch';
import { MethodNote, methodNoteKey } from './queries/startingPoints';
import type { FoundStep } from './queries/trail';
import { ClassChain, hierarchyTree } from './queries/hierarchy';
import { Profile, ProfileNode, profileNodeName } from './queries/profileFromCode';
import { CallGraph, callTree } from './queries/callGraph';
import type { Sequence, SequenceFrame } from './queries/sequence';
import type { MethodCards } from './queries/methodCards';
import type { ClassDiagram, DiagramClass, DiagramLink } from './queries/classDiagram';
import {
  ChartTourStep,
  TourPlace,
  TourStep,
  Toured,
  callGraphPlaces,
  classDiagramPlaces,
  lightTour,
} from './tour';
import {
  COLOUR_BY_WORDS,
  type ColourBy,
  type Colouring,
  type MeasuredMethod,
  type MethodMeasures,
  measureKey,
  measureValue,
  measureWords,
} from './queries/methodMeasures';
import { LocatedHighlight, linesLabel } from './highlightPlaces';
import type { MarkedFrame } from '../debugger/frameMarks';
import { aClass, type InspectedObject } from './queries/objectFromCode';
import {
  holdsPhrase,
  slotPhrase,
  type ReferenceRow,
  type ReferrerGroup,
} from './queries/referrers';
import {
  Proposal,
  changeAction,
  changeName,
  changeNewSource,
  changeOpens,
  isClassChange,
} from './proposedChanges';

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
  | {
      kind: 'highlights';
      title: string;
      /** The session the source was read from, whose editors Show Answer As highlights again. */
      sessionId: number;
      method: MethodSearchResult;
      /** The source the highlights were found in, for Text in Chat. */
      source: string;
      highlights: readonly LocatedHighlight[];
    }
  | {
      kind: 'frames';
      title: string;
      /** The stop the frames are of (frameMarks.ts): Show Answer As marks them again only while
       *  the Debugger is still there. */
      sessionId: number;
      stopId: string;
      frames: readonly MarkedFrame[];
    }
  // The session the object was read from and is held in, which Show Answer As opens it in again.
  | ({ kind: 'object'; title: string; sessionId: number } & InspectedObject)
  | ({ kind: 'references'; title: string } & FoundReferences)
  | ({ kind: 'rootPath'; title: string } & FoundRootPath)
  // `measures` are read when the assistant asks for the graph coloured by `colourBy`.
  | ({ kind: 'callGraph'; title: string; subtitle?: string } & CallGraph & Toured & Colouring)
  | ({ kind: 'sequence'; title: string; subtitle?: string } & Sequence)
  // The session the cards were read from, which their clicks read more from.
  | ({ kind: 'cards'; title: string; subtitle?: string; sessionId: number } & MethodCards)
  | ({ kind: 'classDiagram'; title: string; subtitle?: string } & ClassDiagram & Toured & Colouring)
  // The session the proposal was read from, which Show Answer As applies it to.
  | ({ kind: 'changes'; sessionId: number } & Proposal)
  | ({ kind: 'profile'; title: string; subtitle?: string; code?: string } & Profile)
  | {
      kind: 'table';
      title: string;
      columns: readonly string[];
      rows: readonly TableRow[];
      /** Shown first as a chart: the assistant asked for one. */
      chart?: 'bar' | 'line' | 'timeline';
      /** What the numbers count, for a chart's subtitle. */
      subtitle?: string;
      /** How the assistant wants a chart laid out. */
      orientation?: 'vertical' | 'horizontal';
      /** The Jasper panel the table was read from, which Show Answer As can open again. */
      panel?: AnswerPanel;
    };

/** A Jasper panel an answer was read from: a method's Method History (with each version's
 *  source, in the order of the rows), the Session Configuration, filtered, or the Test Explorer,
 *  where `reveal` is the test or class to show there. */
export type AnswerPanel =
  | {
      kind: 'methodHistory';
      className: string;
      selector: string;
      isMeta: boolean;
      dictName?: string;
      sources: readonly string[];
    }
  | { kind: 'configuration'; filter?: string }
  | { kind: 'testExplorer'; reveal: { dictName: string; className: string; selector?: string } };

/** What points at one object: the object, and each class of referrer with its count. */
export interface FoundReferences {
  /** The session the scan ran in, where its objects are held and are inspected. */
  sessionId: number;
  target: { oop: string; className: string; printString: string };
  groups: readonly ReferrerGroup[];
  scanMillis: number;
}

/** Why one object is alive: a chain of objects from one of the repository's roots to it. */
export interface FoundRootPath {
  /** The session the scan ran in, where the steps are held and are inspected. */
  sessionId: number;
  /** The root first, the object asked about last, each with where it holds the next. */
  steps: readonly ReferenceRow[];
}

/** A path to a root this long or longer is drawn with its middle folded into one box, which a
 *  click unfolds; a shorter one would fold too little to be worth the click. */
export const ROOT_PATH_FOLD_AT = 6;

/** How many steps a folded path to a root keeps at each end. */
export const ROOT_PATH_ENDS = 2;

/** What a reference graph's box inspects: one object, or the objects of one class (by its OOP)
 *  that point at the target. */
export type InspectWhat = { oop: string } | { classOop: string; targetOop: string };

/** The most referring classes a reference graph draws; Table and Text in Chat list them all. */
export const REFERENCE_GRAPH_LIMIT = 40;

/** A row of a table, and the class or method it opens, when it stands for one. */
export interface TableRow {
  cells: readonly string[];
  opens?: { kind: 'class'; entry: ClassNameEntry } | { kind: 'method'; method: MethodSearchResult };
}

export type AnswerFormat =
  | 'list'
  | 'byClass'
  | 'hierarchy'
  | 'trail'
  | 'table'
  | 'barChart'
  | 'lineChart'
  | 'flameGraph'
  | 'timeline'
  | 'callGraph'
  | 'sequenceDiagram'
  | 'methodCards'
  | 'classDiagram'
  | 'referenceGraph'
  | 'rootPath'
  | 'changes'
  | 'highlights'
  | 'frames'
  | 'inspector'
  | 'historyPanel'
  | 'configPanel'
  | 'testPanel'
  | 'text';

export const FORMAT_LABELS: Record<AnswerFormat, string> = {
  list: 'List',
  byClass: 'By Class',
  hierarchy: 'By Hierarchy',
  trail: 'Steps',
  table: 'Table',
  barChart: 'Bar Chart',
  lineChart: 'Line Chart',
  flameGraph: 'Flame Graph',
  timeline: 'Timeline',
  callGraph: 'Call Graph',
  sequenceDiagram: 'Sequence Diagram',
  methodCards: 'Method Cards',
  classDiagram: 'Class Diagram',
  referenceGraph: 'Reference Graph',
  rootPath: 'Path to Root',
  changes: 'Proposed Changes',
  highlights: 'Highlights',
  frames: 'Debugger Frames',
  inspector: 'Inspector',
  historyPanel: 'Method History',
  configPanel: 'Configuration',
  testPanel: 'Test Explorer',
  text: 'Text in Chat',
};

/** What each format is good for, in a line: the chat's buttons and More… say it on hover. */
export const FORMAT_USES: Record<AnswerFormat, string> = {
  list: 'The classes or methods found, one per row; each opens in the Explorer.',
  byClass: 'Methods grouped under their classes: see where the hits are.',
  hierarchy: 'Classes in their superclass tree: see what inherits from what.',
  trail: 'Steps in order: follow how code runs, or how to do something.',
  table: 'Rows and columns: compare several values side by side.',
  barChart: 'Bars: compare sizes, counts or times of several things.',
  lineChart: 'A value along a series, such as over time: spot trends and jumps.',
  flameGraph:
    'Where a run spends its time: the wider a box, the longer it took; each sits next to its caller.',
  timeline: 'What happened when: events and how long each took, side by side.',
  callGraph: 'Which methods call which: follow a chain of sends.',
  sequenceDiagram:
    'Steps in order between classes: an arrow for each message, from the sender to the receiver.',
  methodCards:
    'Methods as cards side by side, each with its code: click a message to open what it runs.',
  classDiagram: 'How classes relate: what each inherits from, holds and uses.',
  referenceGraph: 'What points at an object: each class of referrer, with how many.',
  rootPath: 'Why an object is alive: the chain of objects from a root that holds it.',
  changes: 'Proposed code changes as diffs, to review and apply.',
  highlights: 'Code in a method marked where it matters, with a note on each.',
  frames:
    "Frames marked in the Debugger's stack, with a note on each, while it is still stopped there.",
  inspector: "One object in Jasper's Inspector: click into its slots and elements.",
  historyPanel: "A method's earlier versions, to compare or put one back.",
  configPanel: "The stone's and gem's configuration parameters and their values.",
  testPanel: 'Each test passed, failed or errored, in the Testing view: run or debug it again.',
  text: 'The answer written out here in the chat.',
};

/** The title of a method's history as an answer; the chat names its card the same way
 *  (assistantView.js), knowing only what the tool was asked. */
export function methodHistoryTitle(method: string): string {
  return `History of ${method}`;
}

/** The title of the class diagram of a proposal, whose own title its tab of changes has. */
export function proposalDiagramTitle(proposalTitle: string): string {
  return `Classes in "${proposalTitle}"`;
}

/** The title of configuration parameters as an answer, named in the chat the same way. */
export function configurationTitle(filter?: string): string {
  return filter?.trim() ? `Configuration: ${filter.trim()}` : 'Configuration';
}

/** The formats drawn in a chart tab of their own (chartPanel.ts). */
export const CHART_FORMATS: readonly AnswerFormat[] = [
  'barChart',
  'lineChart',
  'flameGraph',
  'timeline',
  'callGraph',
  'sequenceDiagram',
  'classDiagram',
  'referenceGraph',
  'rootPath',
];

/** The formats that reopen a panel, offered only for an answer read from that panel. */
const PANEL_FORMAT_OF: Partial<Record<AnswerFormat, AnswerPanel['kind']>> = {
  historyPanel: 'methodHistory',
  configPanel: 'configuration',
  testPanel: 'testExplorer',
};
const PANEL_FORMATS = Object.keys(PANEL_FORMAT_OF) as AnswerFormat[];

const ALL_FORMATS = (Object.keys(FORMAT_LABELS) as AnswerFormat[]).filter(
  (f) => !PANEL_FORMATS.includes(f),
);

/** The chat tells kinds of answer apart by tool, before it has the data: see answerKind. */
export type AnswerKind =
  | 'methods'
  | 'classes'
  | 'classesWithMethods'
  | 'hierarchy'
  | 'trail'
  | 'table'
  | 'barChart'
  | 'lineChart'
  | 'timeline'
  | 'profile'
  | 'callGraph'
  | 'sequence'
  | 'cards'
  | 'classDiagram'
  | 'references'
  | 'rootPath'
  | 'changes'
  | 'highlights'
  | 'frames'
  | 'object'
  | 'methodHistory'
  | 'configuration'
  | 'testExplorer';

export function answerKind(data: AnswerData): AnswerKind {
  if (data.kind === 'classes') {
    if (data.chains) return 'hierarchy';
    return data.methods ? 'classesWithMethods' : 'classes';
  }
  if (data.kind === 'table' && data.panel) return data.panel.kind;
  if (data.kind === 'table' && data.chart) return CHART_KIND[data.chart];
  return data.kind;
}

const CHART_KIND = { bar: 'barChart', line: 'lineChart', timeline: 'timeline' } as const;

/** For each kind of answer, the formats offered as buttons, the first shown at once; every other
 *  format is under More…, alphabetically, since the user may want one that does not fit. */
export const SUGGESTED_FORMATS: Record<AnswerKind, AnswerFormat[]> = {
  methods: ['list', 'byClass', 'hierarchy', 'text'],
  classes: ['list', 'hierarchy', 'text'],
  classesWithMethods: ['byClass', 'hierarchy', 'list', 'text'],
  hierarchy: ['hierarchy', 'list', 'text'],
  trail: ['trail', 'sequenceDiagram', 'list', 'byClass', 'text'],
  table: ['table', 'barChart', 'text'],
  barChart: ['barChart', 'table', 'text'],
  lineChart: ['lineChart', 'table', 'barChart', 'text'],
  timeline: ['timeline', 'table', 'text'],
  profile: ['flameGraph', 'table', 'barChart', 'text'],
  callGraph: ['callGraph', 'trail', 'table', 'text'],
  sequence: ['sequenceDiagram', 'trail', 'table', 'text'],
  cards: ['methodCards', 'trail', 'table', 'text'],
  classDiagram: ['classDiagram', 'table', 'text'],
  references: ['referenceGraph', 'table', 'barChart', 'text'],
  rootPath: ['rootPath', 'table', 'text'],
  changes: ['changes', 'classDiagram', 'table', 'text'],
  highlights: ['highlights', 'text', 'table'],
  frames: ['frames', 'text', 'table'],
  object: ['inspector', 'text', 'table'],
  methodHistory: ['historyPanel', 'text', 'table'],
  configuration: ['configPanel', 'table', 'text'],
  testExplorer: ['testPanel', 'table', 'text'],
};

export function defaultFormat(data: AnswerData): AnswerFormat {
  return SUGGESTED_FORMATS[answerKind(data)][0];
}

/** The buttons for each kind of answer, as the chat draws them. */
export function formatMenu(): Record<
  AnswerKind,
  {
    suggested: { id: AnswerFormat; label: string; use: string }[];
    more: { id: AnswerFormat; label: string; use: string }[];
  }
> {
  const entry = (id: AnswerFormat) => ({ id, label: FORMAT_LABELS[id], use: FORMAT_USES[id] });
  const menu = {} as ReturnType<typeof formatMenu>;
  for (const kind of Object.keys(SUGGESTED_FORMATS) as AnswerKind[]) {
    const suggested = SUGGESTED_FORMATS[kind];
    menu[kind] = {
      suggested: suggested.map(entry),
      more: ALL_FORMATS.filter((f) => !suggested.includes(f))
        .map(entry)
        .sort((a, b) => a.label.localeCompare(b.label)),
    };
  }
  return menu;
}

/** Whether Jasper cannot show `data` as `format` from what it has, and the assistant must: steps
 *  or classes with their methods, from classes found without them, a list from a table whose
 *  rows open nothing, or a bar chart from an answer with nothing to count. */
export function needsAssistant(data: AnswerData, format: AnswerFormat): boolean {
  const panelKind = PANEL_FORMAT_OF[format];
  if (panelKind) return (data.kind === 'table' ? data.panel?.kind : undefined) !== panelKind;
  // Frames name code that may be in no dictionary, so they open nothing a list could show.
  if (data.kind === 'frames') return !['frames', 'table', 'text'].includes(format);
  if (format === 'barChart') return answerBars(data) === undefined;
  if (format === 'lineChart') return answerLine(data) === undefined;
  if (format === 'timeline') return answerTimeline(data) === undefined;
  if (format === 'flameGraph') return data.kind !== 'profile';
  if (format === 'callGraph') return data.kind !== 'callGraph';
  if (format === 'sequenceDiagram') return data.kind !== 'sequence';
  if (format === 'methodCards') return data.kind !== 'cards';
  // A proposal's classes and their code are in it, so Jasper draws them without asking.
  if (format === 'classDiagram') return data.kind !== 'classDiagram' && data.kind !== 'changes';
  if (format === 'referenceGraph') return data.kind !== 'references';
  if (format === 'rootPath') return data.kind !== 'rootPath';
  if (format === 'changes') return data.kind !== 'changes';
  if (format === 'highlights') return data.kind !== 'highlights';
  if (format === 'frames') return true;
  if (format === 'inspector') return data.kind !== 'object';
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
  barChart:
    'as a bar chart with show_bar_chart_in_jasper: a bar for each item, sized by a number about ' +
    'it that helps answer the question it came from',
  lineChart:
    'as a line chart with show_line_chart_in_jasper: how a number about these changes, over ' +
    'time or as something grows, that helps answer the question it came from',
  timeline:
    'as a timeline with show_timeline_in_jasper: what happened to these over time, each event ' +
    'in a lane with its start and end, that helps answer the question it came from',
  flameGraph:
    'as a flame graph with profile_in_jasper: profile code that exercises these, the way the ' +
    'question it came from is about',
  changes:
    'as proposed changes with propose_changes_in_jasper: the changes to these that the question ' +
    'it came from calls for, for the user to review and apply',
  inspector:
    'in the Inspector with inspect_in_jasper: the one object these are about that answers the ' +
    'question it came from',
  highlights:
    'as highlights with highlight_code_in_jasper: the code in one of these methods that answers ' +
    'the question it came from, each piece with a note',
  frames:
    'as marked frames with mark_frames_in_jasper: read the stack of the open Debugger with ' +
    'read_debugger_stack, and mark the frames that help answer the question it came from',
  referenceGraph:
    'as a reference graph with show_references_in_jasper: what points at the one object these ' +
    'are about that the question it came from asks about',
  rootPath:
    'as a path to a root with show_path_to_root_in_jasper: why the one object these are about, ' +
    'which the question it came from asks about, is kept alive',
  classDiagram:
    'as a class diagram with show_class_diagram_in_jasper: how these classes, or the classes of ' +
    'these methods, relate, with what their instance variables hold',
  sequenceDiagram:
    'as a sequence diagram with show_sequence_diagram_in_jasper: the messages these methods send ' +
    'each other, in the order they run, that help answer the question it came from',
  methodCards:
    'as method cards with show_method_cards_in_jasper: the methods to read side by side to ' +
    'answer the question it came from, each with a note, and the sends that join them',
  callGraph:
    'as a call graph with show_call_graph_in_jasper: the calls between these methods, or the ' +
    'methods that call them or that they call, that help answer the question it came from',
};

/** What the assistant is told, in front of the user's request, to show `data` as `format`. */
export function showAsContext(data: AnswerData, format: AnswerFormat): string {
  const classes = answerClasses(data).map((c) => c.className);
  const names =
    data.kind === 'frames'
      ? data.frames.map((f) => f.label)
      : classes.length === 0 && data.kind === 'table'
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
  if (data.kind === 'profile') {
    const notes = new Map<string, MethodNote>();
    const methods: MethodSearchResult[] = [];
    for (const hot of hotMethods(data)) {
      const m = hot.method;
      if (!m) continue;
      const key = methodNoteKey(m.className, m.isMeta, m.selector);
      if (notes.has(key)) continue;
      const text = `${percent(hot.self, data.samples)} self, ${percent(hot.total, data.samples)} total`;
      notes.set(key, { text, tip: text });
      methods.push(m);
    }
    return { methods, notes };
  }
  if (data.kind === 'changes') {
    const notes = new Map<string, MethodNote>();
    const methods: MethodSearchResult[] = [];
    for (const c of data.changes) {
      if (isClassChange(c)) continue;
      const text = c.why ?? changeAction(c);
      notes.set(methodNoteKey(c.className, c.isMeta, c.selector), { text, tip: text });
      methods.push({
        dictName: c.dictName,
        className: c.className,
        isMeta: c.isMeta,
        selector: c.selector,
        category: c.kind === 'method' ? c.category : '',
        environmentId: 0,
      });
    }
    return { methods, notes };
  }
  if (data.kind === 'callGraph') {
    const notes = new Map<string, MethodNote>();
    for (const { method: m, note } of data.methods) {
      if (note)
        notes.set(methodNoteKey(m.className, m.isMeta, m.selector), { text: note, tip: note });
    }
    return { methods: data.methods.map((g) => g.method), notes };
  }
  if (data.kind === 'sequence') {
    const notes = new Map<string, MethodNote>();
    const methods: MethodSearchResult[] = [];
    for (const step of data.steps) {
      const m = data.methods[step.to].method;
      const key = methodNoteKey(m.className, m.isMeta, m.selector);
      if (notes.has(key)) continue;
      notes.set(key, { text: step.note ?? '', tip: step.note ?? '' });
      methods.push(m);
    }
    return { methods, notes };
  }
  if (data.kind === 'cards') {
    const notes = new Map<string, MethodNote>();
    for (const { method: m, note } of data.cards) {
      if (note)
        notes.set(methodNoteKey(m.className, m.isMeta, m.selector), { text: note, tip: note });
    }
    return { methods: data.cards.map((c) => c.method), notes };
  }
  if (data.kind === 'highlights') return { methods: [data.method] };
  if (
    data.kind === 'object' ||
    data.kind === 'references' ||
    data.kind === 'rootPath' ||
    data.kind === 'classDiagram' ||
    data.kind === 'frames'
  ) {
    return { methods: [] };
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
  if (data.kind === 'classDiagram') return data.classes.flatMap((c) => diagramEntry(c) ?? []);
  if (data.kind === 'references') {
    for (const g of data.groups) {
      const entry = referrerEntry(g);
      if (entry) add(entry);
    }
    return [...seen.values()];
  }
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

/** The class a diagram's box opens: none for one that is only proposed. */
function diagramEntry(c: DiagramClass): ClassNameEntry | undefined {
  return c.state === 'new'
    ? undefined
    : { dictIndex: 0, dictName: c.dictName, className: c.className };
}

/** One relationship as a sentence. */
function linkSentence(d: ClassDiagram, l: DiagramLink): string {
  const from = d.classes[l.from].className;
  const to = d.classes[l.to].className;
  if (l.kind === 'inherits') return `${from} inherits from ${to}`;
  if (l.kind === 'uses') return `${from} uses ${to} in ${listed(l.methods)}`;
  const what = l.many ? `many ${to}` : `one ${to}`;
  return `${from} holds ${what} in ${l.variable}${l.note ? `: ${l.note}` : ''}`;
}

function listed(names: readonly string[], most = 6): string {
  const more = names.length - most;
  return names.slice(0, most).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** The class a referrer group opens: the class itself for a class-side reference, and none when
 *  no dictionary of the user's holds it. */
function referrerEntry(g: ReferrerGroup): ClassNameEntry | undefined {
  if (!g.dictName) return undefined;
  return { dictIndex: 0, dictName: g.dictName, className: g.referrerClass.replace(/ class$/, '') };
}

function referrerOpens(g: ReferrerGroup): TableRow['opens'] {
  const entry = referrerEntry(g);
  return entry ? { kind: 'class', entry } : undefined;
}

function objects(n: number): string {
  return `${n} ${n === 1 ? 'object' : 'objects'}`;
}

function classOf(m: MethodSearchResult): ClassNameEntry {
  return { dictIndex: 0, dictName: m.dictName, className: m.className };
}

/** The answer as a table: its own, or one made from its methods or classes, a row each. */
export function answerTable(data: AnswerData): { columns: string[]; rows: TableRow[] } {
  if (data.kind === 'table') return { columns: [...data.columns], rows: [...data.rows] };
  if (data.kind === 'profile') {
    return {
      columns: ['Method', 'Self %', 'Total %'],
      rows: hotMethods(data).map((h) => ({
        cells: [h.name, share(h.self, data.samples), share(h.total, data.samples)],
        ...(h.method ? { opens: { kind: 'method' as const, method: h.method } } : {}),
      })),
    };
  }
  if (data.kind === 'cards') {
    return {
      columns: ['Method', 'Note', 'Sends to'],
      rows: data.cards.map((c, i) => ({
        cells: [
          plainMethodName(c.method),
          c.note ?? '',
          data.links
            .filter((l) => l.from === i)
            .map((l) => plainMethodName(data.cards[l.to].method) + (l.found ? '' : ' (not found)'))
            .join(', '),
        ],
        opens: { kind: 'method' as const, method: c.method },
      })),
    };
  }
  if (data.kind === 'changes') {
    return {
      columns: ['Change', 'Action', 'Why'],
      rows: data.changes.map((c) => ({
        cells: [changeName(c), changeAction(c), c.why ?? ''],
        ...(changeOpens(c) ? { opens: changeOpens(c) } : {}),
      })),
    };
  }
  if (data.kind === 'callGraph') {
    return {
      columns: ['Caller', 'Calls', 'Note', 'In its code'],
      rows: data.calls.map((c) => ({
        cells: [
          plainMethodName(data.methods[c.from].method),
          plainMethodName(data.methods[c.to].method),
          c.note ?? '',
          c.found ? 'Yes' : 'Not found',
        ],
        opens: { kind: 'method', method: data.methods[c.from].method },
      })),
    };
  }
  if (data.kind === 'sequence') {
    return {
      columns: ['Step', 'From', 'Runs', 'Note', 'Inside', 'In its code'],
      rows: data.steps.map((st, i) => ({
        cells: [
          String(i + 1),
          st.from === undefined
            ? (data.startedBy ?? 'Outside')
            : plainMethodName(data.methods[st.from].method),
          plainMethodName(data.methods[st.to].method),
          [
            st.waits ? `after waiting ${st.waits}` : '',
            st.note ?? '',
            st.answers ? `answers ${st.answers}` : '',
          ]
            .filter(Boolean)
            .join('; '),
          framesAround(data.frames ?? [], i)
            .map((f) => `${f.kind} [${f.condition}]`)
            .join(', '),
          st.from === undefined ? '' : st.found ? 'Yes' : 'Not found',
        ],
        opens: { kind: 'method', method: data.methods[st.to].method },
      })),
    };
  }
  if (data.kind === 'classDiagram') {
    return {
      columns: ['Class', 'Relationship', 'To', 'Where'],
      rows: data.links.map((l) => {
        const entry = diagramEntry(data.classes[l.from]);
        return {
          cells: [
            data.classes[l.from].className,
            LINK_WORDS[l.kind],
            data.classes[l.to].className,
            l.kind === 'uses' ? l.methods.join(', ') : l.kind === 'holds' ? l.variable : '',
          ],
          ...(entry ? { opens: { kind: 'class' as const, entry } } : {}),
        };
      }),
    };
  }
  if (data.kind === 'references') {
    return {
      columns: ['Class', 'Objects', 'Dictionary', 'The one object'],
      rows: data.groups.map((g) => ({
        cells: [g.referrerClass, String(g.count), g.dictName, g.solePrintString ?? ''],
        ...(referrerOpens(g) ? { opens: referrerOpens(g) } : {}),
      })),
    };
  }
  if (data.kind === 'rootPath') {
    return {
      columns: ['Step', 'Class', 'Holds', 'Prints as'],
      rows: data.steps.map((s, i) => ({
        cells: [String(i + 1), s.className, holdsPhrase(data.steps, i), s.printString],
      })),
    };
  }
  if (data.kind === 'object') {
    const section = data.itemKind === 'entries' ? 'Entry' : 'Element';
    return {
      columns: ['Part', 'Name', 'Value', 'Class'],
      rows: [
        ...data.slots.map((r) => ({ cells: ['Instance variable', r.label, r.value, r.className] })),
        ...data.items.map((r) => ({ cells: [section, r.label, r.value, r.className] })),
      ],
    };
  }
  if (data.kind === 'highlights') {
    return {
      columns: ['Lines', 'Code', 'Note', 'Problem'],
      rows: data.highlights.map((h) => ({
        cells: [h.lines.map(linesLabel).join(', '), h.code, h.note ?? '', h.problem ? 'Yes' : ''],
        opens: { kind: 'method', method: data.method },
      })),
    };
  }
  if (data.kind === 'frames') {
    return {
      columns: ['Frame', 'Method', 'Stopped at', 'Note'],
      rows: data.frames.map((f) => ({ cells: [String(f.frame), f.label, f.position, f.note] })),
    };
  }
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
  if (data.kind === 'callGraph') {
    return callTree(data)
      .filter((t) => !t.again)
      .map((t) => ({
        method: data.methods[t.at].method,
        note: data.methods[t.at].note ?? '',
        depth: Math.min(t.depth, 4),
      }));
  }
  if (data.kind === 'sequence') {
    return data.steps.map((st) => ({
      method: data.methods[st.to].method,
      note: st.note ?? '',
      ...(st.focus ? { focus: st.focus } : {}),
    }));
  }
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

/** The most series a bar chart stacks: past it, the rest are summed into "Other". Eight is as many
 *  colours as stay apart for colour-blind readers (the chart palette in chartView.js). */
export const CHART_SERIES_LIMIT = 8;

/** A stacked bar chart: a bar per row, made of a segment per series, the first at the baseline. */
export interface BarChart {
  type?: 'bar';
  title: string;
  /** What the numbers count, under the title. */
  subtitle?: string;
  labelColumn: string;
  series: string[];
  rows: { label: string; values: number[]; opens?: TableRow['opens'] }[];
  /** Upright columns or bars lying flat; the chart picks one by the number of rows when not set. */
  orientation?: 'vertical' | 'horizontal';
}

/** A line chart: a line per series across its rows, which are in the order of their x. */
export interface LineChart {
  type: 'line';
  title: string;
  subtitle?: string;
  xColumn: string;
  /** How x is read: a number or a time is placed by its value, a label by its place in the rows. */
  xKind: 'number' | 'time' | 'label';
  series: string[];
  /** `x` is the number, or the time in milliseconds; null in `values` is a gap in that line. */
  rows: { label: string; x?: number; values: (number | null)[] }[];
}

/** A flame graph: the call tree of a profile, each method as wide as its share of the samples. */
export interface FlameChart {
  type: 'flame';
  title: string;
  subtitle?: string;
  samples: number;
  ms: number;
  /** The profiler's own printed report, shown in place of the graph from its toggle. */
  report?: string;
  /** The Smalltalk that was profiled. */
  code?: string;
  nodes: (Pick<ProfileNode, 'depth' | 'total' | 'self' | 'receiver'> & {
    name: string;
    method?: MethodSearchResult;
  })[];
}

/** A timeline: events in lanes across time, each a span from its start to its end, or a moment. */
export interface TimelineChart {
  type: 'timeline';
  title: string;
  subtitle?: string;
  laneColumn: string;
  /** What a start is: a time (milliseconds since 1970) or a plain number, in `unit`. */
  timeKind: 'time' | 'number';
  /** The unit of a plain number, from its column's heading, e.g. "ms"; empty when it names none. */
  unit: string;
  lanes: string[];
  /** What the colours stand for, in the legend: the kinds of event, or the lanes. */
  series: string[];
  events: {
    lane: number;
    label: string;
    start: number;
    /** Left out for a moment, such as a failed commit. */
    end?: number;
    /** The event's colour, an index into `series`. */
    series: number;
    /** The row's other cells, under their headings, for the tooltip. */
    details: [string, string][];
    opens?: TableRow['opens'];
  }[];
}

/** A call graph: a box per method, an arrow from each caller to what it calls. */
export interface CallGraphChart {
  type: 'callGraph';
  title: string;
  subtitle?: string;
  nodes: {
    name: string;
    note?: string;
    method?: MethodSearchResult;
    /** What the box opens, when it is not a method. */
    opens?: TableRow['opens'];
    /** The box's two lines, small then bold, when its name is not `Class>>selector`. */
    lines?: [string, string];
    /** What a click on the box inspects, in session `sessionId`, in place of opening it. */
    inspects?: InspectWhat;
    /** The class its right-click menu's Inspect Class inspects, in session `sessionId`. */
    inspectsClass?: { oop: string; name: string };
    /** What a folded box lists this one as (see `foldable`). */
    foldName?: string;
    /** A class diagram's box: what it lists under its two lines. */
    box?: { vars: string[]; methods: string[]; state: DiagramClass['state'] };
    /** A test class, left out until the user asks for them. */
    test?: boolean;
    /** The methods in the stone its colour is read from: the box's own method, or a class
     *  box's methods in the order it lists them. */
    measured?: MeasuredMethod[];
    /** The proposal whose changes to class `className` a click shows, in place of opening it. */
    proposal?: { title: string; className: string };
  }[];
  /** `found` is false where the caller's code does not send the callee's selector: drawn dashed. */
  calls: {
    from: number;
    to: number;
    note?: string;
    found: boolean;
    /** In a class diagram, what the line means, and every relationship it stands for in words.
     *  An `inherits` line runs from the superclass, which is placed first, with its arrowhead
     *  at that end. */
    link?: DiagramLink['kind'];
    /** For `holds`: whether a variable it stands for holds many. */
    many?: boolean;
    says?: string[];
  }[];
  /** Whether it is a class diagram, whose boxes are classes and lines relationships. */
  classes?: boolean;
  /** What an arrow means, in the key and the tooltips: "calls" when not given. */
  edgeWord?: string;
  /** What the graph holds, under its title, in place of its count of methods and calls. */
  counts?: string;
  /** The session it was read from: its boxes' objects are there, and Colour by reads from it. */
  sessionId?: number;
  /** What its boxes are coloured by at first, and the measures already read for it. */
  colourBy?: ColourBy;
  measures?: MethodMeasures;
  /** A chain whose boxes, all but its first and last, fold on a right-click; folded boxes next
   *  to each other draw as one box, which a click unfolds. `folded` are those folded at first. */
  foldable?: { folded: number[] };
  /** Stops lighting boxes, by their places in `nodes`, for the user to step through. */
  tour?: ChartTourStep[];
}

/** A box of a sequence diagram, each section naming the method that holds it (`in`). */
export interface ChartFrame {
  kind: SequenceFrame['kind'];
  sections: (SequenceFrame['sections'][number] & { in?: string })[];
}

/** A sequence diagram: a column for each class, and an arrow for each step, in order, from the
 *  class that sends the message to the class whose method runs. */
export interface SequenceChart {
  type: 'sequence';
  title: string;
  subtitle?: string;
  /** The columns: lane 0 is `outside` when a step comes from outside the code. `group` is the
   *  dictionary a class is in; a class's column sits beside the others of its dictionary. */
  lanes: { name: string; outside?: boolean; group?: string }[];
  steps: {
    from: number;
    to: number;
    /** The method that runs, as `Class>>selector`. */
    name: string;
    selector: string;
    note?: string;
    waits?: string;
    /** What the method answers, drawn as an arrow back to the sender. */
    answers?: string;
    found: boolean;
    method: MethodSearchResult;
  }[];
  /** Boxes around steps that loop, branch, happen only sometimes or exit early, each section
   *  naming the method that holds its loop or choice (`in`). */
  frames?: ChartFrame[];
  /** One stop per step, lighting its arrow, when some step answers the user's question:
   *  the tab opens on the first of those, `tourStart`. */
  tour?: ChartTourStep[];
  tourStart?: number;
}

export type Chart =
  BarChart | LineChart | FlameChart | TimelineChart | CallGraphChart | SequenceChart;

/** A profile's methods, the busiest first, its blocks apart from their methods. `self` adds up a
 *  method's own samples on every path; `total` counts a sample once however deep it recursed. */
export function hotMethods(
  p: Profile,
): { name: string; self: number; total: number; method?: MethodSearchResult }[] {
  const byName = new Map<
    string,
    { name: string; self: number; total: number; method?: MethodSearchResult }
  >();
  const path: string[] = [];
  for (const n of p.nodes) {
    path.length = n.depth;
    const name = profileNodeName(n);
    const hot = byName.get(name) ?? { name, self: 0, total: 0, method: n.method };
    hot.self += n.self;
    if (!path.includes(name)) hot.total += n.total;
    byName.set(name, hot);
    path.push(name);
  }
  return [...byName.values()].sort((a, b) => b.self - a.self || b.total - a.total);
}

function share(part: number, whole: number): string {
  return whole > 0 ? ((part / whole) * 100).toFixed(1) : '0';
}

/** `part` as a share of `whole`, to one decimal place: "12.5%". */
export function percent(part: number, whole: number): string {
  return `${share(part, whole)}%`;
}

/** A cell as a time in milliseconds, or undefined. A stone prints a DateAndTime with microseconds,
 *  which Date.parse refuses, so the fraction is cut to milliseconds first. */
export function cellTime(text: string): number | undefined {
  const t = text.trim();
  if (!/\d/.test(t) || !/[-/:]/.test(t)) return undefined;
  const ms = Date.parse(t.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(ms) ? ms : undefined;
}

/** The answer as a line chart: a table's first column as x, each other column of numbers a line.
 *  Undefined for anything else, or when no column holds numbers. */
export function answerLine(data: AnswerData): LineChart | undefined {
  if (data.kind !== 'table' || data.columns.length < 2) return undefined;
  const cell = (r: number, i: number) => (data.rows[r].cells[i] ?? '').trim();
  const rowsAt = data.rows.map((_, r) => r);
  const seriesAt = data.columns
    .map((_, i) => i)
    .filter(
      (i) =>
        i > 0 &&
        rowsAt.some((r) => cell(r, i) !== '') &&
        rowsAt.every((r) => cell(r, i) === '' || cellNumber(cell(r, i)) !== undefined),
    );
  if (seriesAt.length === 0) return undefined;
  const xs = rowsAt.map((r) => cell(r, 0));
  const xKind = xs.every((x) => cellNumber(x) !== undefined)
    ? 'number'
    : xs.every((x) => cellTime(x) !== undefined)
      ? 'time'
      : 'label';
  const xOf = (x: string) =>
    xKind === 'number' ? cellNumber(x) : xKind === 'time' ? cellTime(x) : undefined;
  const kept = seriesAt.slice(0, CHART_SERIES_LIMIT);
  const rows = rowsAt.map((r) => ({
    label: xs[r],
    x: xOf(xs[r]),
    values: kept.map((i) => cellNumber(cell(r, i)) ?? null),
  }));
  if (xKind !== 'label') rows.sort((a, b) => (a.x ?? 0) - (b.x ?? 0));
  return {
    type: 'line',
    title: data.title,
    subtitle: data.subtitle,
    xColumn: data.columns[0],
    xKind,
    series: kept.map((i) => data.columns[i]),
    rows,
  };
}

/** A column's cells as times or numbers: 'time' when all are times, 'number' when all are numbers,
 *  allowing empty cells when `blanks` is set; undefined otherwise, or when all are empty. */
function columnClock(cells: readonly string[], blanks: boolean): 'time' | 'number' | undefined {
  const filled = cells.filter((c) => c.trim() !== '');
  if (filled.length === 0 || (!blanks && filled.length < cells.length)) return undefined;
  if (filled.every((c) => cellNumber(c) !== undefined)) return 'number';
  if (filled.every((c) => cellTime(c) !== undefined)) return 'time';
  return undefined;
}

/** The unit a column heading names, as in "Start (ms)" or "Seconds". */
function headingUnit(heading: string): string {
  const inBrackets = /\(([^)]+)\)/.exec(heading);
  if (inBrackets) return inBrackets[1].trim();
  if (/\bms\b|millisecond/i.test(heading)) return 'ms';
  if (/\bseconds?\b/i.test(heading)) return 's';
  return '';
}

/**
 * The answer as a timeline. A table read as lane, label, start, then end and further details, as
 * show_timeline_in_jasper asks; failing that, its first column of times is the start, the next the
 * end, and its first two other columns the lane and the label. An empty end, or one at or before
 * its start, is a moment. Colours stand for the labels when there are few kinds, else for the lanes.
 */
export function answerTimeline(data: AnswerData): TimelineChart | undefined {
  if (data.kind !== 'table' || data.rows.length === 0) return undefined;
  const column = (i: number) => data.rows.map((r) => (r.cells[i] ?? '').trim());
  let laneAt = 0;
  let labelAt = 1;
  let startAt = 2;
  let endAt: number | undefined = 3;
  const laneAndLabel =
    columnClock(column(0), true) !== 'time' && columnClock(column(1), true) !== 'time';
  let kind = laneAndLabel && data.columns.length >= 3 ? columnClock(column(2), false) : undefined;
  if (kind) {
    if (data.columns.length < 4 || columnClock(column(3), true) !== kind) endAt = undefined;
  } else {
    const times = data.columns
      .map((_, i) => i)
      .filter((i) => columnClock(column(i), true) === 'time');
    const first = times.find((i) => columnClock(column(i), false) === 'time');
    if (first === undefined) return undefined;
    kind = 'time';
    startAt = first;
    endAt = times.find((i) => i > first);
    const others = data.columns.map((_, i) => i).filter((i) => i !== startAt && i !== endAt);
    laneAt = others[0] ?? startAt;
    labelAt = others[1] ?? laneAt;
  }
  const clock = kind === 'number' ? cellNumber : cellTime;
  const lanes: string[] = [];
  const labels: string[] = [];
  const parsed = data.rows.map((row) => {
    const cell = (i: number) => (row.cells[i] ?? '').trim();
    const lane = cell(laneAt);
    const label = cell(labelAt);
    if (!lanes.includes(lane)) lanes.push(lane);
    if (!labels.includes(label)) labels.push(label);
    const start = clock(cell(startAt)) ?? 0;
    const end = endAt === undefined ? undefined : clock(cell(endAt));
    const details: [string, string][] = data.columns
      .map((heading, i): [string, string] => [heading, cell(i)])
      .filter(([, value], i) => value !== '' && ![laneAt, labelAt, startAt, endAt].includes(i));
    return {
      row,
      lane,
      label,
      start,
      end: end !== undefined && end > start ? end : undefined,
      details,
    };
  });
  const byLabel = labels.length <= CHART_SERIES_LIMIT;
  const series = byLabel ? labels : lanes.length <= CHART_SERIES_LIMIT ? lanes : [];
  return {
    type: 'timeline',
    title: data.title,
    subtitle: data.subtitle,
    laneColumn: data.columns[laneAt] ?? '',
    timeKind: kind,
    unit: kind === 'number' ? headingUnit(data.columns[startAt] ?? '') : '',
    lanes,
    series,
    events: parsed.map((e) => ({
      lane: lanes.indexOf(e.lane),
      label: e.label,
      start: e.start,
      ...(e.end !== undefined ? { end: e.end } : {}),
      series: series.length === 0 ? 0 : byLabel ? labels.indexOf(e.label) : lanes.indexOf(e.lane),
      details: e.details,
      ...(e.row.opens ? { opens: e.row.opens } : {}),
    })),
  };
}

/** A cell as a number, or undefined: digits with commas, as a stone prints a big count. */
export function cellNumber(text: string): number | undefined {
  if (text.trim() === '') return undefined;
  const n = Number(text.replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

/** Whether column `at` totals the others in every row, or is named so: stacking it would count
 *  everything twice, and the bar's length already shows it. */
function isTotalColumn(
  name: string,
  at: number,
  numericAt: readonly number[],
  values: (row: number, col: number) => number,
  rowCount: number,
): boolean {
  if (/^\s*(total|sum|all)\b/i.test(name)) return true;
  const others = numericAt.filter((i) => i !== at);
  if (others.length < 2 || rowCount === 0) return false;
  for (let r = 0; r < rowCount; r++) {
    const sum = others.reduce((acc, i) => acc + values(r, i), 0);
    if (Math.abs(sum - values(r, at)) > 1e-9 * Math.max(1, Math.abs(sum))) return false;
  }
  return true;
}

/** The answer as a stacked bar chart. A table: a bar per row, labelled by its first column of text,
 *  a segment for each column of numbers except a total. Methods: a bar per class, a segment for
 *  each side. Undefined when there is nothing to count. */
export function answerBars(data: AnswerData): BarChart | undefined {
  if (data.kind === 'table') return tableBars(data);
  if (data.kind === 'references') {
    return {
      title: data.title,
      subtitle: 'Objects of each class that point at it',
      labelColumn: 'Class',
      series: ['Objects'],
      rows: data.groups.map((g) => ({
        label: g.referrerClass,
        values: [g.count],
        opens: referrerOpens(g),
      })),
    };
  }
  if (data.kind === 'profile') {
    const { columns, rows } = answerTable(data);
    return tableBars({
      kind: 'table',
      title: data.title,
      subtitle: '% of samples in each method itself',
      columns,
      rows: rows.slice(0, 30),
    });
  }
  const { methods } = answerMethods(data);
  if (methods.length === 0) return undefined;
  const counts = new Map<string, [number, number]>();
  for (const m of methods) {
    const key = `${m.dictName}\t${m.className}`;
    const c = counts.get(key) ?? [0, 0];
    c[m.isMeta ? 1 : 0]++;
    counts.set(key, c);
  }
  const rows = answerClasses(data).map((c) => ({
    label: c.className,
    values: counts.get(`${c.dictName}\t${c.className}`) ?? [0, 0],
    opens: { kind: 'class' as const, entry: c },
  }));
  const classSide = rows.some((r) => r.values[1] > 0);
  return {
    title: data.title,
    subtitle: 'Methods in the answer, by class',
    labelColumn: 'Class',
    series: classSide ? ['Instance side', 'Class side'] : ['Methods'],
    rows: rows
      .map((r) => (classSide ? r : { ...r, values: [r.values[0]] }))
      .sort((a, b) => sum(b.values) - sum(a.values)),
  };
}

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function tableBars(data: Extract<AnswerData, { kind: 'table' }>): BarChart | undefined {
  const cell = (r: number, i: number) => data.rows[r].cells[i] ?? '';
  const numeric = data.columns.map(
    (_, i) =>
      data.rows.some((_r, r) => cell(r, i).trim() !== '') &&
      data.rows.every((_r, r) => cell(r, i).trim() === '' || cellNumber(cell(r, i)) !== undefined),
  );
  // The first text column names the bars; in a table of numbers only (session ids, years), the
  // first column does, as the row's label it was given as, rather than a series stacked in.
  const textAt = numeric.indexOf(false);
  const labelAt = textAt >= 0 ? textAt : data.columns.length > 1 ? 0 : -1;
  const numericAt = numeric.flatMap((n, i) => (n && i !== labelAt ? [i] : []));
  const value = (r: number, i: number) => cellNumber(cell(r, i)) ?? 0;
  const seriesAt = numericAt.filter(
    (i) => !isTotalColumn(data.columns[i], i, numericAt, value, data.rows.length),
  );
  if (seriesAt.length === 0) return undefined;
  const kept =
    seriesAt.length > CHART_SERIES_LIMIT ? seriesAt.slice(0, CHART_SERIES_LIMIT - 1) : seriesAt;
  const folded = seriesAt.slice(kept.length);
  return {
    title: data.title,
    subtitle: data.subtitle,
    labelColumn: labelAt >= 0 ? data.columns[labelAt] : '',
    series: [...kept.map((i) => data.columns[i]), ...(folded.length ? ['Other'] : [])],
    rows: data.rows.map((row, r) => ({
      label: labelAt >= 0 ? cell(r, labelAt) : String(r + 1),
      values: [
        ...kept.map((i) => value(r, i)),
        ...(folded.length ? [folded.reduce((acc, i) => acc + value(r, i), 0)] : []),
      ],
      opens: row.opens,
    })),
    orientation: data.orientation,
  };
}

/** The answer as the chart `format` names, or undefined when it is not a chart or has nothing to
 *  draw. */
export function answerChart(data: AnswerData, format: AnswerFormat): Chart | undefined {
  if (format === 'barChart') return answerBars(data);
  if (format === 'lineChart') return answerLine(data);
  if (format === 'timeline') return answerTimeline(data);
  if (format === 'callGraph' && data.kind === 'callGraph') {
    return {
      type: 'callGraph',
      title: data.title,
      subtitle: data.subtitle,
      nodes: data.methods.map((g) => ({
        name: plainMethodName(g.method),
        ...(g.note ? { note: g.note } : {}),
        method: g.method,
        measured: [measuredMethod(g.method)],
      })),
      calls: data.calls.map((c) => ({ ...c })),
      ...chartTour(data.tour, callGraphPlaces(data)),
      ...colouring(data),
    };
  }
  if (format === 'sequenceDiagram' && data.kind === 'sequence') return sequenceChart(data);
  if (format === 'classDiagram' && data.kind === 'classDiagram') return classDiagramChart(data);
  if (format === 'referenceGraph' && data.kind === 'references') {
    return referenceGraph(data);
  }
  if (format === 'rootPath' && data.kind === 'rootPath') return rootPathGraph(data);
  if (format === 'flameGraph' && data.kind === 'profile') {
    return {
      type: 'flame',
      title: data.title,
      subtitle: data.subtitle,
      samples: data.samples,
      ms: data.ms,
      ...(data.report ? { report: data.report } : {}),
      ...(data.code ? { code: data.code } : {}),
      nodes: data.nodes.map((n) => ({
        depth: n.depth,
        total: n.total,
        self: n.self,
        receiver: n.receiver,
        name: profileNodeName(n),
        ...(n.method ? { method: n.method } : {}),
      })),
    };
  }
  return undefined;
}

/** A column for each class, in the order the story first meets it, but beside the other classes
 *  of its dictionary, a class's two sides in one; a first column for whatever starts the steps
 *  from outside, when one does. */
function sequenceChart(data: Extract<AnswerData, { kind: 'sequence' }>): SequenceChart {
  const met: { name: string; group: string }[] = [];
  const meet = (i: number) => {
    const m = data.methods[i].method;
    if (!met.some((l) => l.name === m.className && l.group === m.dictName))
      met.push({ name: m.className, group: m.dictName });
  };
  data.steps.forEach((st) => {
    if (st.from !== undefined) meet(st.from);
    meet(st.to);
  });
  const groups = [...new Set(met.map((l) => l.group))];
  const raised = (l: { name: string; group: string }) =>
    (data.exceptions ?? []).some((e) => e.className === l.name && e.dictName === l.group);
  const ordered = groups.flatMap((g) => {
    const inGroup = met.filter((l) => l.group === g);
    return [...inGroup.filter((l) => !raised(l)), ...inGroup.filter(raised)];
  });
  const lanes: SequenceChart['lanes'] = [];
  if (data.steps.some((st) => st.from === undefined)) {
    lanes.push({ name: data.startedBy ?? 'Start', outside: true });
  }
  lanes.push(...ordered);
  const lane = (i: number) => {
    const m = data.methods[i].method;
    return lanes.findIndex((l) => !l.outside && l.name === m.className && l.group === m.dictName);
  };
  const steps = data.steps.map((st) => {
    const m = data.methods[st.to].method;
    return {
      from: st.from === undefined ? 0 : lane(st.from),
      to: lane(st.to),
      name: plainMethodName(m),
      selector: (m.isMeta ? 'class ' : '') + m.selector,
      ...(st.note ? { note: st.note } : {}),
      ...(st.waits ? { waits: st.waits } : {}),
      ...(st.answers ? { answers: st.answers } : {}),
      found: st.found,
      method: m,
    };
  });
  return {
    type: 'sequence',
    title: data.title,
    subtitle: data.subtitle,
    lanes,
    steps,
    ...(data.frames?.length ? { frames: data.frames.map((f) => chartFrame(data, f)) } : {}),
    ...sequenceTour(data),
  };
}

function chartFrame(data: Extract<AnswerData, { kind: 'sequence' }>, f: SequenceFrame): ChartFrame {
  return {
    kind: f.kind,
    sections: f.sections.map((sec) => {
      const m = sec.holder === undefined ? undefined : data.methods[sec.holder]?.method;
      return m ? { ...sec, in: plainMethodName(m) } : { ...sec };
    }),
  };
}

/** Every step as a stop, so the tour and the list of steps count alike; none unless some step
 *  answers the question. */
function sequenceTour(data: Extract<AnswerData, { kind: 'sequence' }>): {
  tour?: ChartTourStep[];
  tourStart?: number;
} {
  const start = data.steps.findIndex((st) => st.answersQuestion);
  if (start < 0) return {};
  const tour = data.steps.map((st, k) => ({
    at: plainMethodName(data.methods[st.to].method),
    note: st.note ?? '',
    lit: [k],
    ...(st.answersQuestion ? { answer: true } : {}),
  }));
  return { tour, tourStart: start };
}

function chartTour(
  tour: readonly TourStep[] | undefined,
  places: readonly TourPlace[],
): { tour?: ChartTourStep[] } {
  const steps = tour?.length ? lightTour(tour, places).steps : [];
  return steps.length ? { tour: steps } : {};
}

/** The frames, a frame before every frame it holds. */
export function outermostFirst(frames: readonly SequenceFrame[]): SequenceFrame[] {
  const span = (f: SequenceFrame) => f.sections[f.sections.length - 1].last - f.sections[0].first;
  return [...frames].sort((a, b) => span(b) - span(a) || a.sections[0].first - b.sections[0].first);
}

/** The frame sections step `i` is inside, outermost first. */
function framesAround(
  frames: readonly SequenceFrame[],
  i: number,
): { kind: SequenceFrame['kind']; condition: string }[] {
  return outermostFirst(frames).flatMap((f) =>
    f.sections
      .filter((sec) => sec.first <= i && i <= sec.last)
      .map((sec) => ({ kind: f.kind, condition: sec.condition })),
  );
}

const LINK_WORDS: Record<DiagramLink['kind'], string> = {
  inherits: 'inherits from',
  holds: 'holds',
  uses: 'uses',
};

/** A box for each class, and one line between two classes for every relationship that runs the
 *  same way, drawn as the strongest: two lines would lie on top of each other. */
function classDiagramChart(data: Extract<AnswerData, { kind: 'classDiagram' }>): CallGraphChart {
  const strength = { inherits: 2, holds: 1, uses: 0 };
  const lines = new Map<string, CallGraphChart['calls'][number]>();
  for (const l of data.links) {
    const [from, to] = l.kind === 'inherits' ? [l.to, l.from] : [l.from, l.to];
    const line = lines.get(`${from} ${to}`) ?? { from, to, found: true, link: l.kind, says: [] };
    line.says = [...(line.says ?? []), linkSentence(data, l)];
    if (l.kind === 'holds' && l.many) line.many = true;
    if (strength[l.kind] > strength[line.link ?? 'uses']) line.link = l.kind;
    lines.set(`${from} ${to}`, line);
  }
  const held = (at: number, variable: string) =>
    data.links.flatMap((l) =>
      l.kind === 'holds' && l.from === at && l.variable === variable
        ? [`${data.classes[l.to].className}${l.many ? ' (many)' : ''}`]
        : [],
    );
  const pending = data.classes.filter((c) => c.state !== 'existing').length;
  const n = data.classes.length;
  return {
    type: 'callGraph',
    classes: true,
    title: data.title,
    subtitle: data.subtitle,
    counts:
      `${n} ${n === 1 ? 'class' : 'classes'}` +
      (pending ? `, ${pending} with changes not applied yet` : ''),
    nodes: data.classes.map((c, i) => {
      const entry = diagramEntry(c);
      return {
        name: c.className,
        ...(c.note ? { note: c.note } : {}),
        lines: [c.superclassName ? `subclass of ${c.superclassName}` : '', c.className],
        box: {
          vars: c.instVars.map((v) => {
            const what = held(i, v);
            return what.length ? `${v}: ${what.join(', ')}` : v;
          }),
          methods: c.methods,
          state: c.state,
        },
        ...(c.isTest ? { test: true } : {}),
        ...(c.state === 'new' ? {} : { measured: classMethodsMeasured(c) }),
        ...(entry ? { opens: { kind: 'class' as const, entry } } : {}),
        ...(c.proposalTitle
          ? { proposal: { title: c.proposalTitle, className: c.className } }
          : {}),
      };
    }),
    calls: [...lines.values()],
    ...chartTour(data.tour, classDiagramPlaces(data)),
    ...colouring(data),
  };
}

function measuredMethod(m: MethodSearchResult): MeasuredMethod {
  return { className: m.className, dictName: m.dictName, isMeta: m.isMeta, selector: m.selector };
}

/** A class's methods as its diagram box lists them, a class-side one after `class `. */
function classMethodsMeasured(c: DiagramClass): MeasuredMethod[] {
  return c.methods.map((listed) => {
    const isMeta = listed.startsWith('class ');
    return {
      className: c.className,
      dictName: c.dictName,
      isMeta,
      selector: isMeta ? listed.slice('class '.length) : listed,
    };
  });
}

function colouring({ colourBy, measures, sessionId }: Colouring): Colouring {
  return {
    ...(colourBy ? { colourBy } : {}),
    ...(measures ? { measures } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

/** The methods of a call graph or class diagram that can be coloured, as they are in the stone. */
export function measurableMethods(
  data: ({ kind: 'callGraph' } & CallGraph) | ({ kind: 'classDiagram' } & ClassDiagram),
): MeasuredMethod[] {
  return data.kind === 'callGraph'
    ? data.methods.map((g) => measuredMethod(g.method))
    : data.classes.filter((c) => c.state !== 'new').flatMap(classMethodsMeasured);
}

/** The most methods a colouring lists in words. */
const MEASURE_LINES_LIMIT = 20;

/** The methods a colouring picks out, as Markdown lines, the most picked out first: for no
 *  senders only those with none. Nothing when it is not coloured. */
export function measureLines(
  data: Extract<AnswerData, { kind: 'callGraph' | 'classDiagram' }>,
): string[] {
  const { colourBy, measures } = data;
  if (!colourBy || !measures) return [];
  const read = measurableMethods(data).flatMap((m) => {
    const measure = measures[measureKey(m)];
    const value = measureValue(measure, colourBy);
    return measure && value !== undefined ? [{ key: measureKey(m), measure, value }] : [];
  });
  const unique = [...new Map(read.map((r) => [r.key, r])).values()];
  const picked = unique
    .filter((r) => colourBy !== 'unsent' || r.value > 0)
    .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const head = `Coloured by ${COLOUR_BY_WORDS[colourBy].toLowerCase()}:`;
  if (picked.length === 0) {
    const anyRead = measurableMethods(data).some((m) => measures[measureKey(m)]);
    if (!anyRead) return [head, '- nothing was read'];
    if (colourBy === 'changes') return [head, '- the method history could not be read'];
    return [head, '- every method has a sender'];
  }
  const lines = picked
    .slice(0, MEASURE_LINES_LIMIT)
    .map((r) => `- \`${r.key}\`: ${measureWords(r.measure, colourBy)}`);
  const more = picked.length - MEASURE_LINES_LIMIT;
  return [head, ...lines, ...(more > 0 ? [`- and ${more} more`] : [])];
}

/** What the assistant is told of a coloured graph's measures, after what it was shown; nothing
 *  when it is not coloured. */
export function measuredText(
  data: Extract<AnswerData, { kind: 'callGraph' | 'classDiagram' }>,
): string {
  const lines = measureLines(data);
  return lines.length ? `\n${lines.join('\n')}` : '';
}

/** A box for each class of referrer, in alphabetical order, each with an arrow to a box for the
 *  object. Too many, and the ones with the most objects are drawn. A class with one referring
 *  object shows that object. */
function referenceGraph(data: Extract<AnswerData, { kind: 'references' }>): CallGraphChart {
  const shown = data.groups
    .slice(0, REFERENCE_GRAPH_LIMIT)
    .sort((a, b) =>
      a.referrerClass.localeCompare(b.referrerClass, 'en', { sensitivity: 'base', numeric: true }),
    );
  const { target } = data;
  const nodes: CallGraphChart['nodes'] = shown.map((g) => ({
    name: g.soleOop ? `${g.referrerClass}: ${g.solePrintString ?? ''}` : g.referrerClass,
    note: `${objects(g.count)} of this class ${g.count === 1 ? 'points' : 'point'} at it`,
    lines: g.soleOop
      ? [g.referrerClass, g.solePrintString ?? '']
      : [objects(g.count), g.referrerClass],
    ...(referrerOpens(g) ? { opens: referrerOpens(g) } : {}),
    inspects: g.soleOop
      ? { oop: g.soleOop }
      : { classOop: g.referrerClassOop, targetOop: target.oop },
    inspectsClass: { oop: g.referrerClassOop, name: g.referrerClass },
  }));
  nodes.push({
    name: `${target.className}: ${target.printString}`,
    note: 'The object asked about',
    lines: [target.className, target.printString],
    inspects: { oop: target.oop },
  });
  const more = data.groups.length - shown.length;
  const classes = `${data.groups.length} ${data.groups.length === 1 ? 'class points' : 'classes point'} at it`;
  return {
    type: 'callGraph',
    title: data.title,
    counts: more > 0 ? `${classes}; the ${shown.length} with the most objects shown` : classes,
    nodes,
    calls: shown.map((_, i) => ({ from: i, to: shown.length, found: true })),
    edgeWord: 'points at',
    sessionId: data.sessionId,
  };
}

/** A box for each step of the path, the root first, each with an arrow to the step it holds.
 *  A long path's middle is folded (ROOT_PATH_FOLD_AT). */
function rootPathGraph(data: Extract<AnswerData, { kind: 'rootPath' }>): CallGraphChart {
  const { steps } = data;
  const n = steps.length;
  const nodes: CallGraphChart['nodes'] = steps.map((s, i) => {
    const slot = slotPhrase(s.via);
    return {
      name: `${s.className}: ${s.printString}`,
      note:
        n === 1
          ? 'The object asked about, itself a root'
          : i === n - 1
            ? 'The object asked about'
            : `${i === 0 ? 'The root. ' : ''}Holds ${holdsPhrase(steps, i)}`,
      lines: [slot ? `${s.className} ${slot}` : s.className, s.printString],
      inspects: { oop: s.oop },
      foldName: s.className,
    };
  });
  const fold = n >= ROOT_PATH_FOLD_AT;
  const middle = fold
    ? steps.slice(ROOT_PATH_ENDS, n - ROOT_PATH_ENDS).map((_, i) => i + ROOT_PATH_ENDS)
    : [];
  return {
    type: 'callGraph',
    title: data.title,
    counts:
      n === 1
        ? 'It is itself a root'
        : `${n} steps from a root` + (fold ? '; click the folded box to show the middle' : ''),
    nodes,
    calls: steps.slice(1).map((_, i) => ({ from: i, to: i + 1, found: true })),
    edgeWord: 'holds',
    sessionId: data.sessionId,
    foldable: { folded: middle },
  };
}

/** The most rows of a table written into the chat: a longer one is for its tab. */
export const TEXT_TABLE_ROWS = 100;

function markdownTable(columns: readonly string[], rows: readonly TableRow[]): string[] {
  // Backslashes first, so a cell's own `\|` cannot turn into an escaped bar or a cell break. A
  // line break would end the row, so it becomes a space.
  const cell = (text: string) =>
    text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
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
  const tour =
    data.kind === 'callGraph'
      ? chartTour(data.tour, callGraphPlaces(data)).tour
      : data.kind === 'classDiagram'
        ? chartTour(data.tour, classDiagramPlaces(data)).tour
        : undefined;
  if (tour) {
    lines.push('Where it happens, stop by stop:', '');
    tour.forEach((t, i) => lines.push(`${i + 1}. ${withNote(`\`${t.at}\``, t.note)}`));
    lines.push('', 'The whole diagram:', '');
  }
  if (data.kind === 'cards') {
    data.cards.forEach((c, i) => lines.push(`${i + 1}. ${withNote(methodName(c.method), c.note)}`));
    if (data.links.length) {
      lines.push('', 'The sends between them:', '');
      for (const l of data.links) {
        const unfound = l.found ? '' : " (not found in its sender's code)";
        const note = l.note ? `: ${l.note}` : '';
        lines.push(
          `- ${methodName(data.cards[l.from].method)} -> ${methodName(data.cards[l.to].method)}${note}${unfound}`,
        );
      }
    }
  } else if (data.kind === 'profile') {
    const hot = hotMethods(data);
    lines.push(`${data.samples} samples in ${data.ms} ms. Where the time goes, busiest first:`, '');
    hot.slice(0, 15).forEach((h, i) => {
      const name = h.method ? `\`${h.name}\`` : h.name;
      lines.push(
        `${i + 1}. ${name} — ${percent(h.self, data.samples)} itself, ${percent(h.total, data.samples)} with what it calls`,
      );
    });
    if (hot.length > 15) lines.push('', `…and ${hot.length - 15} more methods.`);
  } else if (data.kind === 'table' && data.panel?.kind === 'methodHistory') {
    const { sources } = data.panel;
    data.rows.forEach((r, i) => {
      lines.push(`**${data.columns.map((c, k) => `${c}: ${r.cells[k] ?? ''}`).join(' · ')}**`);
      lines.push('```smalltalk', sources[i] ?? '', '```', '');
    });
  } else if (data.kind === 'table') {
    lines.push(...markdownTable(data.columns, data.rows));
  } else if (data.kind === 'changes') {
    if (data.reason) lines.push(data.reason, '');
    for (const c of data.changes) {
      const name = isClassChange(c) ? changeName(c) : `\`${changeName(c)}\``;
      lines.push(`**${changeAction(c)}:** ${withNote(name, c.why)}`);
      const source = changeNewSource(c);
      if (source) lines.push('```smalltalk', source, '```');
      lines.push('');
    }
  } else if (data.kind === 'callGraph') {
    for (const t of callTree(data)) {
      const g = data.methods[t.at];
      const unfound = t.call && !t.call.found ? " (not found in its caller's code)" : '';
      const text = t.again
        ? `${methodName(g.method)} (see above)${unfound}`
        : withNote(methodName(g.method), g.note) + unfound;
      lines.push(`${'   '.repeat(t.depth)}- ${text}`);
    }
    const measured = measureLines(data);
    if (measured.length) lines.push('', ...measured);
  } else if (data.kind === 'sequence') {
    const frames = outermostFirst(data.frames ?? []);
    data.steps.forEach((st, i) => {
      for (const f of frames) {
        f.sections.forEach((sec, n) => {
          if (sec.first !== i) return;
          if (n > 0 && /^else$/i.test(sec.condition.trim())) lines.push('   _else:_');
          else {
            const holder = sec.holder === undefined ? undefined : data.methods[sec.holder]?.method;
            const where = holder ? ` in ${methodName(holder)}` : '';
            lines.push(`   _${n === 0 ? f.kind : 'else'} [${sec.condition}]${where}:_`);
          }
        });
      }
      if (st.waits) lines.push(`   _Then, ${st.waits}:_`);
      const from =
        st.from === undefined
          ? (data.startedBy ?? 'From outside')
          : methodName(data.methods[st.from].method);
      const unfound = st.found ? '' : " (not found in its caller's code)";
      const to = withNote(methodName(data.methods[st.to].method), st.note);
      const answers = st.answers ? `, answering ${st.answers}` : '';
      const where = st.answersQuestion ? ' **(where it happens)**' : '';
      lines.push(`${i + 1}. ${from} -> ${to}${answers}${unfound}${where}`);
      for (const f of [...frames].reverse()) {
        if (f.sections[f.sections.length - 1].last === i) lines.push(`   _end of ${f.kind}_`);
      }
    });
  } else if (data.kind === 'classDiagram') {
    data.classes.forEach((c, i) => {
      const state = { existing: '', new: 'new', changed: 'changed', deleted: 'to be deleted' };
      const about = [state[c.state], c.note].filter(Boolean).join('; ');
      lines.push(`- ${withNote(`**${c.className}**`, about)}`);
      for (const l of data.links.filter((link) => link.from === i)) {
        lines.push(`   - ${linkSentence(data, l).slice(c.className.length + 1)}`);
      }
    });
    const measured = measureLines(data);
    if (measured.length) lines.push('', ...measured);
  } else if (data.kind === 'references') {
    lines.push(
      `What points at ${aClass(data.target.className).replace(/^A/, 'a')}, ${data.target.printString}:`,
      '',
    );
    for (const g of data.groups) {
      const what = g.soleOop ? `the one object, ${g.solePrintString ?? ''}` : objects(g.count);
      lines.push(`- **${g.referrerClass}:** ${what}`);
    }
  } else if (data.kind === 'rootPath') {
    lines.push(
      data.steps.length === 1
        ? 'It is itself a root, so nothing needs to hold it:'
        : 'Why it is alive, from a root down to it:',
      '',
    );
    data.steps.forEach((s, i) => {
      const holds = holdsPhrase(data.steps, i);
      lines.push(
        `${i + 1}. **${s.className}:** ${s.printString}${holds ? `, which holds ${holds}` : ''}`,
      );
    });
  } else if (data.kind === 'object') {
    const row = (r: { label: string; value: string; className: string }) =>
      `- **${r.label}:** ${r.value} (${r.className})`;
    lines.push(`${aClass(data.className)}, which prints as:`, '```', data.printString, '```');
    if (data.slots.length > 0) lines.push('', 'Instance variables:', ...data.slots.map(row));
    if (data.items.length > 0) {
      const of = data.items.length < data.itemCount ? `the first ${data.items.length} of ` : '';
      const what = data.itemKind === 'entries' ? 'Entries' : 'Elements';
      lines.push('', `${what}, ${of}${data.itemCount}:`, ...data.items.map(row));
    }
  } else if (data.kind === 'highlights') {
    lines.push(`In ${methodName(data.method)}:`, '');
    const sourceLines = data.source.split('\n');
    for (const h of data.highlights) {
      const what = h.problem ? 'Problem' : 'Highlight';
      lines.push(`**${what}, ${h.lines.map(linesLabel).join(', ')}:** ${h.note ?? ''}`.trimEnd());
      for (const place of h.lines) {
        const label = linesLabel(place);
        if (h.lines.length > 1) lines.push(`${label[0].toUpperCase()}${label.slice(1)}:`);
        lines.push('```smalltalk', ...sourceLines.slice(place[0] - 1, place[1]), '```');
      }
      lines.push('');
    }
  } else if (data.kind === 'frames') {
    lines.push("From the top of the Debugger's stack down:", '');
    for (const f of data.frames) lines.push(`- **Frame ${f.frame}**, ${f.label}: ${f.note}`);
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
  private readonly byTitle = new Map<string, { data: AnswerData; prompt?: string }>();

  constructor(private readonly max = 100) {}

  /** Keep `data`, with the prompt it answered, so showing it again can say so too. */
  remember(data: AnswerData, prompt?: string): void {
    this.byTitle.delete(data.title);
    this.byTitle.set(data.title, { data, prompt });
    while (this.byTitle.size > this.max) {
      this.byTitle.delete(this.byTitle.keys().next().value as string);
    }
  }

  get(title: string): AnswerData | undefined {
    return this.byTitle.get(title)?.data;
  }

  /** The changes proposed from session `sessionId`, oldest first. */
  proposals(sessionId: number): Proposal[] {
    return [...this.byTitle.values()].flatMap(({ data }) =>
      data.kind === 'changes' && data.sessionId === sessionId ? [data] : [],
    );
  }

  /** The prompt the answer titled `title` answered, if it came from the chat. */
  promptFor(title: string): string | undefined {
    return this.byTitle.get(title)?.prompt;
  }
}
