import { KeyedTurns, Turns } from './turns';

/** A turn its test settles by hand, and whether it has started. */
function held<T>() {
  let settle!: { resolve: (v: T) => void; reject: (e: Error) => void };
  let started = false;
  const promise = new Promise<T>(
    (resolve, reject) => (settle = { resolve, reject }),
  );
  return {
    work: () => {
      started = true;
      return promise;
    },
    started: () => started,
    ...settle,
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('Turns', () => {
  it('runs each after the one before has settled, and a failure is its caller alone', async () => {
    const turns = new Turns();
    const first = held<number>();
    const second = held<number>();

    const one = turns.run(first.work);
    const two = turns.run(second.work);
    await tick();
    expect([first.started(), second.started()]).toEqual([true, false]);

    first.reject(new Error('refused'));
    await expect(one).rejects.toThrow('refused');
    await tick();
    expect(second.started()).toBe(true);

    second.resolve(2);
    await expect(two).resolves.toBe(2);
  });

  it('is idle once every turn asked for so far has settled, a failed one included', async () => {
    const turns = new Turns();
    const only = held<void>();
    const ran = turns.run(only.work).catch(() => undefined);
    let idle = false;
    void turns.idle().then(() => (idle = true));

    await tick();
    expect(idle).toBe(false);
    only.reject(new Error('lost'));
    await ran;
    await tick();
    expect(idle).toBe(true);
  });
});

describe('KeyedTurns', () => {
  it('holds work on one key behind that key alone, and starts afresh once forgotten', async () => {
    const turns = new KeyedTurns();
    const a1 = held<void>();
    const a2 = held<void>();
    const b = held<void>();

    void turns.run('a', a1.work);
    void turns.run('a', a2.work);
    void turns.run('b', b.work);
    await tick();
    expect([a1.started(), a2.started(), b.started()]).toEqual([
      true,
      false,
      true,
    ]);

    turns.forget('a');
    const a3 = held<void>();
    void turns.run('a', a3.work);
    await tick();
    expect(a3.started()).toBe(true);
    expect(a2.started()).toBe(false);
  });

  it('evicts keys once their last turn settles without disturbing active keys', async () => {
    const turns = new KeyedTurns();
    const map = (turns as unknown as { turns: Map<string, unknown> }).turns;
    const first = held<string>();
    const second = held<string>();

    const p1 = turns.run('k', first.work);
    const p2 = turns.run('k', second.work);
    expect(map.has('k')).toBe(true);

    first.reject(new Error('boom'));
    await expect(p1).rejects.toThrow('boom');
    await tick();
    expect(map.has('k')).toBe(true);

    second.resolve('ok');
    await expect(p2).resolves.toBe('ok');
    await tick();
    expect(map.has('k')).toBe(false);
  });
});
