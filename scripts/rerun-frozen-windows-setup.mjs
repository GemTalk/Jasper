#!/usr/bin/env node
//
// Reruns the failed jobs of a Health Check run whose only failures are where
// GitHub's machine froze or failed (#580, actions/runner-images#14938): a Windows
// leg stopped in "Setup GemStone in Windows" before any test ran, or a job that
// never reported a step. A rerun lands on another machine. A run where a test
// failed, or a job ended for any other reason, is left alone, and a run is rerun
// only once. Each such job prints `[absorbed flake #580]`, so the hits can still
// be counted. A PR that breaks Windows setup itself also gets its one rerun.
//
//   GH_TOKEN=… REPO=owner/name RUN_ID=… node scripts/rerun-frozen-windows-setup.mjs
//
// GITHUB_API_URL (set on every runner) overrides the API's address.

import { appendFileSync } from 'node:fs';

// The name of the step in health-check.yml; it runs only on the Windows legs.
const SETUP_STEP = 'Setup GemStone in Windows';
/**
 * One rerun. A second would rarely matter, and may never be started: GitHub starts no workflow
 * for what a run's own token does, which may include the rerun finishing.
 */
const LAST_ATTEMPT = 2;
/** Jobs that fail only because a job they wait on did. */
const FAN_IN_JOBS = new Set(['ci-complete']);
/** Fail-fast cancelled the other legs within 20 s of a failure, in the two runs measured. */
const FAIL_FAST_WINDOW_MS = 2 * 60_000;

const ended = (job) => job.conclusion !== 'success' && job.conclusion !== 'skipped';

/**
 * Where a job stopped, if it stopped where only GitHub's machine can be at fault: in Windows
 * setup (which the test steps follow), or before reporting any step at all.
 */
function stoppedAt(job) {
  if (!ended(job)) return undefined;
  const steps = job.steps ?? [];
  if (steps.length === 0) return 'before reporting any step';
  const setup = steps.find((step) => step.name === SETUP_STEP);
  // Only a setup that was running, failed or was cancelled: not one skipped or never reached
  // because an earlier step failed or hung, nor the step on a Linux or macOS leg.
  if (
    setup &&
    (setup.status === 'in_progress' ||
      setup.conclusion === 'failure' ||
      setup.conclusion === 'cancelled')
  ) {
    return `in "${SETUP_STEP}"`;
  }
  return undefined;
}

/**
 * Whether to rerun the run these jobs belong to, and the jobs that stopped on their own (the
 * hits). Every other job that did not pass must be explained: a fan-in job failing because the
 * others did, or a job fail-fast cancelled just after a setup failed. Whether a job cancelled
 * at its time limit sets off fail-fast is unknown (in every freeze seen, the frozen legs ended
 * last), so after a freeze alone any other cancelled job blocks the rerun, erring toward red.
 */
function decide(jobs) {
  const stopped = jobs.filter((job) => stoppedAt(job) !== undefined);
  const failedSetups = stopped.filter((job) => job.conclusion === 'failure');
  const firstFailure = Math.min(...failedSetups.map((job) => Date.parse(job.completed_at)));
  const failFastVictim = (job) => {
    const after = Date.parse(job.completed_at) - firstFailure;
    return job.conclusion === 'cancelled' && after >= 0 && after <= FAIL_FAST_WINDOW_MS;
  };
  const hits = stopped.filter((job) => !failFastVictim(job));
  if (hits.length === 0)
    return { rerun: false, hits, why: 'no job stopped in Windows setup or before its first step' };
  const unexplained = jobs.filter(
    (job) =>
      ended(job) && !hits.includes(job) && !FAN_IN_JOBS.has(job.name) && !failFastVictim(job),
  );
  if (unexplained.length > 0) {
    const names = unexplained.map((job) => `${job.name} (${job.conclusion})`).join(', ');
    return { rerun: false, hits, why: `other jobs did not pass: ${names}` };
  }
  return {
    rerun: true,
    hits,
    why: 'only jobs that stopped in Windows setup or before their first step',
  };
}

/** A read GitHub answers with a server error (5xx) is tried once more, after this pause. */
const RETRY_DELAY_MS = 2_000;

async function api(path, init = {}) {
  const base = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const request = () =>
    fetch(`${base}${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${process.env.GH_TOKEN}`,
        'x-github-api-version': '2022-11-28',
      },
    });
  let response = await request();
  // Not the rerun request: GitHub may have started the rerun before failing, and a second
  // request would then be refused anyway.
  if (response.status >= 500 && (init.method ?? 'GET') === 'GET') {
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    response = await request();
  }
  if (!response.ok || response.status === 201 || response.status === 204) {
    // An unread body keeps the connection open, and Node on Windows can then crash on exit.
    await response.body?.cancel();
    if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path}: HTTP ${response.status}`);
    return undefined;
  }
  return response.json();
}

function summarize(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

async function main() {
  const { REPO, RUN_ID } = process.env;
  if (!REPO || !RUN_ID || !process.env.GH_TOKEN) {
    console.log('GH_TOKEN, REPO and RUN_ID must all be set.');
    process.exitCode = 1;
    return;
  }
  const run = await api(`/repos/${REPO}/actions/runs/${RUN_ID}`);
  const skip = (why) => console.log(`Not rerunning run ${RUN_ID}: ${why}.`);
  if (run.status !== 'completed' || run.conclusion !== 'failure') {
    return skip(`its latest attempt is ${run.conclusion ?? run.status}, not failed`);
  }
  // The queue drops a PR as soon as ci-complete fails; rerunning its run would not put it back.
  if (run.event === 'merge_group') return skip('a merge-queue run must be re-queued by hand');
  // A rerun joins the run's concurrency group, so rerunning an older run would cancel a
  // newer one in progress. A push to main has a group per commit, so its runs never collide;
  // a fork's PR from its own main does not.
  if (!(run.event === 'push' && run.head_branch === 'main')) {
    const { workflow_runs: newest } = await api(
      `/repos/${REPO}/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch)}&event=${run.event}&per_page=1`,
    );
    if (newest[0]?.id !== run.id) return skip(`run ${newest[0]?.id} is newer on its branch`);
  }
  const attempt = run.run_attempt;
  const { jobs } = await api(
    `/repos/${REPO}/actions/runs/${RUN_ID}/attempts/${attempt}/jobs?per_page=100`,
  );
  const { rerun, hits, why } = decide(jobs);
  if (!rerun) return skip(why);
  if (attempt >= LAST_ATTEMPT) {
    summarize(
      `**Not rerun:** attempt ${attempt} stopped where only GitHub's machine could be at fault ` +
        `too, and it was already rerun once.`,
    );
    return;
  }
  await api(`/repos/${REPO}/actions/runs/${RUN_ID}/rerun-failed-jobs`, { method: 'POST' });
  for (const job of hits) {
    summarize(
      `[absorbed flake #580] ${job.name} stopped ${stoppedAt(job)} in attempt ${attempt}; ` +
        `its failed jobs are rerun as attempt ${attempt + 1}.`,
    );
  }
}

// exitCode, not process.exit(): exiting while a request is still closing crashed Node on Windows.
main().catch((e) => {
  console.log(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
