/**
 * Runs the tasks given to it one after another, each starting once the one before has settled.
 * A task that fails doesn't stop the next.
 */
export class OneAtATime {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let settled!: () => void;
    this.tail = new Promise<void>((resolve) => (settled = resolve));
    try {
      await previous;
      return await task();
    } finally {
      settled();
    }
  }
}
