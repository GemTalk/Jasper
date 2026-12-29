import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import {
  expectEventLoopToBeBlockedDuring,
  expectEventLoopToRemainResponsiveDuring,
} from './support/timers';

function holdEventLoopFor(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Spin: nothing else on this thread can run until the time is up.
  }
}

// The interval and floor every real caller uses.
const POLL_MS = 100;
const FLOOR_MS = 800;
const isBelowFloor = /to be greater than or equal to 800/;

describe('checking that the event loop stays responsive during an operation', () => {
  it('passes an operation that leaves the event loop free while it waits', async () => {
    await expectEventLoopToRemainResponsiveDuring(POLL_MS, FLOOR_MS, () => sleep(1000));
  });

  it('fails an operation that holds the event loop for most of its run, then lets it go', async () => {
    await expect(
      expectEventLoopToRemainResponsiveDuring(POLL_MS, FLOOR_MS, async () => {
        await sleep(0);
        holdEventLoopFor(800);
        await sleep(200);
      }),
    ).rejects.toThrow(isBelowFloor);
  });

  it('fails an operation that holds the event loop until it ends', async () => {
    await expect(
      expectEventLoopToRemainResponsiveDuring(POLL_MS, FLOOR_MS, async () => {
        await sleep(200);
        holdEventLoopFor(800);
      }),
    ).rejects.toThrow(isBelowFloor);
  });

  it('fails an operation that holds the event loop in stretches of nearly two intervals', async () => {
    await expect(
      expectEventLoopToRemainResponsiveDuring(POLL_MS, FLOOR_MS, async () => {
        for (let i = 0; i < 5; i++) {
          holdEventLoopFor(190);
          await sleep(0);
        }
      }),
    ).rejects.toThrow(isBelowFloor);
  });

  it('passes an operation whose timer fires up to one Windows clock tick late', async () => {
    // A 20 ms timer on Windows fires about every 31 ms; one interval of credit would score ~65%.
    await expectEventLoopToRemainResponsiveDuring(20, 400, async () => {
      const until = performance.now() + 500;
      while (performance.now() < until) {
        holdEventLoopFor(30);
        await sleep(0);
      }
    });
  });
});

describe('checking that the event loop is blocked during an operation', () => {
  it('passes an operation that holds the event loop until it ends', async () => {
    await expectEventLoopToBeBlockedDuring(20, async () => holdEventLoopFor(200));
  });

  it('fails an operation that lets the event loop run', async () => {
    await expect(expectEventLoopToBeBlockedDuring(20, () => sleep(200))).rejects.toThrow(
      /expected true to be false/,
    );
  });

  // A long interval, so the worker being paused on a busy runner can't stretch
  // a short operation past it; at 20 ms a 10 ms pause was enough.
  it('fails an operation that ends before the timer could fire', async () => {
    await expect(expectEventLoopToBeBlockedDuring(500, async () => {})).rejects.toThrow(
      /to be greater than or equal to 500/,
    );
  });

  it('fails an operation that holds the event loop for less than one interval', async () => {
    await expect(
      expectEventLoopToBeBlockedDuring(500, async () => holdEventLoopFor(10)),
    ).rejects.toThrow(/to be greater than or equal to 500/);
  });
});
