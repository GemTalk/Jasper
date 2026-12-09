import type { ClassRedefinition, MethodNotCopied } from '../queries/redefineClass';

/** How many names a notice lists before it says "and N more". */
const MAX_LISTED = 8;
/** Fewer for methods, which carry their compiler error; Show Details lists them all. */
const MAX_METHODS_LISTED = 3;

export interface RedefinitionNotice {
  /** Sentences to append to the save's notice; empty when the save made no new version. */
  detail: string;
  /** Something was left on an earlier version, so the notice is a warning, not information. */
  warn: boolean;
}

/** `Account>>balance`, or `Account class>>open`. */
export function methodName(m: MethodNotCopied): string {
  return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
}

function listed(names: string[], max = MAX_LISTED): string {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** What a definition save did to the class's methods and subclasses, in words for its notice;
 *  with `all`, every name, for an agent that has no Show Details to open. */
export function describeRedefinition(
  r: ClassRedefinition,
  { all = false }: { all?: boolean } = {},
): RedefinitionNotice {
  const max = (n: number) => (all ? Infinity : n);
  if (!r.newVersion) return { detail: '', warn: false };
  const parts = [
    `Its shape changed, so GemStone made a new version; its methods were copied to it.`,
  ];
  if (r.reversionedSubclasses.length > 0) {
    const n = r.reversionedSubclasses.length;
    parts.push(
      `${plural(n, 'Its subclass', 'Its subclasses')} ${listed(
        r.reversionedSubclasses.map((s) => s.slot.className),
        max(MAX_LISTED),
      )} ` +
        `${plural(n, 'was', 'were')} given ${plural(n, 'a new version', 'new versions')} too, with ${plural(n, 'its', 'their')} methods.`,
    );
  }
  for (const s of r.notReversioned) {
    parts.push(
      `${s.className} could not be given a new version (${s.reason}), so it still inherits from the earlier ${r.className}.`,
    );
  }
  if (r.notCopied.length > 0) {
    const n = r.notCopied.length;
    parts.push(
      `${n} ${plural(n, 'method does', 'methods do')} not compile on the new version and ` +
        `${plural(n, 'stays', 'stay')} only on the earlier one: ` +
        `${listed(
          r.notCopied.map((m) => `${methodName(m)} (${m.reason})`),
          max(MAX_METHODS_LISTED),
        )}.`,
    );
  }
  const warn = r.notCopied.length > 0 || r.notReversioned.length > 0;
  return { detail: parts.join(' '), warn };
}
