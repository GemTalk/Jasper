import type { CallGraph } from './queries/callGraph';
import { parseMethodRef } from './queries/callGraph';
import type { ClassDiagram } from './queries/classDiagram';
import { methodNoteKey } from './queries/startingPoints';

/** The most stops a tour through a diagram has. */
export const TOUR_LIMIT = 12;

/** One stop of a tour through a diagram, as the assistant names it: a class, or a method as
 *  `Class>>selector`. */
export interface TourStep {
  at: string;
  note: string;
}

/** A diagram's answer that may come with a tour through it. */
export interface Toured {
  tour?: TourStep[];
}

/** A stop as the diagram draws it: the places it lights, by their indices among the diagram's
 *  boxes (a call graph or class diagram) or arrows (a sequence diagram). `answer` marks a
 *  sequence step where what the user asked about happens. */
export interface ChartTourStep extends TourStep {
  lit: number[];
  answer?: boolean;
}

/** What a stop can light: a box or arrow, the class it is of, and the method it is, if any. */
export interface TourPlace {
  className: string;
  method?: string;
}

/**
 * Each stop with what it lights. A method lights its box or arrows; a class lights its box, or
 * every box or arrow of its methods; a method on a diagram of classes lights its class. A stop
 * that lights nothing is in `missed`, and left out of `steps`.
 */
export function lightTour(
  tour: readonly TourStep[],
  places: readonly TourPlace[],
): { steps: ChartTourStep[]; missed: string[] } {
  const steps: ChartTourStep[] = [];
  const missed: string[] = [];
  const where = (pick: (p: TourPlace) => boolean) => places.flatMap((p, i) => (pick(p) ? [i] : []));
  for (const stop of tour) {
    const ref = parseMethodRef(stop.at);
    let lit: number[];
    if (ref) {
      const key = methodNoteKey(ref.className, ref.classSide, ref.selector);
      lit = where((p) => p.method === key);
      if (lit.length === 0) lit = where((p) => !p.method && p.className === ref.className);
    } else {
      const name = stop.at
        .trim()
        .replace(/^`|`$/g, '')
        .replace(/\s+class$/, '');
      lit = where((p) => p.className === name);
    }
    if (lit.length) steps.push({ at: stop.at, note: stop.note, lit });
    else missed.push(stop.at);
  }
  return { steps, missed };
}

export function callGraphPlaces(g: CallGraph): TourPlace[] {
  return g.methods.map(({ method: m }) => ({
    className: m.className,
    method: methodNoteKey(m.className, m.isMeta, m.selector),
  }));
}

export function classDiagramPlaces(d: ClassDiagram): TourPlace[] {
  return d.classes.map((c) => ({ className: c.className }));
}

/** The stops that light something, as the tool was given them; none when there are none. */
export function keptStops(toured: { steps: ChartTourStep[] } | undefined): TourStep[] | undefined {
  const kept = toured?.steps.map(({ at, note }) => ({ at, note }));
  return kept?.length ? kept : undefined;
}

/** The reply's sentence naming the stops left out, or empty when none was. */
export function missedSentence(missed: readonly string[]): string {
  return missed.length
    ? ` Tour stops left out, since nothing on the diagram is that class or method: ${missed.join(', ')}.`
    : '';
}

/** How the hook's reply names the tour, or empty when there is none. */
export function tourPhrase(tour: readonly TourStep[] | undefined): string {
  const n = tour?.length ?? 0;
  return n ? `, with a tour of ${n} ${n === 1 ? 'stop' : 'stops'} to step through` : '';
}
