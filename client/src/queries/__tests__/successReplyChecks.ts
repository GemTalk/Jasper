import * as fs from 'fs';
import * as path from 'path';

/**
 * Every place the client decides that a delete, move, recategorize or dictionary removal worked by
 * reading the start of the stone's reply, found by reading the production source. Found rather than
 * listed, so a new check is covered the day it is written.
 */
export interface SuccessReplyCheck {
  /** The text the reply must start with, as the client spells it. */
  prefix: string;
  /** Where the check is, as `file:line` under client/src. */
  where: string;
}

const SRC = path.resolve(__dirname, '..', '..');
// Any case and either spelling, so a check reworded to 'Moved Class:' or 'Recategorised:' is still
// found, and then fails for matching no reply instead of quietly dropping out of the list.
const CHECK = /\.startsWith\('((?:deleted|moved|recategori[sz]ed|removed)[^']*)'\)/gi;

function productionFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productionFiles(full);
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : [];
  });
}

export function successReplyChecks(): SuccessReplyCheck[] {
  return productionFiles(SRC).flatMap((file) =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) =>
        [...line.matchAll(CHECK)].map((m) => ({
          prefix: m[1],
          where: `${path.relative(SRC, file).split(path.sep).join('/')}:${i + 1}`,
        })),
      ),
  );
}

/** The checks whose prefix no reply starts with: each one would treat a real success as a failure. */
export function checksNoReplyPasses(
  checks: readonly SuccessReplyCheck[],
  replies: readonly string[],
): string[] {
  return checks
    .filter((c) => !replies.some((r) => r.startsWith(c.prefix)))
    .map((c) => `${c.where} expects a reply starting '${c.prefix}'`);
}
