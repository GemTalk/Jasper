import * as vscode from 'vscode';

/** An open filter box, and the way to close it keeping what was typed. */
export interface LiveFilterBox {
  commit(): void;
}

export interface LiveFilterBoxOptions {
  /** The filter in force when the box opens; the box starts with it, and Escape puts it back. */
  initial: string | undefined;
  placeholder: string;
  /** The box's title; 'Filter' when not given. */
  title?: string;
  /** What the filter searches, said ahead of how to use the box. */
  scope?: string;
  /** Applies a filter; `undefined` clears it. Called on every keystroke. */
  apply(filter: string | undefined): void;
  /** The filter in force now, which something other than the box may have changed. */
  current(): string | undefined;
  /** Called once the box has closed, whichever way. */
  onClosed?(): void;
}

/**
 * Open VS Code's input box as a filter that applies as you type. Enter, or
 * `commit()` from a click on a result, keeps the filter; Escape puts back the
 * one from before.
 *
 * Because filtering is live, every keystroke has already changed what is shown
 * by the time the box closes, so cancelling has to be undone explicitly. VS
 * Code fires onDidHide for both Enter and Escape and onDidAccept only for
 * Enter, so the accepted flag is what tells them apart.
 *
 * `ignoreFocusOut` keeps the box open through a click elsewhere. Otherwise that
 * click hides it, hiding is the cancel path, the full list comes back under the
 * pointer before the click lands, and the click hits whichever row moved there.
 * Clicking a result is what a filter is for, so the click's own handler calls
 * `commit()` instead.
 */
export function openLiveFilterBox(options: LiveFilterBoxOptions): LiveFilterBox {
  const box = vscode.window.createInputBox();
  // What this box last applied, so the cancel path can tell its own edit from someone else's.
  let lastApplied = options.initial;
  let accepted = false;
  box.title = options.title ?? 'Filter';
  box.ignoreFocusOut = true;
  box.placeholder = options.placeholder;
  // Left unset, VS Code's prompt says nothing happens until Enter, which is wrong for a box that
  // filters on every keystroke. It deliberately doesn't name Enter, for the same reason.
  box.prompt =
    (options.scope ? options.scope + ' ' : '') +
    'Filters as you type — click a result to keep it, Escape to cancel';
  box.value = options.initial ?? '';
  box.onDidChangeValue((value) => {
    lastApplied = value.trim() || undefined;
    options.apply(lastApplied);
  });
  const accept = () => {
    accepted = true;
    box.hide();
  };
  box.onDidAccept(accept);
  box.onDidHide(() => {
    // Undo only this box's own edit. Plenty of things change the filter while the box is open
    // (selecting another class clears the Explorer's Methods filter, say); if the filter is no
    // longer what this box set, someone else owns it now. The last check keeps opening the box
    // and pressing Escape without typing from doing any work.
    if (!accepted && options.current() === lastApplied && lastApplied !== options.initial) {
      options.apply(options.initial);
    }
    options.onClosed?.();
    box.dispose();
  });
  box.show();
  return { commit: accept };
}
