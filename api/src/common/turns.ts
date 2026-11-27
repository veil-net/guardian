/**
 * Work run one at a time, each after every earlier one has settled, landed or
 * not: what two callers must not overlap in, such as reading a table and then
 * writing what it read. A turn's failure is its caller's alone; the next runs
 * anyway.
 */
export class Turns {
  private last: Promise<unknown> = Promise.resolve();

  /** Runs `work` once every earlier turn has settled, and settles with it. */
  run<T>(work: () => Promise<T>): Promise<T> {
    const run = this.last.then(work, work);
    this.last = run.catch(() => undefined);

    return run;
  }

  /** Settles once every turn asked for so far has, landed or not. */
  async idle(): Promise<void> {
    await this.last;
  }
}

/** Turns kept per key: work on one key waits for that key's earlier work alone. */
export class KeyedTurns {
  private readonly turns = new Map<string, Turns>();

  /** Runs `work` once every earlier turn on `key` has settled, and settles with it. */
  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    let turns = this.turns.get(key);
    if (!turns) this.turns.set(key, (turns = new Turns()));

    return turns.run(work);
  }

  /** Forgets a key that will see no more work. */
  forget(key: string): void {
    this.turns.delete(key);
  }
}
