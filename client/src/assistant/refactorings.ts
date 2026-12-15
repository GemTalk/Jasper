import type { FoundClass } from './queries/refactoringTarget';
import type { RenameMethodScope } from '../refactoring/queries/previewRenameMethod';
import { selectorParts } from '../refactoring/selectorShape';
import { validateNewParts } from '../refactoring/renameMethodPreview';
import { validateNewIvarName } from '../refactoring/renameInstVarPreview';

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
    r.kind === 'renameMethod'
      ? ' Tell the user in a sentence which scope you chose and why; they can change it, and the ' +
        'new name, before the preview.'
      : '';
  return (
    `${opened}, as a preview for the user to check and apply. Nothing has changed yet, and ` +
    `nothing changes unless they apply it.${scope}`
  );
}
