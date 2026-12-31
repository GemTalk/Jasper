import type { ActiveSession } from '../../activeSession';
import { queuedNbQueryExecutorUsing } from '../../browserQueries';
import type { NbQueryExecutor } from '../../queries/types';

/** A repository scan can run for seconds on a large repository, so it runs without blocking,
 *  queued behind the session's other reads, with the runner's Cancel once it runs long. */
export function scanExecutor(session: ActiveSession): NbQueryExecutor {
  return queuedNbQueryExecutorUsing(session, 'GemStone: Scanning the repository…');
}

/** The Assistant's own code, which finds the object to scan or inspect, can run as long as it
 *  likes, so it does not block either. */
export function assistantCodeExecutor(session: ActiveSession): NbQueryExecutor {
  return queuedNbQueryExecutorUsing(session, "GemStone: Running the Assistant's code…");
}

/** A class diagram reads its classes, their methods and what they use, without blocking. */
export function classDiagramExecutor(session: ActiveSession): NbQueryExecutor {
  return queuedNbQueryExecutorUsing(session, 'GemStone: Reading classes for a diagram…');
}

/** Method cards read the methods the user follows to, without blocking. */
export function methodCardsExecutor(session: ActiveSession): NbQueryExecutor {
  return queuedNbQueryExecutorUsing(session, 'GemStone: Reading a method for the cards…');
}
