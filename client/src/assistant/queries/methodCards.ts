import {
  methodSerialization,
  parseMethodSearchResults,
  type MethodSearchResult,
} from '../../queries/methodSearch';
import type { NbQueryExecutor, QueryExecutor } from '../../queries/types';
import { classLookupExpr, escapeString, isValidSelector } from '../../queries/util';
import { classOrganizerExpr } from '../../queries/classOrganizer';
import { parseMethodRef, sendsCode } from './callGraph';
import { findFocus, trailMethods } from './trail';

/** The most cards the Assistant lays out at once; the user can open more by following sends. */
export const CARDS_LIMIT = 20;

/** The most methods offered when a selector the user follows has more than one implementor. */
export const IMPLEMENTORS_OFFERED = 40;

/** A card as the Assistant names it. */
export interface NamedCard {
  method: string;
  note?: string;
  /** The code in the method the note is about, copied from its source. */
  focus?: string;
}

/** A line between two cards as the Assistant names it, by their methods. */
export interface NamedLink {
  from: string;
  to: string;
  note?: string;
}

/** A method on the canvas: its source, read when the card was made, and the selectors its
 *  compiled code sends, which are what a click in the card can follow. */
export interface MethodCard {
  method: MethodSearchResult;
  source: string;
  sends: string[];
  note?: string;
  /** Where the note's code is in `source`, as UTF-16 offsets. */
  focus?: { start: number; end: number };
}

/** A line from one card to another, by their places; `found` is whether the first card's
 *  compiled code sends the second one's selector. */
export interface CardLink {
  from: number;
  to: number;
  note?: string;
  found: boolean;
}

export interface MethodCards {
  cards: MethodCard[];
  links: CardLink[];
}

const SEPARATOR = 30; // Character withValue: the ASCII record separator, never in a selector.

/** Smalltalk answering, for each of `methods`, the selectors its compiled code sends (sorted,
 *  space-separated), a line feed, then its source; cards are separated by SEPARATOR. A method
 *  that is gone answers nothing between its separators. It writes to a Unicode7 stream, which
 *  widens itself for a source with characters past ASCII, as methodSerialization does. */
export function cardsCode(methods: readonly MethodSearchResult[]): string {
  const reads = methods.map((m) => {
    const sel = `#'${escapeString(m.selector)}'`;
    const beh = m.isMeta ? 'c class' : 'c';
    const at =
      m.environmentId === 0
        ? `compiledMethodAt: ${sel} otherwise: nil`
        : `compiledMethodAt: ${sel} environmentId: ${m.environmentId} otherwise: nil`;
    return (
      `[(${classLookupExpr(m.className, m.dictName)}) ifNotNil: [:c | ${beh} ${at}]] ` +
      `on: Error do: [:e | nil]`
    );
  });
  return `| out |
out := WriteStream on: Unicode7 new.
{ ${reads.join('.\n  ')} } doWithIndex: [:m :i |
  i > 1 ifTrue: [out nextPut: (Character withValue: ${SEPARATOR})].
  m isNil ifFalse: [
    ([m _selectorPool] on: Error do: [:e | #()]) asSortedCollection
      do: [:s | out nextPutAll: s] separatedBy: [out space].
    out lf; nextPutAll: m sourceString]].
out contents`;
}

/** Each method's source and sends, as cardsCode wrote them, in order; undefined for a method
 *  that is gone. */
export function parseCards(
  raw: string,
  count: number,
): ({ source: string; sends: string[] } | undefined)[] {
  const parts = count === 0 ? [] : raw.split(String.fromCharCode(SEPARATOR));
  return Array.from({ length: count }, (_, i) => {
    const part = parts[i] ?? '';
    const lf = part.indexOf('\n');
    if (part === '' || lf < 0) return undefined;
    const sends = part.slice(0, lf).split(' ').filter(Boolean);
    return { source: part.slice(lf + 1), sends };
  });
}

/** Read one card for `method`, without blocking: undefined when the method is gone. */
export async function readCard(
  execute: NbQueryExecutor,
  method: MethodSearchResult,
): Promise<MethodCard | undefined> {
  const [read] = parseCards(await execute(cardsCode([method])), 1);
  return read && { method, ...read };
}

/** The methods that implement `selector`, without blocking: those of `near`'s class and its
 *  superclasses first, nearest first, as a send to `self` or `super` would find them, then the
 *  rest by class name. */
export async function implementorsNear(
  execute: NbQueryExecutor,
  selector: string,
  near?: MethodSearchResult,
): Promise<MethodSearchResult[]> {
  if (!isValidSelector(selector)) return [];
  const rank = near
    ? `home := (${classLookupExpr(near.className, near.dictName)}) ifNotNil: [:c | ${near.isMeta ? 'c class' : 'c'}].
chain := OrderedCollection new.
[home notNil] whileTrue: [chain add: home. home := home superclass].
methods := methods asSortedCollection: [:a :b | | i j |
  i := chain indexOf: a inClass. j := chain indexOf: b inClass.
  (i > 0 and: [j > 0]) ifTrue: [i <= j] ifFalse: [
    (i > 0) | (j > 0) ifTrue: [i > 0] ifFalse: [a inClass name <= b inClass name]]].
methods := methods asArray.`
    : '';
  const code = `| methods stream limit classDict sl home chain |
methods := (${classOrganizerExpr(0)} implementorsOf: #'${escapeString(selector)}') asArray.
${rank}
${methodSerialization(0, IMPLEMENTORS_OFFERED)}`;
  return parseMethodSearchResults(await execute(code)).filter((m) => m.dictName !== '');
}

function sameMethod(a: MethodSearchResult, b: MethodSearchResult): boolean {
  return (
    a.dictName === b.dictName &&
    a.className === b.className &&
    a.isMeta === b.isMeta &&
    a.selector === b.selector &&
    a.environmentId === b.environmentId
  );
}

/**
 * The cards the Assistant names, each method found on the stone (an inherited one where it is
 * defined) and read, a method named twice getting one card; and the lines between them, each
 * checked against the first card's compiled code. `unknown` names what is not a method or is
 * not there; `overLimit` says cards past CARDS_LIMIT were left out.
 */
export function cardsFromNamed(
  execute: QueryExecutor,
  named: readonly NamedCard[],
  namedLinks: readonly NamedLink[] = [],
): { cards: MethodCards; unknown: string[]; overLimit: boolean } {
  const unknown: string[] = [];
  const refs = named.map((c) => ({ card: c, ref: parseMethodRef(c.method) }));
  for (const { card, ref } of refs) if (!ref) unknown.push(card.method);
  const parsed = refs.filter((r) => r.ref !== undefined);
  const found = trailMethods(
    execute,
    parsed.map((r) => ({ ...r.ref!, note: '' })),
  );
  const picked: { card: NamedCard; method: MethodSearchResult }[] = [];
  const placeByText = new Map<string, number>();
  let overLimit = false;
  parsed.forEach(({ card }, i) => {
    const method = found[i];
    if (!method) {
      unknown.push(card.method);
      return;
    }
    const at = picked.findIndex((p) => sameMethod(p.method, method));
    if (at >= 0) {
      placeByText.set(card.method, at);
      return;
    }
    if (picked.length >= CARDS_LIMIT) {
      overLimit = true;
      return;
    }
    placeByText.set(card.method, picked.length);
    picked.push({ card, method });
  });
  const reads = picked.length
    ? parseCards(execute(cardsCode(picked.map((p) => p.method))), picked.length)
    : [];
  const cards: MethodCard[] = [];
  const cardAt = new Map<number, number>();
  picked.forEach(({ card, method }, i) => {
    const read = reads[i];
    if (!read) {
      unknown.push(card.method);
      return;
    }
    const focus = card.focus ? findFocus(read.source, card.focus) : undefined;
    cardAt.set(i, cards.length);
    cards.push({
      method,
      ...read,
      ...(card.note ? { note: card.note } : {}),
      ...(focus ? { focus } : {}),
    });
  });
  const place = (text: string) => {
    const p = placeByText.get(text);
    return p === undefined ? undefined : cardAt.get(p);
  };
  const links: CardLink[] = [];
  for (const l of namedLinks) {
    const from = place(l.from);
    const to = place(l.to);
    if (from === undefined || to === undefined || from === to) continue;
    if (links.some((k) => k.from === from && k.to === to)) continue;
    links.push({ from, to, ...(l.note ? { note: l.note } : {}), found: true });
  }
  if (links.length) {
    const answer = execute(
      sendsCode(links.map((l) => [cards[l.from].method, cards[l.to].method.selector])),
    ).trim();
    links.forEach((l, i) => (l.found = answer[i] === '1'));
  }
  return { cards: { cards, links }, unknown, overLimit };
}
