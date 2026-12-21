import { ERR_NOT_IN_TRANSACTION, isGemAutoAbort } from './queries/transactionMode';
import { GciError } from './gciLibrary';
import { GCI_ERR_OP_IN_PROGRESS } from './gciConstants';
import { explainLoginFailure } from './loginFailureMessage';

/**
 * The fields an error's wording and classification are read from. Narrower than
 * {@link GciError} so a caller holding only what a GCI call reported — the logout
 * flow is handed a `commit` callback, not a session — can still word its failure
 * the same way. `reason` is optional for those callers; it is the structured
 * counterpart to the message, and a commit refusal is told apart by it.
 */
export type ReportedGciError = Pick<GciError, 'number' | 'message'> &
  Partial<Pick<GciError, 'reason'>>;

/**
 * Why a call could not run on a busy session, in words a user can act on: what
 * Jasper says for GemStone error 2203 ("session has a GciTsNb operation in
 * progress", "call in progress by another C thread"), and wherever it finds the
 * session busy before calling.
 */
export const SESSION_BUSY_MESSAGE =
  'This session is busy with a run that is still going, or with one you stopped that ' +
  'is still finishing, so this did not run. Try again once it ends, or stop it.';

/** A call refused because Jasper was reading from the session, as it does when a document opens. */
export const READ_BUSY_MESSAGE =
  'Jasper was still reading from this session, so this did not run. Try again in a moment.';

/**
 * Rewrite the stone's wording for the two errors that are not failures, for
 * the one whose cause the mode feature made common, and for a busy session.
 *
 * 3007 / 3008 are reported on the first GCI call after the gem serviced a
 * SigAbort (or a LostOt) on the session's behalf — something Jasper deliberately
 * asks for when a session enters `manualBegin`, so an idle session outside a
 * transaction is not force-aborted by the stone with every cache reinitialized.
 * The call that reports one did not run, and the session's view moved forward to
 * the newest committed state. GemStone's own text ("a TransactionBacklog
 * occurred") reads as a failure, which is exactly what it is not.
 *
 * What it does NOT say is "nothing was lost". What the gem serviced is an abort,
 * and a session outside a transaction can still be holding writes (see
 * `canCommit`), which the abort discarded — so the message says so rather than
 * reassuring over them.
 *
 * 2030 is the other way round: an ordinary refusal whose wording ("not inside of
 * a transaction") states the problem and not the remedy. It is the failure a
 * `manualBegin` session hits on its first save, so the remedy is named.
 *
 * Returns the stone's message unchanged for everything else.
 */
export function explainGciError(gciError: ReportedGciError): string {
  if (isGemAutoAbort(gciError.number)) {
    return (
      `Your view of the repository was refreshed: the stone asked for its commit record back ` +
      `while this session was idle outside a transaction, and the gem answered for you ` +
      `(GemStone error ${gciError.number}). This operation did not run, so try it again. ` +
      `Anything this session had written but not committed was discarded, as an abort always does.`
    );
  }
  if (gciError.number === ERR_NOT_IN_TRANSACTION) {
    return (
      `${gciError.message} (GemStone error ${ERR_NOT_IN_TRANSACTION}). ` +
      `This session's transaction mode leaves it outside a transaction. Begin Transaction ` +
      `starts one — from the session row or the Command Palette in Manual mode; a ` +
      `Transactionless session has to switch modes first, which the status bar does in one click.`
    );
  }
  if (gciError.number === GCI_ERR_OP_IN_PROGRESS) return SESSION_BUSY_MESSAGE;
  return gciError.message;
}

/**
 * What the user is told, once, when the gem aborted a session by itself, whichever
 * call heard of it. Unlike {@link explainGciError}'s wording, which is about the one
 * operation that did not run, this is about the session.
 */
export function gemAutoAbortNotice(session: string): string {
  return (
    `${session}: your view of the repository was refreshed. The stone asked for its commit ` +
    `record back while the session was idle outside a transaction, and the gem aborted for you, ` +
    `so anything the session had written but not committed was discarded.`
  );
}

/**
 * Thrown by {@link GciLibrary} when it cannot complete an operation, and by
 * `SessionManager` when a login fails.
 *
 * The cause may be a communication failure with GemStone, a failed
 * validation, or any other reason — the underlying GCI implementation is
 * intentionally not exposed. Callers can use `instanceof GciLibraryError` to
 * distinguish these failures from unrelated JavaScript errors.
 */
export class GciLibraryError extends Error {
  /**
   * The GemStone error number, when this came from a GCI call; `undefined` for a
   * failed validation, which has no number of its own. Carried so a caller can
   * recognize a specific error — an auto-serviced SigAbort, say — rather than
   * having to match on message text the stone is free to reword.
   */
  readonly number?: number;

  /**
   * Builds a {@link GciLibraryError} from a GCI error struct, carrying its number
   * and its message as {@link explainGciError} words it — which is the stone's own
   * text for all but the handful of errors that read as something they are not.
   */
  static fromGciError(gciError: ReportedGciError) {
    return new GciLibraryError(explainGciError(gciError), gciError.number);
  }

  /** Builds a {@link GciLibraryError} from a failed login's error, worded by {@link explainLoginFailure}. */
  static fromLoginFailure(gciError: ReportedGciError) {
    return new GciLibraryError(explainLoginFailure(gciError), gciError.number);
  }

  /** Builds a {@link GciLibraryError} with a plain message, for failures that don't originate from a GCI call (e.g. a failed validation). */
  static withMessage(message: string) {
    return new GciLibraryError(message);
  }

  private constructor(message: string, number?: number) {
    super(message);
    this.number = number;
  }
}
