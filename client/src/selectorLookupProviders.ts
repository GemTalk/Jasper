import * as vscode from 'vscode';
import { SessionManager } from './sessionManager';
import { ClassNameSource, SelectorResolver } from './selectorProviders';
import { GemStoneHoverProvider } from './gemstoneHoverProvider';
import { GemStoneDefinitionProvider } from './gemstoneDefinitionProvider';
import { ImplementorsCache } from './implementorsCache';
import { onDidChangeMethods } from './methodsChanged';

/**
 * The selector hover and Go to Definition, sharing one implementors cache and the given class
 * list: a Ctrl+hover runs both, and each would otherwise scan the image for itself.
 * `disposables` stops both listening for method changes.
 */
export function createSelectorLookupProviders(
  sessionManager: SessionManager,
  selectorResolver: SelectorResolver,
  classNames: ClassNameSource,
  methodsChanged: vscode.Event<unknown> = onDidChangeMethods,
): {
  hover: GemStoneHoverProvider;
  definition: GemStoneDefinitionProvider;
  disposables: vscode.Disposable[];
} {
  const implementors = new ImplementorsCache(methodsChanged);
  const shared = { implementors, classNames };
  const hover = new GemStoneHoverProvider(sessionManager, selectorResolver, methodsChanged, shared);
  const definition = new GemStoneDefinitionProvider(sessionManager, selectorResolver, shared);
  return { hover, definition, disposables: [hover, implementors] };
}
