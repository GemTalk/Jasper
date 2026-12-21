import * as vscode from 'vscode';
import { DesktopRegistration, replaceClaudeDesktopConfig } from './mcpSocketServer';

const SETTING_SECTION = 'jasper.mcp';
const SETTING_KEY = 'warnWhenClaudeDesktopConfigUnreadable';
const SETTING = `${SETTING_SECTION}.${SETTING_KEY}`;
const OPEN_FILE = 'Open File';
const REPLACE_IT = 'Replace It';
const DONT_WARN_AGAIN = "Don't Warn Again";

export interface UnreadablePromptDeps {
  configPath: string;
  /** What Jasper's reader found wrong with the file, in its own words. */
  problem: string;
  isWarningOn: () => boolean;
  turnWarningOff: () => Thenable<void>;
  showWarningMessage: (message: string, ...items: string[]) => Thenable<string | undefined>;
  showInformationMessage: (message: string) => Thenable<unknown>;
  showErrorMessage: (message: string) => Thenable<unknown>;
  openFile: (filePath: string) => Thenable<unknown>;
  /** Keeps a copy of the file and writes a fresh one; answers where the copy is, or no copy
   *  when the file had been fixed and was only added to. */
  replaceFile: () => { keptPath?: string };
}

/** Shown on every start while the file can't be read: a warning shown only once is easy to
 *  miss, and the user would then never learn why Claude Desktop has no Jasper tools. */
export async function promptAboutUnreadableDesktopConfig(
  deps: UnreadablePromptDeps,
): Promise<void> {
  if (!deps.isWarningOn()) return;

  const choice = await deps.showWarningMessage(
    `Jasper couldn't read Claude Desktop's settings file (${deps.problem}), so it left it ` +
      "as it is and didn't add its MCP server there. " +
      'If you use Claude Desktop, click Open File, fix the file, then reload the window ' +
      '(Developer: Reload Window) so Jasper adds its server. ' +
      "If you don't use Claude Desktop, click Replace It: Jasper keeps a copy of the old file " +
      'and writes a new one.',
    OPEN_FILE,
    REPLACE_IT,
    DONT_WARN_AGAIN,
  );
  if (choice === OPEN_FILE) {
    try {
      await deps.openFile(deps.configPath);
    } catch (err) {
      await deps.showErrorMessage(
        `Couldn't open Claude Desktop's settings file: ${(err as Error).message}`,
      );
    }
  } else if (choice === REPLACE_IT) {
    try {
      const { keptPath } = deps.replaceFile();
      await deps.showInformationMessage(
        keptPath === undefined
          ? "Claude Desktop's settings file can be read now, so Jasper added its server beside " +
              'the others and replaced nothing.'
          : `Replaced Claude Desktop's settings file. The old one is kept at ${keptPath}.`,
      );
    } catch (err) {
      await deps.showErrorMessage(
        `Couldn't replace Claude Desktop's settings file, so it is unchanged: ${(err as Error).message}`,
      );
    }
  } else if (choice === DONT_WARN_AGAIN) {
    try {
      await deps.turnWarningOff();
    } catch (err) {
      await deps.showErrorMessage(
        `Couldn't turn off the warning about Claude Desktop's settings file: ${(err as Error).message}`,
      );
      return;
    }
    await deps.showInformationMessage(
      `Jasper won't warn about Claude Desktop's settings file again. To turn the warning back ` +
        `on, set ${SETTING} to true.`,
    );
  }
}

export function buildUnreadablePromptDeps(
  configPath: string,
  problem: string,
  extensionPath: string,
  socketPath: string,
): UnreadablePromptDeps {
  return {
    configPath,
    problem,
    isWarningOn: () =>
      vscode.workspace.getConfiguration(SETTING_SECTION).get<boolean>(SETTING_KEY, true),
    turnWarningOff: () =>
      vscode.workspace
        .getConfiguration(SETTING_SECTION)
        .update(SETTING_KEY, false, vscode.ConfigurationTarget.Global),
    showWarningMessage: (message, ...items) => vscode.window.showWarningMessage(message, ...items),
    showInformationMessage: (message) => vscode.window.showInformationMessage(message),
    showErrorMessage: (message) => vscode.window.showErrorMessage(message),
    openFile: async (filePath) =>
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(filePath)),
    replaceFile: () => replaceClaudeDesktopConfig(extensionPath, socketPath),
  };
}

/** Logs what registering with Claude Desktop did, and warns when its file couldn't be read. */
export function reportClaudeDesktopRegistration(
  result: DesktopRegistration,
  deps: { log: (text: string) => void; warnUnreadable: (problem: string) => void },
): void {
  if (result.skipped === 'not-installed') {
    deps.log(
      `Claude Desktop's folder for ${result.path} doesn't exist; skipping Claude Desktop MCP registration.`,
    );
  } else if (result.skipped === 'unreadable') {
    deps.log(
      `Claude Desktop config at ${result.path} is unreadable (${result.problem}); left it as it is and skipped Claude Desktop MCP registration.`,
    );
    deps.warnUnreadable(result.problem);
  } else {
    deps.log(
      `Claude Desktop MCP config: ${result.path}${result.updated ? ' (updated)' : ' (unchanged)'}`,
    );
  }
}

export const __test = { SETTING, OPEN_FILE, REPLACE_IT, DONT_WARN_AGAIN };
