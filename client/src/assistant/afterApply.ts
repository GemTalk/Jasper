/**
 * What Jasper shows once the user applies a proposal: the classes it created, as the Jasper
 * Assistant would have shown them had it compiled them itself, or else the method it changed.
 * The assistant proposes them instead, so they do not exist until the user applies them, long
 * after its answer ended.
 */
import type { QueryExecutor } from '../queries/types';
import type { McpUiHooks } from '../mcpTools';
import { compareMethods } from '../methodOrder';
import { Proposal, ProposedChange } from './proposedChanges';
import { classesFromCode } from './queries/classesFromCode';
import { classMethodsCode } from './queries/classMethodsCode';
import { methodsFromCode } from './queries/methodsFromCode';
import { MethodNote, startingPointNotes, startingPoints } from './queries/startingPoints';
import { checkExample } from './queries/checkExample';
import { classLookupExpr } from '../queries/util';

export type AfterApplyHooks = Pick<
  McpUiHooks,
  'showClass' | 'showClassList' | 'showMethodList' | 'showExample' | 'maxMethods'
> & {
  /** Read the GemStone Explorer's panes again. */
  refreshExplorer(): void;
  /** Show a moved class in the GemStone Explorer, in `dictName`, with `category` selected when
   *  the move gave it one. */
  revealMovedClass(className: string, dictName: string, category?: string): Promise<void>;
  /** Select a method in the GemStone Explorer. */
  revealMethod(
    className: string,
    selector: string,
    isMeta: boolean,
    dictName: string,
  ): Promise<void>;
  /** Whether the user has "Show results in Jasper" ticked in the Assistant. */
  showsResults(): boolean;
  /** `read` run once the session is free, and again if a busy session refused it. */
  whenFree<T>(read: () => T): Promise<T>;
};

/** The classes `applied` created: definitions of classes that were not there before. */
export function createdClasses(
  applied: readonly ProposedChange[],
): { className: string; dictName: string }[] {
  return applied.flatMap((c) =>
    c.kind === 'classDefinition' && !c.oldSource
      ? [{ className: c.className, dictName: c.dictName }]
      : [],
  );
}

/**
 * Show the classes `applied` created: one in the Explorer with its methods listed, several in a
 * list each with its methods. The proposal's example is not opened here: the proposal's tab
 * offers it (showProposalExample) once everything is applied. When it created no class, show the
 * class it moved, or else select the first method it added or changed. After a deletion or a
 * move, read the Explorer again first; that is all it does when the user has turned off
 * "Show results in Jasper".
 */
export async function showWhatApplyCreated(
  execute: QueryExecutor,
  ui: AfterApplyHooks,
  proposal: Proposal,
  applied: readonly ProposedChange[],
): Promise<void> {
  // A save refreshes the Explorer itself; a deletion or a move goes round it.
  if (
    applied.some(
      (c) => c.kind === 'deleteMethod' || c.kind === 'deleteClass' || c.kind === 'moveClass',
    )
  ) {
    ui.refreshExplorer();
  }
  if (!ui.showsResults()) return;
  const created = createdClasses(applied);
  if (created.length === 0) {
    const moved = applied.find((c) => c.kind === 'moveClass');
    if (moved?.kind === 'moveClass') {
      await ui.revealMovedClass(
        moved.className,
        moved.toDictName ?? moved.dictName,
        moved.toCategory,
      );
      return;
    }
    const changed = applied.find((c) => c.kind === 'method');
    if (changed?.kind === 'method') {
      await ui.revealMethod(changed.className, changed.selector, changed.isMeta, changed.dictName);
    }
    return;
  }
  // Every read before anything is shown, so a retried read cannot show a class twice.
  const { classes, methods, notes } = await ui.whenFree(() => {
    const classes = classesFromCode(
      execute,
      `{ ${created.map((c) => classLookupExpr(c.className, c.dictName)).join('. ')} }`,
    );
    const { methods } = methodsFromCode(execute, classMethodsCode(classes), ui.maxMethods());
    methods.sort(compareMethods);
    const notes = new Map<string, MethodNote>();
    for (const c of classes) {
      const found = startingPoints(execute, c.className, c.dictName);
      if (found) for (const [k, v] of startingPointNotes(found)) notes.set(k, v);
    }
    return { classes, methods, notes };
  });
  if (classes.length === 1) {
    const [only] = classes;
    await ui.showClass(only.className, only.dictName);
    if (methods.length > 0) {
      await ui.showMethodList(`Methods created in ${only.className}`, methods, undefined, notes);
    }
  } else if (classes.length > 1) {
    await ui.showClassList(`Classes created for ${proposal.title}`, classes, methods, notes);
  }
}

/** Open `proposal`'s example in a Workspace, checked against the stone, with what is wrong with
 *  it said at its top. Offered once everything it proposes is applied, so its classes exist. */
export async function showProposalExample(
  execute: QueryExecutor,
  ui: Pick<AfterApplyHooks, 'showExample' | 'whenFree'>,
  proposal: Proposal,
): Promise<void> {
  const example = proposal.example;
  if (!example) return;
  const problems = await ui.whenFree(() => checkExample(execute, example.code));
  const warning = problems.length
    ? `"Jasper found problems in this example: ${problems.join(' ').replace(/"/g, '""')}"\n\n`
    : '';
  await ui.showExample(example.className, warning + example.code);
}
