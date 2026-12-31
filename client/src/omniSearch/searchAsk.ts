import {
  type QuickMessage,
  onQuickMessage,
  quickAskNow,
  selectedLine,
} from '../assistant/quickAsk';
import type { OmniResult } from './omniTypes';

/** The most of a row's source a question about it carries. */
const SOURCE_LIMIT = 8000;

/** A quick question from a search view: `row` is the result the selected text is in, `rows` the
 *  ones picked when it was asked about them (Ask about this). */
export type SearchQuestion = QuickMessage & { row?: number; rows?: number[] };

/** The most rows named in a question about them. */
const ROWS_LIMIT = 100;

/** `source` cut to the most a question carries. */
function cut(source: string): string {
  return source.length > SOURCE_LIMIT ? source.slice(0, SOURCE_LIMIT) + '... (cut short)' : source;
}

function rowName(r: OmniResult): string {
  return r.action.kind === 'openMethod'
    ? `${r.action.className}${r.action.isMeta ? ' class' : ''}>>${r.action.selector}`
    : r.label;
}

/** Each page's latest question or stop, so one overtaken while its row's code is read never
 *  starts. */
const latest = new WeakMap<object, number>();
let asked = 0;

/**
 * Answer a question asked in a search view's Ask pop-up. `where` says, in a sentence, which
 * view the user is in and what it shows, `title` names it in the chat; `resultFor` and `sourceOf` read the row the selection is in, so Claude gets its code.
 */
export async function onSearchQuestion(
  page: object,
  m: SearchQuestion,
  where: string,
  title: string,
  resultFor: (id: number) => OmniResult | undefined,
  sourceOf: (r: OmniResult) => string | Promise<string>,
  post: (r: unknown) => void,
): Promise<void> {
  const mine = ++asked;
  latest.set(page, mine);
  let about = '';
  if (m.command !== 'quickStop') {
    about = where;
    const picked = (m.rows ?? []).flatMap((id) => resultFor(id) ?? []);
    const row = m.row === undefined ? undefined : resultFor(m.row);
    if (picked.length > 1) {
      about += `\nThey are asking about these rows:\n${picked
        .slice(0, ROWS_LIMIT)
        .map((r) => `- ${rowName(r)}`)
        .join(
          '\n',
        )}${picked.length > ROWS_LIMIT ? `\n(and ${picked.length - ROWS_LIMIT} more)` : ''}`;
    } else if (picked.length === 1 || row) {
      const one = picked[0] ?? row!;
      const source = cut(String((await sourceOf(one)) ?? ''));
      about += `\n${picked.length ? 'They are asking about' : 'The text is in'} the row for ${rowName(one)}${source ? `, whose source is:\n${source}` : ''}`;
    }
    about += selectedLine(m.selection);
    if (latest.get(page) !== mine) return;
  }
  onQuickMessage(quickAskNow(), page, m, about, title, post);
}

/** Stop the question `page` is having answered, as it closes. */
export function stopSearchQuestion(page: object): void {
  latest.set(page, ++asked);
  quickAskNow()?.stop(page);
}
