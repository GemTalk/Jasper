import { describe, it, expect } from 'vitest';
import { OneAtATime } from '../oneAtATime';

describe('running tasks one at a time', () => {
  it('starts each task only once the one before it has finished', async () => {
    const queue = new OneAtATime();
    const order: string[] = [];
    let finishFirst: () => void = () => {};

    const first = queue.run(async () => {
      order.push('first starts');
      await new Promise<void>((resolve) => (finishFirst = resolve));
      order.push('first ends');
    });
    const second = queue.run(async () => {
      order.push('second starts');
      return 2;
    });
    await new Promise((resolve) => setImmediate(resolve));
    finishFirst();

    await first;
    expect(await second).toBe(2);
    expect(order).toEqual(['first starts', 'first ends', 'second starts']);
  });

  it('still runs the next task after one fails, and passes the failure to its own caller', async () => {
    const queue = new OneAtATime();

    const failing = queue.run(() => Promise.reject(new Error('no such class')));
    const next = queue.run(() => Promise.resolve('ran'));

    await expect(failing).rejects.toThrow('no such class');
    await expect(next).resolves.toBe('ran');
  });
});
