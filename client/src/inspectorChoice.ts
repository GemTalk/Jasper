import * as vscode from 'vscode';

/**
 * What the Switch commands set `gemstone.inspector.preferred` to. There is no
 * `enhanced` here: the Enhanced Inspector cannot be conjured onto a session that
 * lacks its server support, so `enhanced` is only ever a synonym for `auto`.
 */
export type InspectorChoice = 'basic' | 'auto';

/** Choose where the NEXT Inspect It goes; open panels are left alone. */
export async function chooseInspector(choice: InspectorChoice): Promise<void> {
  const config = vscode.workspace.getConfiguration('gemstone');
  // A workspace value outranks the user's, so writing the user's alone would change nothing.
  const target =
    config.inspect('inspector.preferred')?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
  await config.update('inspector.preferred', choice, target);
  vscode.window.setStatusBarMessage(
    choice === 'basic'
      ? 'Inspect It now opens the basic Inspector'
      : 'Inspect It now opens the Enhanced Inspector where the session has it',
    4000,
  );
}

/** Flip between the basic Inspector and the Enhanced one, for a keybinding. */
export function toggleInspector(): Promise<void> {
  const current = vscode.workspace
    .getConfiguration('gemstone')
    .get<string>('inspector.preferred', 'basic');
  return chooseInspector(current === 'basic' ? 'auto' : 'basic');
}
