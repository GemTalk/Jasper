import type { ActiveSession } from '../../activeSession';
import { queuedNbQueryExecutorUsing } from '../../browserQueries';
import type { NbQueryExecutor } from '../../queries/types';

/** A repository scan can run for seconds on a large repository, so it runs without blocking,
 *  queued behind the session's other reads, with the runner's Cancel once it runs long. */
export function scanExecutor(session: ActiveSession): NbQueryExecutor {
  return queuedNbQueryExecutorUsing(session, 'GemStone: Scanning the repository…');
}
