import { describe, expect, it } from 'vitest';
import { expectEventLoopToRemainResponsiveDuring } from './support/timers';

function holdEventLoopFor(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Spin: nothing else on this thread can run until the time is up.
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('checking that the event loop stays responsive during an operation', () => {
  it(
    'passes an operation that leaves the event loop free while it waits',
    { repeats: 50 },
    async () => {
      await expectEventLoopToRemainResponsiveDuring(20, 400, () => sleep(500));
    },
  );

  it(
    'fails an operation that holds the event loop for most of its run, then lets it go',
    { repeats: 50 },
    async () => {
      await expect(
        expectEventLoopToRemainResponsiveDuring(20, 400, async () => {
          await sleep(0);
          holdEventLoopFor(400);
          await sleep(100);
        }),
      ).rejects.toThrow(/to be greater than or equal to 400/);
    },
  );

  it('fails an operation that holds the event loop until it ends', { repeats: 50 }, async () => {
    await expect(
      expectEventLoopToRemainResponsiveDuring(20, 400, async () => {
        await sleep(100);
        holdEventLoopFor(400);
      }),
    ).rejects.toThrow(/to be greater than or equal to 400/);
  });
});
