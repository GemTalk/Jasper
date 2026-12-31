// Probe for issue #1197 (not for merge): times every process the rootPathOnWindows tests start.
import * as fs from 'fs';
import { expect } from 'vitest';

type Call = { cmd: string; ms: number; at: number; phase: string };
const calls: Call[] = [];
let phase = 'before';
let fnStart = 0;

function describeCall(fn: string, args: unknown[]): string {
  const [file, rest] = args as [string, unknown];
  if (Array.isArray(rest)) {
    const last = String(rest[rest.length - 1] ?? '');
    return `${fn} ${file} ${rest.length > 1 ? '… ' : ''}${last}`.slice(0, 140);
  }
  return `${fn} ${String(file)}`.slice(0, 140);
}

export function timed<T extends (...a: never[]) => unknown>(fn: string, real: T): T {
  return ((...args: never[]) => {
    const t0 = performance.now();
    try {
      return real(...args);
    } finally {
      calls.push({ cmd: describeCall(fn, args), ms: performance.now() - t0, at: t0, phase });
    }
  }) as T;
}

export function markFnStart(): void {
  calls.length = 0;
  phase = 'fn';
  fnStart = performance.now();
}

/** Call first thing after the test body; reports the body's own time and its calls. */
export function markFnEnd(): void {
  const fnMs = performance.now() - fnStart;
  phase = 'after';
  const own = calls.filter((c) => c.phase === 'fn');
  const record = {
    test: expect.getState().currentTestName?.split(' > ').pop(),
    fnMs: Math.round(fnMs),
    procMs: Math.round(own.reduce((s, c) => s + c.ms, 0)),
    calls: own.map((c) => [c.cmd, Math.round(c.ms), Math.round(c.at - fnStart)]),
    when: new Date().toISOString(),
  };
  const line = `PROBE1197 ${JSON.stringify(record)}\n`;
  if (process.env.PROBE1197_OUT) fs.appendFileSync(process.env.PROBE1197_OUT, line);
  console.log(line.trimEnd());
}
