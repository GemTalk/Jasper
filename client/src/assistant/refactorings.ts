import type { FoundClass } from './queries/refactoringTarget';
import type { RenameMethodScope } from '../refactoring/queries/previewRenameMethod';
import { selectorParts } from '../refactoring/selectorShape';
import { validateNewParts } from '../refactoring/renameMethodPreview';
import { validateNewIvarName } from '../refactoring/renameInstVarPreview';
import type { RenameClassScope } from '../refactoring/queries/previewRenameClass';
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
