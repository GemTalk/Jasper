import { readWebviewScript } from '../webviewAssets';

/** The Ask pop-up's script, which a diagram page loads before its own. */
export const askPopupJs = readWebviewScript('askPopup.js', 'assistant');

export const ASK_POPUP_CSS = `
    .ask-open { align-self: center; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 4px; padding: 3px 12px; font: inherit; cursor: pointer; }
    .ask-off .ask-open, .ask-off .card-ask { display: none; }
    .ask-open:hover, .ask-send:hover, .ask-chip:hover { background: var(--vscode-button-hoverBackground); }
    .ask-chip { position: fixed; z-index: 50; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 10px; padding: 2px 10px; font: inherit; font-size: 12px; cursor: pointer; box-shadow: 0 2px 6px var(--vscode-widget-shadow, #0004); }
    .ask-pop { position: fixed; z-index: 60; width: 420px; max-height: 70vh; display: flex; flex-direction: column; gap: 6px; padding: 8px 10px 10px; background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, #8886)); border-radius: 6px; box-shadow: 0 4px 16px var(--vscode-widget-shadow, #0005); user-select: text; }
    .ask-pop[hidden], .ask-chip[hidden], .ask-answer[hidden], .ask-chat[hidden] { display: none; }
    .ask-head { display: flex; align-items: center; }
    .ask-heading { flex: 1; font-weight: 600; }
    .ask-close, .ask-chat { background: transparent; color: inherit; border: none; font: inherit; cursor: pointer; padding: 2px 6px; }
    .ask-chat { color: var(--vscode-textLink-foreground); font-size: 12px; }
    .ask-chat:hover { text-decoration: underline; }
    .ask-box { resize: vertical; font: inherit; padding: 4px 6px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, #8886); border-radius: 3px; }
    .ask-row { display: flex; align-items: center; gap: 8px; }
    .ask-status { flex: 1; color: var(--vscode-descriptionForeground); font-size: 12px; }
    .ask-send { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 3px; padding: 3px 14px; font: inherit; cursor: pointer; }
    .ask-answer { overflow: auto; line-height: 1.45; border-top: 1px solid var(--vscode-widget-border, #8884); padding-top: 4px; }
    .ask-answer p { margin: 6px 0; }
    .ask-answer code { font-family: var(--vscode-editor-font-family, monospace); background: var(--vscode-textCodeBlock-background, #8882); padding: 0 3px; border-radius: 3px; }
`;
