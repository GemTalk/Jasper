/**
 * The refactorings and undos the Jasper Assistant starts. Like everything its tools show, each
 * waits for the answer to end (heldDisplay.ts), so what it found when the tool ran can have moved
 * on by the time it runs.
 */
import type { HeldDisplay } from './heldDisplay';
import {
  AssistantRefactoring,
  NOTHING_TO_UNDO,
  describeRefactoring,
  refactoringReply,
  undoReply,
} from './refactorings';

export interface AssistantActionDeps {
  selectedSessionId(): number | undefined;
  held: Pick<HeldDisplay, 'show'>;
  whenAnswered: string;
  /** Runs a VS Code command, settling only when the user is done with what it opens. */
  run(command: string, ...args: unknown[]): PromiseLike<unknown>;
  showError(message: string): void;
  /** The entry Undo would reverse next in session `sessionId`. */
  peekUndo(sessionId: number): { id: number; kind: string; label: string } | undefined;
}

const NOT_SELECTED =
  'The session the assistant works in is not the one selected in Jasper, so Jasper ';

const STILL_SELECTED = (what: string) =>
  `Jasper did not ${what}: the session the assistant worked in is no longer the selected one.`;

export function assistantActions(deps: AssistantActionDeps) {
  // An undo waiting for the answer to end. A second would name the same newest change, and the
  // two would then race for it.
  let undoWaiting = false;
  return {
    /** Open `refactoring`'s preview, as the Explorer's own command does. */
    async startRefactoring(refactoring: AssistantRefactoring, sessionId: number): Promise<string> {
      // The Explorer's refactorings run on the selected session; the classes were found in
      // `sessionId`, so the two must be one.
      if (deps.selectedSessionId() !== sessionId) {
        throw new Error(`${NOT_SELECTED}cannot open the refactoring. Ask the user to select it.`);
      }
      return await deps.held.show(
        async () => {
          // The refactoring opens on the selected session, with dictionaries found in this one.
          if (deps.selectedSessionId() !== sessionId) {
            deps.showError(STILL_SELECTED(`open ${describeRefactoring(refactoring)}`));
            return refactoringReply(refactoring);
          }
          // Not awaited: it settles only when the user applies or closes the preview.
          deps
            .run('gemstone.explorer.refactorForAssistant', refactoring)
            .then(undefined, (e: unknown) => {
              const message = e instanceof Error ? e.message : String(e);
              deps.showError(`Could not open ${describeRefactoring(refactoring)}: ${message}`);
            });
          return refactoringReply(refactoring);
        },
        refactoringReply(refactoring, deps.whenAnswered),
      );
    },

    /** Undo the newest change in `sessionId`, as Jasper's own Undo does. */
    async undoLast(sessionId: number): Promise<string> {
      // Jasper's Undo works on the selected session.
      if (deps.selectedSessionId() !== sessionId) {
        throw new Error(`${NOT_SELECTED}cannot undo in it. Ask the user to select it.`);
      }
      if (undoWaiting) {
        throw new Error(
          'An undo is already waiting for this answer to end, and Jasper undoes one change at a ' +
            'time: ask the user to say "undo that" again once it is done.',
        );
      }
      const entry = deps.peekUndo(sessionId);
      if (!entry) return NOTHING_TO_UNDO;
      undoWaiting = true;
      return await deps.held.show(
        async () => {
          undoWaiting = false;
          if (deps.selectedSessionId() !== sessionId) {
            deps.showError(STILL_SELECTED(`undo "${entry.label}"`));
            return undoReply(entry);
          }
          if (deps.peekUndo(sessionId)?.id !== entry.id) {
            deps.showError(
              `Jasper did not undo "${entry.label}": a newer change has been made since the ` +
                'assistant named it. Use Undo to take back the newest one.',
            );
            return undoReply(entry);
          }
          // Not awaited: it settles only when the user applies, confirms or closes it.
          deps.run('gemstone.undoLast').then(undefined, (e: unknown) => {
            const message = e instanceof Error ? e.message : String(e);
            deps.showError(`Could not undo: ${message}`);
          });
          return undoReply(entry);
        },
        undoReply(entry, deps.whenAnswered),
      );
    },
  };
}
