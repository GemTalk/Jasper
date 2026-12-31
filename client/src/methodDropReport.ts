/** The notice after dropping several methods when some of them did not go through. */

export interface DroppedMethod {
  selector: string;
  isMeta: boolean;
}

export interface MethodDropOutcome {
  verb: 'copy' | 'move';
  from: string;
  /** Where they went, as the notice should say it: a class name, or a quoted category. */
  to: string;
  done: DroppedMethod[];
  failed: (DroppedMethod & { reason: string })[];
}

const PAST = { copy: 'Copied', move: 'Moved' } as const;

function methodName(m: DroppedMethod): string {
  return `${m.isMeta ? 'class ' : ''}#${m.selector}`;
}

/** One line: how many went and which, then the rest grouped under their reason, so three
 *  methods that failed alike read as one reason, not three copies of it. */
export function methodDropReport(o: MethodDropOutcome): string {
  const total = o.done.length + o.failed.length;
  const past = PAST[o.verb];
  const went =
    `${past} ${o.done.length} of ${total} method${total === 1 ? '' : 's'} from ${o.from} to ${o.to}` +
    (o.done.length > 0 ? `: ${o.done.map(methodName).join(', ')}.` : '.');

  const byReason = new Map<string, string[]>();
  for (const f of o.failed) {
    byReason.set(f.reason, [...(byReason.get(f.reason) ?? []), methodName(f)]);
  }
  const groups = [...byReason].map(([reason, names]) => `${names.join(', ')} (${reason})`);
  return `${went} Not ${past.toLowerCase()}: ${groups.join('; ')}.`;
}

/** A GemStone error's messageText repeats its class and number ahead of the part worth
 *  reading (`a CompileError occurred (error 1001), undefined symbol  count`) and pads with
 *  double spaces. Any other message keeps its words. */
export function readableStoneReason(message: string): string {
  return message
    .replace(/^(?:\w+: )?an? \w+ occurred \(error \d+\),\s*/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\.$/, '');
}
