import type { ActiveSession } from '../sessionManager';
import { getMethodHistory } from '../browserQueries';
import { MethodVersion, parseMethodHistory } from './methodHistoryModel';
import { installMethodHistory } from './methodHistoryServer';
import { isHelperMissingError } from './queries/methodHistory';

/**
 * A method's recorded versions, newest first. The helper that records them is installed at login
 * (SessionTemps, no plugin), so the read normally just works; only when it answers that the helper
 * is missing (a login whose install was skipped or failed) does this pay for the ~14-method install
 * compile, and read again. Installing ahead of every read would cost a GCI round trip just to hit
 * the helper's already-installed short-circuit. Throws what the stone answers otherwise.
 */
export function readMethodHistory(
  session: ActiveSession,
  className: string,
  selector: string,
  isMeta: boolean,
  dict: number | string | undefined,
): MethodVersion[] {
  const read = () =>
    parseMethodHistory(getMethodHistory(session, className, selector, isMeta, dict));
  try {
    return read();
  } catch (e: unknown) {
    if (!isHelperMissingError(e instanceof Error ? e.message : String(e))) throw e;
    installMethodHistory(session);
    return read();
  }
}

/** The versions as the Jasper Assistant is told them: newest first, each with when and by whom,
 *  at most a dozen. */
export function methodHistoryLines(versions: readonly MethodVersion[]): string[] {
  const MOST = 12;
  const lines = versions.slice(0, MOST).map((v) => {
    const when = v.timeStamp || 'when unknown';
    const who = v.userId ? ` by ${v.userId}` : '';
    const tag = v.notInHistory
      ? ' (current, changed outside Jasper)'
      : v.isCurrent
        ? ' (current)'
        : '';
    return `- [${v.index}] ${when}${who}${v.category ? `, in ${v.category}` : ''}${tag}`;
  });
  return versions.length > MOST ? [...lines, `- and ${versions.length - MOST} older`] : lines;
}
