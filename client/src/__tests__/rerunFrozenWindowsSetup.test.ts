import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

// Black-box tests for scripts/rerun-frozen-windows-setup.mjs, run against a stand-in for
// GitHub's API. A wrong rerun hides a real failure; a missed one leaves a PR red for nothing.
const SCRIPT = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  'scripts',
  'rerun-frozen-windows-setup.mjs',
);
const REPO = 'GemTalk/Jasper';
const RUN_ID = 101;
const WORKFLOW_ID = 7;
const SETUP = 'Setup GemStone in Windows';

type Conclusion = 'success' | 'failure' | 'cancelled' | 'skipped';

interface Step {
  name: string;
  status: 'completed' | 'in_progress' | 'pending';
  conclusion: Conclusion | null;
}

interface Job {
  name: string;
  conclusion: Conclusion;
  completed_at: string;
  steps: Step[];
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 30, 21, minute)).toISOString();
const done = (name: string, conclusion: Conclusion = 'success'): Step => ({
  name,
  status: 'completed',
  conclusion,
});
const pending = (name: string): Step => ({ name, status: 'pending', conclusion: null });

/** A test leg as GitHub reports it: setup, then the two test steps. */
function leg(
  name: string,
  conclusion: Conclusion,
  completedMinute: number,
  setup: Step,
  tests: Step[],
): Job {
  return {
    name,
    conclusion,
    completed_at: at(completedMinute),
    steps: [done('Checkout code'), done('Compile'), setup, ...tests],
  };
}

const passingLeg = (name: string) =>
  leg(name, 'success', 10, done(SETUP), [
    done('Run tests (without server plugin)'),
    done('Run tests (with server plugin)'),
  ]);

/** The freeze: setup still running when GitHub cancelled the job at its time limit. */
const frozenLeg = (name: string, completedMinute = 17) =>
  leg(
    name,
    'cancelled',
    completedMinute,
    { name: SETUP, status: 'in_progress', conclusion: null },
    [pending('Run tests (without server plugin)'), pending('Run tests (with server plugin)')],
  );

/** Setup failed with a log, such as `wsl.exe` failing; the test steps were skipped. */
const failedSetupLeg = (name: string, completedMinute: number) =>
  leg(name, 'failure', completedMinute, done(SETUP, 'failure'), [
    done('Run tests (without server plugin)', 'skipped'),
    done('Run tests (with server plugin)', 'skipped'),
  ]);

const cancelledInTestsLeg = (name: string, completedMinute: number) =>
  leg(name, 'cancelled', completedMinute, done('Setup GemStone in Linux'), [
    done('Run tests (without server plugin)', 'cancelled'),
  ]);

const ciComplete = (conclusion: Conclusion = 'failure'): Job => ({
  name: 'ci-complete',
  conclusion,
  completed_at: at(18),
  steps: [done('Verify all CI jobs succeeded', conclusion)],
});

interface Run {
  status: string;
  conclusion: string | null;
  event: string;
  head_branch: string;
  run_attempt: number;
  newestOnBranch: number;
  /** Whether the API knows the jobs of the latest attempt. */
  jobsFound: boolean;
  /** Start the script without RUN_ID. */
  runIdUnset: boolean;
  /** How many times GitHub answers the jobs read with a 502 before serving it. */
  jobsServerErrors: number;
  /** GitHub answers the rerun request with a 502. */
  rerunServerError: boolean;
}

const failedPrRun: Run = {
  status: 'completed',
  conclusion: 'failure',
  event: 'pull_request',
  head_branch: 'eric/some-change',
  run_attempt: 1,
  newestOnBranch: RUN_ID,
  jobsFound: true,
  runIdUnset: false,
  jobsServerErrors: 0,
  rerunServerError: false,
};

const servers: http.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** Runs the script against a fake API serving this run and these jobs; returns what it did. */
async function rerunScript(jobs: Job[], run: Partial<Run> = {}) {
  const theRun = { ...failedPrRun, ...run };
  const requests: string[] = [];
  let jobsServerErrors = theRun.jobsServerErrors;
  const server = http.createServer((request, response) => {
    const url = request.url ?? '';
    requests.push(`${request.method} ${url}`);
    const reply = (status: number, body?: object) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body && JSON.stringify(body));
    };
    const base = `/repos/${REPO}/actions`;
    if (url === `${base}/runs/${RUN_ID}`) {
      const {
        newestOnBranch: _newest,
        jobsFound: _found,
        runIdUnset: _unset,
        jobsServerErrors: _jobsErrors,
        rerunServerError: _rerunError,
        ...fields
      } = theRun;
      return reply(200, { id: RUN_ID, workflow_id: WORKFLOW_ID, ...fields });
    }
    if (url.startsWith(`${base}/workflows/${WORKFLOW_ID}/runs?`)) {
      return reply(200, { workflow_runs: [{ id: theRun.newestOnBranch }] });
    }
    if (
      theRun.jobsFound &&
      url === `${base}/runs/${RUN_ID}/attempts/${theRun.run_attempt}/jobs?per_page=100`
    ) {
      if (jobsServerErrors > 0) {
        jobsServerErrors--;
        return reply(502, { message: 'Bad Gateway' });
      }
      return reply(200, { total_count: jobs.length, jobs });
    }
    if (request.method === 'POST' && url === `${base}/runs/${RUN_ID}/rerun-failed-jobs`) {
      return theRun.rerunServerError ? reply(502, { message: 'Bad Gateway' }) : reply(201);
    }
    reply(404, { message: 'Not Found' });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-frozen-'));
  const summaryPath = path.join(dir, 'summary.md');
  fs.writeFileSync(summaryPath, '');
  try {
    const { status, stdout } = await new Promise<{ status: number; stdout: string }>((resolve) => {
      execFile(
        process.execPath,
        [SCRIPT],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            GH_TOKEN: 'token',
            REPO,
            RUN_ID: theRun.runIdUnset ? '' : String(RUN_ID),
            GITHUB_API_URL: `http://127.0.0.1:${port}`,
            GITHUB_STEP_SUMMARY: summaryPath,
          },
        },
        (error, out) => resolve({ status: error ? (error.code as number) : 0, stdout: out }),
      );
    });
    return {
      status,
      stdout,
      summary: fs.readFileSync(summaryPath, 'utf8'),
      reran: requests.some((r) => r.startsWith('POST ') && r.endsWith('/rerun-failed-jobs')),
      rerunRequests: requests.filter((r) => r.startsWith('POST ')).length,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('rerun-frozen-windows-setup.mjs', () => {
  describe("reruns a run whose only failures are where GitHub's machine froze or failed", () => {
    it('reruns a leg GitHub cancelled while its setup was still running, and logs the absorbed flake', async () => {
      const result = await rerunScript([
        passingLeg('ubuntu-latest 3.6.2'),
        passingLeg('windows-latest 3.7.6'),
        frozenLeg('windows-latest 3.6.2'),
        frozenLeg('windows-latest 3.6.8'),
        ciComplete(),
      ]);

      expect(result.status).toBe(0);
      expect(result.reran).toBe(true);
      expect(result.summary).toContain(
        '[absorbed flake #580] windows-latest 3.6.2 stopped in "Setup GemStone in Windows" in attempt 1',
      );
      expect(result.summary).toContain('[absorbed flake #580] windows-latest 3.6.8');
    });

    it('reruns a leg whose setup failed with a log, before any test ran', async () => {
      const result = await rerunScript([
        passingLeg('ubuntu-latest 3.6.2'),
        failedSetupLeg('windows-latest 3.7.2', 5),
        ciComplete(),
      ]);

      expect(result.reran).toBe(true);
    });

    it('reruns when fail-fast cancelled the other legs, counting only the leg whose setup failed', async () => {
      const result = await rerunScript([
        failedSetupLeg('windows-latest 3.6.2', 5),
        frozenLeg('windows-latest 3.7.5', 6),
        cancelledInTestsLeg('ubuntu-latest 3.7.5', 6),
        ciComplete(),
      ]);

      expect(result.reran).toBe(true);
      expect(result.summary).toContain('[absorbed flake #580] windows-latest 3.6.2');
      expect(result.summary).not.toContain('windows-latest 3.7.5');
    });

    it('reruns a leg that never reported a step, after fail-fast could not reach its frozen machine', async () => {
      const result = await rerunScript([
        failedSetupLeg('windows-latest 3.7.2', 2),
        { name: 'windows-latest 3.7.4.3', conclusion: 'cancelled', completed_at: at(9), steps: [] },
        ciComplete(),
      ]);

      expect(result.reran).toBe(true);
      expect(result.summary).toContain(
        '[absorbed flake #580] windows-latest 3.7.4.3 stopped before reporting any step',
      );
    });

    it('reruns a run on main without looking for a newer run, since main never cancels its runs', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        event: 'push',
        head_branch: 'main',
        newestOnBranch: 999,
      });

      expect(result.reran).toBe(true);
    });
  });

  describe('never reruns a real failure', () => {
    it('leaves a run alone when a test failed on another leg', async () => {
      const result = await rerunScript([
        frozenLeg('windows-latest 3.6.2'),
        leg('ubuntu-latest 3.6.2', 'failure', 4, done('Setup GemStone in Linux'), [
          done('Run tests (without server plugin)', 'failure'),
        ]),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('ubuntu-latest 3.6.2 (failure)');
    });

    it('leaves a Windows leg alone once its tests have started, even if it was then cancelled', async () => {
      const result = await rerunScript([
        leg('windows-latest 3.6.2', 'cancelled', 17, done(SETUP), [
          { name: 'Run tests (without server plugin)', status: 'in_progress', conclusion: null },
        ]),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('no job stopped in Windows setup or before its first step');
    });

    it('leaves a run alone when another leg was cancelled beside a freeze, which fail-fast does not cause', async () => {
      const result = await rerunScript([
        frozenLeg('windows-latest 3.6.2', 17),
        cancelledInTestsLeg('macos-latest 3.6.2', 17),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('macos-latest 3.6.2 (cancelled)');
    });

    it('leaves a run alone when a leg was cancelled before the setup failed, not by fail-fast', async () => {
      const result = await rerunScript([
        failedSetupLeg('windows-latest 3.6.2', 9),
        cancelledInTestsLeg('ubuntu-latest 3.6.2', 8),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
    });

    it('leaves a run alone when a leg was cancelled long after the setup failed, not by fail-fast', async () => {
      const result = await rerunScript([
        failedSetupLeg('windows-latest 3.6.2', 5),
        cancelledInTestsLeg('macos-latest 3.6.2', 15),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('macos-latest 3.6.2 (cancelled)');
    });

    it('leaves a run alone when a non-test job failed, such as lint', async () => {
      const result = await rerunScript([
        frozenLeg('windows-latest 3.6.2'),
        {
          name: 'Lint & Format',
          conclusion: 'failure',
          completed_at: at(3),
          steps: [done('Lint', 'failure')],
        },
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
    });

    it('does not treat a Linux leg that stopped in setup as a frozen Windows machine', async () => {
      const result = await rerunScript([
        leg('ubuntu-latest 3.6.2', 'failure', 3, done(SETUP, 'skipped'), [
          done('Setup GemStone in Linux', 'failure'),
          done('Run tests (without server plugin)', 'skipped'),
        ]),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
    });

    it('leaves a leg alone that hung before setup and was cancelled at its time limit', async () => {
      const result = await rerunScript([
        {
          name: 'ubuntu-latest 3.6.2',
          conclusion: 'cancelled',
          completed_at: at(9),
          steps: [
            done('Checkout code'),
            { name: 'Install dependencies', status: 'in_progress', conclusion: null },
            pending(SETUP),
            pending('Run tests (without server plugin)'),
          ],
        },
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('no job stopped in Windows setup or before its first step');
    });

    it('leaves a Windows leg alone when an earlier step failed and setup never started', async () => {
      const result = await rerunScript([
        leg('windows-latest 3.6.2', 'failure', 3, done(SETUP, 'skipped'), [
          done('Run tests (without server plugin)', 'skipped'),
        ]),
        ciComplete(),
      ]);

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('no job stopped in Windows setup or before its first step');
    });
  });

  describe('stops where a rerun would not help', () => {
    it('reruns only once, and says so in the summary when the rerun stops the same way', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        run_attempt: 2,
      });

      expect(result.reran).toBe(false);
      expect(result.summary).toContain('attempt 2 stopped where only GitHub');
      expect(result.summary).toContain('already rerun once');
    });

    it('does not rerun a merge-queue run, which the queue has already dropped', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        event: 'merge_group',
      });

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('re-queued by hand');
    });

    it('does not rerun a run a newer push has replaced, which would cancel the newer run', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        newestOnBranch: 202,
      });

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('run 202 is newer');
    });

    it("checks for a newer run on a fork's PR from its own main, which can still be cancelled", async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        event: 'pull_request',
        head_branch: 'main',
        newestOnBranch: 202,
      });

      expect(result.reran).toBe(false);
      expect(result.stdout).toContain('run 202 is newer');
    });

    it('does not rerun a run someone has already rerun', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        status: 'in_progress',
        conclusion: null,
      });

      expect(result.reran).toBe(false);
    });

    it('fails visibly when it is not told which run to look at', async () => {
      const result = await rerunScript([], { runIdUnset: true });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('GH_TOKEN, REPO and RUN_ID must all be set');
      expect(result.reran).toBe(false);
    });

    it('tries a read again once when GitHub answers with a server error', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        jobsServerErrors: 1,
      });

      expect(result.status).toBe(0);
      expect(result.reran).toBe(true);
    }, 15_000);

    it('fails visibly when a read gets a server error twice', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        jobsServerErrors: 2,
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('HTTP 502');
      expect(result.reran).toBe(false);
    }, 15_000);

    it('asks for the rerun only once, even when GitHub answers it with a server error', async () => {
      const result = await rerunScript([frozenLeg('windows-latest 3.6.2'), ciComplete()], {
        rerunServerError: true,
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('HTTP 502');
      expect(result.rerunRequests).toBe(1);
    });

    it('fails visibly when GitHub refuses a request', async () => {
      const result = await rerunScript([], { jobsFound: false });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('HTTP 404');
    });
  });
});
