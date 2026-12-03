// PROBE for issue 1024, not for merging. Repeats the three steps that lost their
// stop in CI, each on a fresh login, with the gem's system calls traced, and
// keeps the trace of every try whose stopped run holds the session past 12 s.

import { describe, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { spawn, execSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { useIntegrationTest, type GciTestContext } from '../../__tests__/useIntegrationTest';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { NbCancelledError, stoppedRunHolds } from '../../nbRunner';
import { runTestMethodNb } from '../../sunitQueries';
import { evalSmalltalk } from '../../smalltalkNotebookController';
import { installSunitProbeFixture, SUNIT_PROBE_TEST_CLASS } from './sunitProbeFixture';
import { testActiveSession } from '../../__tests__/testActiveSession';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEL = 'testRunsLongEnoughToStop';
const SRC = `${SEL}
  | n |
  n := 0.
  1 to: 40 do: [:second |
    1 to: 177000000 do: [:k | n := n max: k]].
  self assert: n > 0`;
const CELL = `| n | Transcript show: 'hello'. n := 0.
  1 to: 40 do: [:s | 1 to: 177000000 do: [:k | n := n max: k]]. n`;
const TEARDOWN = `tearDown
  | t |
  t := Time millisecondClockValue.
  [(Time millisecondClockValue - t) < 4000] whileTrue: [].
  super tearDown`;

const ATTEMPTS = Number(process.env.PROBE_ATTEMPTS ?? 30);
const RECIPES = (process.env.PROBE_RECIPES ?? 'beforeStart,onePress,transcriptCell').split(',');
const OUT = process.env.PROBE_OUT ?? '/tmp/probe1024';
const LONG_MS = 12_000;
const say = (s: string) => process.stderr.write(`PROBE ${new Date().toISOString()} ${s}\n`);

describe.runIf(process.env.PROBE_RECIPES_ON)('probe 1024', () => {
  let t: GciTestContext;
  useIntegrationTest((ctx) => {
    t = ctx;
  });

  it(
    'repeats the steps that lost their stop, on fresh logins',
    async () => {
      fs.mkdirSync(OUT, { recursive: true });
      const tally: Record<string, { tries: number; long: number }> = {};
      for (let a = 1; a <= ATTEMPTS * RECIPES.length; a++) {
        if (
          process.env.PROBE_DEADLINE_MS &&
          performance.now() > Number(process.env.PROBE_DEADLINE_MS)
        )
          break;
        const recipe = RECIPES[(a - 1) % RECIPES.length];
        // A fresh gem for every try, as each CI file run has.
        if (a > 1) {
          t.logout();
          t.login();
        }
        const session: ActiveSession = testActiveSession(t.gciLibrary, t.session);
        const exec = (c: string) => q.executeFetchString(session, c);
        const pid = Number(
          exec('((System descriptionOfSession: System session) at: 2) printString'),
        );
        const traceFile = `${OUT}/try${a}-${recipe}-gem${pid}.strace`;
        let tracer: ChildProcess | undefined;
        if (process.env.PROBE_STRACE) {
          tracer = spawn(
            process.env.PROBE_STRACE_SUDO ? 'sudo' : 'strace',
            [
              ...(process.env.PROBE_STRACE_SUDO ? ['strace'] : []),
              '-f',
              '-tt',
              '-p',
              String(pid),
              '-o',
              traceFile,
              '-e',
              'trace=recvfrom,recvmsg,read,sendto,poll,ppoll,tgkill,rt_sigqueueinfo,rt_tgsigqueueinfo,epoll_wait,epoll_pwait,select,pselect6,rt_sigreturn',
            ],
            { stdio: 'ignore' },
          );
          await sleep(400);
        }
        installSunitProbeFixture(exec);
        exec(
          `(UserGlobals at: #'${SUNIT_PROBE_TEST_CLASS}') compileMethod: '${SRC.replace(/'/g, "''")}' dictionaries: System myUserProfile symbolList category: 'tests'. 'ok'`,
        );
        if (recipe === 'onePress') {
          exec(
            `(UserGlobals at: #'${SUNIT_PROBE_TEST_CLASS}') compileMethod: '${TEARDOWN.replace(/'/g, "''")}' dictionaries: System myUserProfile symbolList category: 'running'. 'ok'`,
          );
        }

        const t0 = performance.now();
        const marks: string[] = [];
        const mark = (s: string) => marks.push(`${Math.round(performance.now() - t0)}ms ${s}`);
        let outcome: unknown;
        if (recipe === 'beforeStart') {
          let cancel: (() => void) | undefined;
          const run = runTestMethodNb(session, SUNIT_PROBE_TEST_CLASS, SEL, undefined, (c) => {
            process.kill(pid, 'SIGSTOP');
            mark('started, gem paused');
            cancel = c;
          });
          run.catch(() => {});
          await vi.waitFor(() => {
            if (!cancel) throw new Error('not started');
          });
          await sleep(250);
          mark('stop pressed');
          cancel!();
          await sleep(2100 - 250);
          process.kill(pid, 'SIGCONT');
          mark('gem resumed');
          outcome = await run.catch((e: unknown) => e);
        } else if (recipe === 'onePress') {
          let cancel: (() => void) | undefined;
          const run = runTestMethodNb(session, SUNIT_PROBE_TEST_CLASS, SEL, undefined, (c) => {
            mark('started');
            cancel = c;
          });
          run.catch(() => {});
          await vi.waitFor(() => {
            if (!cancel) throw new Error('not started');
          });
          await sleep(250);
          mark('stop pressed');
          cancel!();
          outcome = await run.catch((e: unknown) => e);
        } else {
          let cancel: (() => void) | undefined;
          const progress = vi.spyOn(vscode.window, 'withProgress').mockImplementation(((
            _o: unknown,
            task: (p: unknown, tk: unknown) => Promise<unknown>,
          ) => {
            const listeners: Array<() => void> = [];
            cancel = () => listeners.forEach((l) => l());
            return task(
              { report: () => {} },
              { onCancellationRequested: (l: () => void) => listeners.push(l) },
            );
          }) as never);
          try {
            const run = evalSmalltalk(session, CELL);
            run.catch(() => {});
            mark('started');
            await vi.waitFor(
              () => {
                if (!cancel) throw new Error('no notice');
              },
              { timeout: 10_000 },
            );
            process.kill(pid, 'SIGSTOP');
            mark('gem paused, stop pressed twice');
            cancel!();
            cancel!();
            outcome = await run.catch((e: unknown) => e);
            await sleep(3000);
            process.kill(pid, 'SIGCONT');
            mark('gem resumed');
          } finally {
            progress.mockRestore();
          }
        }
        mark(
          `run settled: ${outcome instanceof NbCancelledError ? 'stopped waiting' : String((outcome as { status?: string })?.status ?? outcome)}`,
        );

        let freedMs = -1;
        let gemAtLong = '';
        while (performance.now() - t0 < 120_000) {
          if (!stoppedRunHolds(session)) {
            freedMs = performance.now() - t0;
            break;
          }
          if (!gemAtLong && performance.now() - t0 > LONG_MS) {
            try {
              gemAtLong =
                execSync(`ps -o stat=,pcpu=,time= -p ${pid}`).toString().trim() +
                ' | ' +
                execSync(`ss -tnpi | grep -A1 "pid=${pid}," || true`)
                  .toString()
                  .replace(/\s+/g, ' ');
            } catch {
              gemAtLong = '?';
            }
          }
          await sleep(100);
        }
        const long = freedMs < 0 || freedMs > LONG_MS;
        tally[recipe] ??= { tries: 0, long: 0 };
        tally[recipe].tries++;
        if (long) tally[recipe].long++;
        say(
          `try ${a} ${recipe} gem ${pid} freedMs=${Math.round(freedMs)}${long ? ' LONG' : ''} :: ${marks.join('; ')}${gemAtLong ? ` :: at ${LONG_MS}ms gem ${gemAtLong}` : ''}`,
        );
        // Wait out a lost stop before logging out, so the logout isn't refused.
        while (stoppedRunHolds(session) && performance.now() - t0 < 180_000) await sleep(250);
        if (tracer) {
          tracer.kill('SIGINT');
          await sleep(200);
          if (!long && !process.env.PROBE_KEEP) fs.rmSync(traceFile, { force: true });
        }
      }
      say(`TALLY ${JSON.stringify(tally)}`);
    },
    24 * 3_600_000,
  );
});
