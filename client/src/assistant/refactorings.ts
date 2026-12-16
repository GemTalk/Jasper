import type { FoundClass } from './queries/refactoringTarget';
import type { RenameMethodScope } from '../refactoring/queries/previewRenameMethod';
import { selectorParts } from '../refactoring/selectorShape';
import { validateNewParts } from '../refactoring/renameMethodPreview';
import { validateNewIvarName } from '../refactoring/renameInstVarPreview';
import type { RenameClassScope } from '../refactoring/queries/previewRenameClass';
import { validateNewClassVarName } from '../refactoring/renameClassVarPreview';
import type { HoistSets } from '../refactoring/queries/previewExtractSuperclass';
import type { MemberCandidates } from '../refactoring/extractSuperclassPreview';
import {
  type SignatureRow,
  buildSelector,
  buildSignatureEdit,
  duplicateArgName,
  isNoOpChange,
  validateSignatureParts,
} from '../refactoring/changeSignaturePreview';

/**
 * A refactoring the Jasper Assistant asks for. Jasper opens it exactly as the Explorer's own
 * command does, with the assistant's choices filled in; the user checks the preview and applies
 * it, or doesn't. Nothing changes in the stone until they do.
 */
export type AssistantRefactoring =
  | {
      kind: 'renameMethod';
      target: FoundClass;
      isMeta: boolean;
      selector: string;
      newSelector: string;
      scope: RenameMethodScope['kind'];
      /** Why that scope, in the assistant's words, shown in the rename editor. */
      why?: string;
    }
  | { kind: 'renameInstVar'; target: FoundClass; name: string; newName: string }
  | {
      kind: 'pushMethods';
      direction: 'up' | 'down';
      target: FoundClass;
      isMeta: boolean;
      selectors: string[];
    }
  | {
      kind: 'moveInstVar';
      direction: 'up' | 'down';
      target: FoundClass;
      name: string;
      /** Up: one superclass; down: one or more subclasses. */
      destinations: FoundClass[];
    }
  | {
      kind: 'renameClass';
      target: FoundClass;
      newName: string;
      scope: RenameClassScope['kind'];
      /** Why that scope, in the assistant's words, shown in the rename editor. */
      why?: string;
    }
  | {
      kind: 'changeSignature';
      target: FoundClass;
      isMeta: boolean;
      selector: string;
      newSelector: string;
      /** The signature editor's rows, in the new order. */
      rows: SignatureRow[];
      scope: RenameMethodScope['kind'];
      /** Why that scope, in the assistant's words, shown in the signature editor. */
      why?: string;
    }
  | { kind: 'renameClassVar'; target: FoundClass; name: string; newName: string }
  | { kind: 'addInstVar'; target: FoundClass; name: string; accessors: boolean }
  | { kind: 'removeInstVar'; target: FoundClass; name: string }
  | {
      kind: 'extractSuperclass';
      target: FoundClass;
      newName: string;
      /** Classes beside the target that move under the new superclass too. */
      siblings: string[];
      hoist: HoistSets;
    }
  | { kind: 'splitClass'; target: FoundClass; newName: string; instVars: string[] }
  | {
      kind: 'moveMethods';
      target: FoundClass;
      isMeta: boolean;
      selectors: string[];
      /** The class to move them to; the source class itself moves them to its other side. */
      destination: FoundClass;
    };

export const SCOPE_WORDS: Record<RenameMethodScope['kind'], string> = {
  class: 'this class only',
  hierarchy: 'the class and its hierarchy',
  dictionary: "the class's dictionary",
  wholeSystem: 'the whole system',
};

/** Why a new selector can't be the rename of `selector`, or undefined when it can. */
export function newSelectorProblem(selector: string, newSelector: string): string | undefined {
  if (newSelector === selector) return `#${newSelector} is the selector it already has.`;
  const problem = validateNewParts(selectorParts(newSelector), selector);
  if (!problem) return undefined;
  return problem.startsWith('A rename must keep')
    ? `${problem} A rename keeps the number of arguments; adding or removing one is a change of ` +
        'signature, which the user can do from the method in the Explorer.'
    : problem;
}

/** Why `newName` can't be the new name of instance variable `name`, or undefined when it can. */
export function newInstVarNameProblem(name: string, newName: string): string | undefined {
  if (newName.trim() === name) return `${name} is the name it already has.`;
  return validateNewIvarName(newName, name);
}

/** Why `newName` can't be the new name of class `oldName`, or undefined when it can. */
export function newClassNameProblem(oldName: string, newName: string): string | undefined {
  const name = newName.trim();
  if (name === oldName) return `${oldName} is the name it already has.`;
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
    return `${name} is not a class name: a letter, then letters, digits or underscores.`;
  }
  return undefined;
}

/** Why `newName` can't be the new name of class variable `name`, or undefined when it can. */
export function newClassVarNameProblem(name: string, newName: string): string | undefined {
  if (newName.trim() === name) return `${name} is the name it already has.`;
  return validateNewClassVarName(newName, name);
}

/** Why `name` can't be a new instance variable, or undefined when it can. Lowercase first, as the
 *  Explorer's own add asks: a capitalised identifier in a method body reads as a global. */
export function newInstVarProblem(name: string): string | undefined {
  const trimmed = name.trim();
  return /^[a-z_][A-Za-z0-9_]*$/.test(trimmed)
    ? undefined
    : `${trimmed} is not an instance-variable name: a lowercase letter or underscore, then ` +
        'letters, digits or underscores.';
}

/** Why `name` can't name a class that a superclass extraction or a class split creates. */
export function newComponentClassNameProblem(name: string): string | undefined {
  const trimmed = name.trim();
  return /^[A-Z][A-Za-z0-9_]*$/.test(trimmed)
    ? undefined
    : `${trimmed} is not a class name: an uppercase letter, then letters, digits or underscores.`;
}

/** The members a superclass extraction pulls up, or why it can't. With none named, what Jasper's
 *  own extraction ticks by default; with either kind named, exactly those, and none of the other. */
export function hoistFor(
  candidates: MemberCandidates,
  methods?: string[],
  instVars?: string[],
): HoistSets | { error: string } {
  if (methods === undefined && instVars === undefined) {
    return {
      methods: candidates.methods.filter((m) => m.defaultChecked).map((m) => m.selector),
      instVars: candidates.instVars.filter((v) => v.defaultChecked).map((v) => v.name),
    };
  }
  const movable = candidates.methods.filter((m) => m.kind !== 'unhoistable');
  for (const selector of methods ?? []) {
    const found = candidates.methods.find((m) => m.selector === selector);
    if (found?.kind === 'unhoistable') {
      // The engine's reason is a whole sentence of its own.
      return { error: found.reason ?? `#${selector} cannot be pulled up.` };
    }
    if (!found) {
      return {
        error:
          `There is no method #${selector} to pull up; the ones that can be are ` +
          `${movable.map((m) => `#${m.selector}`).join(', ') || 'none'}.`,
      };
    }
  }
  const movableVars = candidates.instVars.filter((v) => v.kind !== 'unhoistable');
  for (const name of instVars ?? []) {
    if (!movableVars.some((v) => v.name === name)) {
      return {
        error:
          `There is no instance variable ${name} to pull up; the ones that can be are ` +
          `${movableVars.map((v) => v.name).join(', ') || 'none'}.`,
      };
    }
  }
  return { methods: [...new Set(methods ?? [])], instVars: [...new Set(instVars ?? [])] };
}

/** The classes an instance variable of `className` moves to, each taken from `lineage` (its
 *  superclasses for up, its subclasses for down) so it carries the dictionary of the class that
 *  is really in the hierarchy, not of another class sharing its name; or why it can't. */
export function moveDestinationsFor(
  direction: 'up' | 'down',
  className: string,
  wanted: readonly string[],
  lineage: readonly FoundClass[],
): FoundClass[] | { error: string } {
  const kin = direction === 'up' ? 'superclass' : 'subclass';
  const kins = direction === 'up' ? 'superclasses' : 'subclasses';
  if (lineage.length === 0) {
    return { error: `${className} has no ${kins} to move it ${direction} to.` };
  }
  const found: FoundClass[] = [];
  for (const name of wanted) {
    const hit = lineage.find((c) => c.className === name);
    if (!hit) {
      return {
        error:
          `${name} is not a ${kin} of ${className}; its ${kins} are ` +
          `${andList(lineage.map((c) => c.className))}.`,
      };
    }
    found.push(hit);
  }
  return found;
}

/** The instance variables a split of `className` extracts, each once, or why it can't. */
export function splitInstVarsFor(
  className: string,
  own: string[],
  wanted: string[],
): string[] | { error: string } {
  if (own.length === 0) {
    return { error: `${className} has no instance variables of its own to extract.` };
  }
  const chosen: string[] = [];
  for (const raw of wanted) {
    const name = raw.trim();
    if (!own.includes(name)) {
      return {
        error:
          `${className} has no instance variable of its own named ${name}; its own are ` +
          `${own.join(', ')}.`,
      };
    }
    if (!chosen.includes(name)) chosen.push(name);
  }
  return chosen;
}

/** One part of the signature the assistant asks for: its keyword, and the argument it binds,
 *  either one the method has now, by name, or a new one with the value every sender passes. */
export interface WantedParameter {
  keyword: string;
  argument?: string;
  newArgument?: string;
  default?: string;
}

/** The signature editor's rows for `wanted`, and the selector they make, or why they can't be. */
export function signatureRowsFor(
  oldSelector: string,
  argNames: string[],
  wanted: WantedParameter[],
): { rows: SignatureRow[]; newSelector: string } | { error: string } {
  const rows: SignatureRow[] = [];
  const kept = new Set<string>();
  for (const w of wanted) {
    const part = w.keyword.trim();
    const takesArg = part.endsWith(':') || /^[-+*/\\~<>=&|@%,?!]+$/.test(part);
    if (w.argument !== undefined && w.newArgument !== undefined) {
      return { error: `${part} names both an argument it keeps and a new one; give one.` };
    }
    if (!takesArg) {
      if (w.argument !== undefined || w.newArgument !== undefined) {
        return { error: `${part} takes no argument.` };
      }
      rows.push({ part, hasArg: false, argName: '', defaultValue: '', originalIndex: 0 });
      continue;
    }
    if (w.argument !== undefined) {
      const index = argNames.indexOf(w.argument.trim());
      if (index < 0) {
        const now = argNames.length ? `its arguments are ${argNames.join(', ')}` : 'it has none';
        return { error: `${oldSelector} has no argument named ${w.argument.trim()}; ${now}.` };
      }
      if (kept.has(w.argument.trim())) {
        return { error: `${w.argument.trim()} is kept more than once; keep each argument once.` };
      }
      kept.add(w.argument.trim());
      rows.push({
        part,
        hasArg: true,
        argName: argNames[index],
        defaultValue: '',
        originalIndex: index + 1,
      });
    } else if (w.newArgument !== undefined) {
      const value = w.default?.trim() ?? '';
      if (value === '') {
        return {
          error:
            `${part} needs a default for its new argument: the Smalltalk every existing ` +
            'sender passes for it.',
        };
      }
      rows.push({
        part,
        hasArg: true,
        argName: w.newArgument.trim(),
        defaultValue: value,
        originalIndex: 0,
      });
    } else {
      return { error: `${part} needs an argument: one it keeps, or a new one with a default.` };
    }
  }
  const edit = buildSignatureEdit(rows);
  const problem = validateSignatureParts(edit.newParts, oldSelector, edit.permutation.length);
  if (problem) return { error: problem };
  const dupe = duplicateArgName(edit.newArgNames);
  if (dupe) return { error: `Two arguments would be named ${dupe}.` };
  if (isNoOpChange(edit.newParts, edit.permutation, oldSelector)) {
    return { error: `That leaves the signature of ${oldSelector} unchanged.` };
  }
  return { rows, newSelector: buildSelector(edit.newParts) };
}

function methods(className: string, isMeta: boolean, selectors: string[]): string {
  const owner = `${className}${isMeta ? ' class' : ''}`;
  return selectors.length === 1
    ? `${owner}>>${selectors[0]}`
    : `${selectors.length} methods of ${owner} (${selectors.map((s) => `#${s}`).join(', ')})`;
}

/** "a", "a and b", "a, b and c". */
function andList(items: string[]): string {
  return items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The refactoring in a phrase: "the rename of Order>>total to #sum, in the whole system". */
export function describeRefactoring(r: AssistantRefactoring): string {
  switch (r.kind) {
    case 'renameMethod':
      return (
        `the rename of ${methods(r.target.className, r.isMeta, [r.selector])} to ` +
        `#${r.newSelector}, in ${SCOPE_WORDS[r.scope]}`
      );
    case 'renameInstVar':
      return `the rename of instance variable ${r.name} of ${r.target.className} to ${r.newName}`;
    case 'pushMethods':
      return (
        `the push ${r.direction === 'up' ? 'up to the superclass' : 'down into the subclasses'} ` +
        `of ${methods(r.target.className, r.isMeta, r.selectors)}`
      );
    case 'moveInstVar':
      return (
        `the move of instance variable ${r.name} ${r.direction} from ${r.target.className} to ` +
        r.destinations.map((d) => d.className).join(', ')
      );
    case 'renameClass':
      return `the rename of class ${r.target.className} to ${r.newName}, in ${SCOPE_WORDS[r.scope]}`;
    case 'changeSignature':
      return (
        `the change of ${methods(r.target.className, r.isMeta, [r.selector])} to ` +
        `#${r.newSelector}, in ${SCOPE_WORDS[r.scope]}`
      );
    case 'renameClassVar':
      return `the rename of class variable ${r.name} of ${r.target.className} to ${r.newName}`;
    case 'addInstVar':
      return (
        `the addition of instance variable ${r.name}${r.accessors ? ', with accessors,' : ''} ` +
        `to ${r.target.className}`
      );
    case 'removeInstVar':
      return `the removal of instance variable ${r.name} from ${r.target.className}`;
    case 'extractSuperclass': {
      const classes = [r.target.className, ...r.siblings];
      const members = [...r.hoist.methods.map((m) => `#${m}`), ...r.hoist.instVars];
      return (
        `the extraction of superclass ${r.newName} above ${andList(classes)}` +
        (members.length ? `, pulling up ${andList(members)}` : '')
      );
    }
    case 'splitClass':
      return (
        `the split of ${r.target.className}, moving ${andList(r.instVars)} into a new class ` +
        r.newName
      );
    case 'moveMethods':
      return r.destination.className === r.target.className
        ? `the move of ${methods(r.target.className, r.isMeta, r.selectors)} to the ` +
            `${r.isMeta ? 'instance' : 'class'} side`
        : `the move of ${methods(r.target.className, r.isMeta, r.selectors)} to ` +
            r.destination.className;
  }
}

/** What the assistant is told once Jasper has opened the refactoring, or will open it. */
export function refactoringReply(r: AssistantRefactoring, whenAnswered?: string): string {
  const what = describeRefactoring(r);
  const opened = whenAnswered
    ? `Jasper will open ${what} ${whenAnswered}`
    : `Jasper opened ${what}`;
  const scope =
    r.kind === 'renameMethod' || r.kind === 'renameClass' || r.kind === 'changeSignature'
      ? ' Tell the user in a sentence which scope you chose and why; they can change it, and ' +
        'anything else you filled in, before the preview.'
      : '';
  return (
    `${opened}, as a preview for the user to check and apply. Nothing has changed yet, and ` +
    `nothing changes unless they apply it.${scope}`
  );
}

/** What the assistant is told when there is nothing in the session to undo. */
export const NOTHING_TO_UNDO =
  'There is nothing to undo in this session: undo covers the edits and refactorings made since ' +
  'it connected.';

/** What the assistant is told once Jasper has opened the undo of `entry`, or will open it. */
export function undoReply(entry: { kind: string; label: string }, whenAnswered?: string): string {
  const what = `the undo of "${entry.label}"`;
  const opened = whenAnswered
    ? `Jasper will open ${what} ${whenAnswered}`
    : `Jasper opened ${what}`;
  return entry.kind === 'refactoring'
    ? `${opened}: a preview of what it reverses, for the user to check and apply. Nothing is ` +
        'undone unless they apply it.'
    : `${opened}: Jasper asks the user to confirm it first. Nothing is undone unless they ` +
        'confirm it.';
}
