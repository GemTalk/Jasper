import * as vscode from 'vscode';
import { MethodUriRef, parseMethodUri, parseUri } from './gemstoneFileSystemProvider';

/**
 * The language ids Jasper assigns to the documents it opens, and the rule that
 * picks between them.
 *
 * Why a method editor has a language of its own
 * ---------------------------------------------
 * `contributes.breakpoints` names a *language*, and VS Code offers the
 * breakpoint gutter wherever that language is — it gives no way to narrow the
 * offer by URI scheme or document. Jasper shows GemStone Smalltalk in five
 * kinds of document, and only one of them, the source of a compiled method
 * behind a `gemstone://` URI, can carry a breakpoint: a GemStone breakpoint is
 * a step point in a compiled method, so there is nothing in a workspace, a
 * `.gst` file, or the debugger's read-only source views for one to attach to.
 *
 * With a single language id the gutter was offered in all five and had to be
 * withdrawn after the click — the dot appeared, a warning fired, the dot
 * vanished. Splitting the method editors onto `gemstone-method` and naming only
 * that id in `contributes.breakpoints` means the gutter is never offered
 * anywhere else, so there is nothing to refuse.
 *
 * Both ids are GemStone Smalltalk and are treated as such throughout: the
 * grammar, the `editor/context` `when` clauses, the language client's document
 * selector and the per-language editor defaults all name the pair. The split is
 * about where a breakpoint may be offered, and nothing else.
 *
 * One other registration does follow it, because it wanted this line all along:
 * the Refactor… code actions, which every RB command refuses outside a compiled
 * method anyway (see the registration in client/src/extension.ts).
 */

/** Smalltalk that is not the source of a compiled method: a workspace, a `.gst` file, the debugger's read-only source. */
export const SMALLTALK_LANGUAGE = 'gemstone-smalltalk';

/** The source of a compiled method, behind a `gemstone://` URI — the only document a breakpoint can be set in. */
export const METHOD_LANGUAGE = 'gemstone-method';

/** A class comment is prose, not code: it word-wraps and is not highlighted as Smalltalk. */
export const CLASS_COMMENT_LANGUAGE = 'gemstone-class-comment';

/**
 * The languages Jasper has ever contributed a breakpoint gutter for: the two
 * halves of the split, `gemstone-smalltalk` and `gemstone-method`.
 *
 * Not "the Smalltalk languages", and deliberately not every GemStone document: a
 * Topaz `.gs` file and a Tonel `.st` file are GemStone Smalltalk source too, and
 * are out. The question this answers is narrower than the family — "did a
 * breakpoint here come from an offer of *ours*?" — and only the ids listed here
 * have ever been offered one, so those are the only ones there is anything of
 * ours to take back. A breakpoint on a Topaz or Tonel file came from somewhere
 * else and is left where it is.
 *
 * `gemstone-smalltalk` stays on the list after the split because the gutter was
 * offered for it until this release, so a breakpoint VS Code restores from
 * before it is still ours to withdraw.
 */
export const BREAKPOINT_GUTTER_LANGUAGES = [SMALLTALK_LANGUAGE, METHOD_LANGUAGE] as const;

/**
 * The source of a compiled method behind `uri` — the one document a GemStone
 * breakpoint can be armed on — or null for anything else.
 *
 * A saved, compiled method (`parseUri` kind `method`) that is not an override
 * *diff view*. Everything else behind the scheme has no compiled method to hold
 * a step point — a class definition, a `new-method` template that has never been
 * compiled, a `new-class` template — and the read-only diff view shows two
 * versions of a method at once, so a line in it does not name one.
 *
 * This is the single statement of that rule. Both the language a document is
 * given and `BreakpointManager`'s use of it (`applyToUri` arms only here, and
 * `refuseOutsideMethodSource` takes back one set on any other Jasper document) are
 * derived from this one function — `applyToUri` needs the parsed method itself,
 * which is why the rule answers with it rather than a boolean — so the gutter is
 * offered exactly where a breakpoint can be armed, and there is no second copy
 * of the predicate to drift from this one.
 */
export function methodSourceRef(uri: vscode.Uri): MethodUriRef | null {
  const method = parseMethodUri(uri); // null unless scheme is gemstone and kind is 'method'
  return method !== null && !method.diffView ? method : null;
}

/** Whether `uri` is the source of a compiled method (see methodSourceRef). */
export function isMethodSourceUri(uri: vscode.Uri): boolean {
  return methodSourceRef(uri) !== null;
}

/**
 * Whether `uri` is a class-definition editor.
 *
 * Asked by the formatting middleware, which has to refuse Format Document on a
 * definition by hand: the language server advertises `documentFormattingProvider`
 * as one boolean for every document it serves, so it cannot decline per URI, and a
 * definition shares `gemstone-smalltalk` with workspaces, `.gst` files and
 * new-method editors — all of which format — so the document selector cannot
 * separate it either. A class comment needs none of this: its own
 * `gemstone-class-comment` language keeps it out of the selector entirely, so VS
 * Code never offers the command there.
 */
export function isClassDefinitionUri(uri: vscode.Uri): boolean {
  try {
    return parseUri(uri).kind === 'definition';
  } catch {
    return false; // unrecognized URI — not a definition
  }
}

/**
 * The language id for a `gemstone://` document.
 *
 * A class comment is prose. A compiled method's source gets the language that
 * `contributes.breakpoints` names. Everything else behind the scheme is
 * Smalltalk source with nothing to arm, so it is offered no gutter — as is an
 * unrecognized URI, which has no compiled method either.
 */
export function gemstoneDocumentLanguage(uri: vscode.Uri): string {
  let kind: string;
  try {
    kind = parseUri(uri).kind;
  } catch {
    return SMALLTALK_LANGUAGE; // unrecognized URI — treat as plain source
  }
  if (kind === 'comment') return CLASS_COMMENT_LANGUAGE;
  return isMethodSourceUri(uri) ? METHOD_LANGUAGE : SMALLTALK_LANGUAGE;
}

/** Language changes under way, by document URI. */
const changingLanguage = new Map<string, Promise<vscode.TextDocument>>();

/**
 * `doc` under its `gemstoneDocumentLanguage`, changing it only when it differs. Changing a
 * document's language makes VS Code close and reopen it, and rebuild any editor showing it, so a
 * document that already has the right language is left alone.
 *
 * A change already under way for the same document is joined, not repeated. VS Code makes the
 * change by taking a reference to the document and releasing it at once; when nothing else holds
 * the document (a Go to Definition preview has let go of it), that reference reads it afresh as
 * plain text, which reports it opened again. Starting another change then would repeat this
 * forever, re-reading the document from the stone each time.
 */
export async function withGemstoneLanguage(doc: vscode.TextDocument): Promise<vscode.TextDocument> {
  const language = gemstoneDocumentLanguage(doc.uri);
  if (doc.languageId === language) return doc;
  const key = doc.uri.toString();
  const underWay = changingLanguage.get(key);
  if (underWay) return await underWay;
  // Recorded before VS Code is asked, so an open reported while asking already finds it.
  const change = Promise.resolve().then(() =>
    vscode.languages.setTextDocumentLanguage(doc, language),
  );
  changingLanguage.set(key, change);
  try {
    return await change;
  } finally {
    changingLanguage.delete(key);
  }
}

/**
 * The documents the GCI-backed Definition and Hover providers are registered for —
 * editors holding GemStone source that a live session can be asked about. Completion
 * takes these and notebook cells (`COMPLETION_SELECTORS`).
 *
 * Exported for countSurfaces.test.ts, which pins where the senders/implementors
 * counts must be served.
 */
export const GCI_PROVIDER_SELECTORS: vscode.DocumentFilter[] = [
  { scheme: 'gemstone', language: SMALLTALK_LANGUAGE },
  { scheme: 'gemstone', language: METHOD_LANGUAGE },
  { scheme: 'untitled', language: SMALLTALK_LANGUAGE },
  { scheme: 'file', language: SMALLTALK_LANGUAGE },
  { scheme: 'file', language: 'gemstone-topaz' },
  { scheme: 'file', language: 'gemstone-tonel' },
];

/** `GCI_PROVIDER_SELECTORS`, and the Smalltalk cells of a notebook. */
export const COMPLETION_SELECTORS: vscode.DocumentFilter[] = [
  ...GCI_PROVIDER_SELECTORS,
  { scheme: 'vscode-notebook-cell', language: SMALLTALK_LANGUAGE },
];
