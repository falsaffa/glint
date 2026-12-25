import { describe, expect, it } from 'vitest';

import { RunQueue } from './runQueue';

/** A job that ends when it's told to. */
function job(log: string[], name: string) {
  let end!: (ok: boolean) => void;
  const run = () => {
    log.push(`start ${name}`);
    return new Promise<void>((resolve, reject) => {
      end = (ok) => (ok ? resolve() : reject(new Error(name)));
    });
  };
  return { run, end: (ok = true) => end(ok) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('RunQueue', () => {
  it('runs at most so many at once, in order, and a failure lets the next one start', async () => {
    const log: string[] = [];
    const queue = new RunQueue(2);
    const jobs = ['a', 'b', 'c', 'd'].map((name) => job(log, name));
    jobs.forEach((j) => queue.add(j.run));
    await settle();
    expect(log).toEqual(['start a', 'start b']);
    jobs[1]!.end(false);
    await settle();
    expect(log).toEqual(['start a', 'start b', 'start c']);
    jobs[0]!.end();
    await settle();
    expect(log).toEqual(['start a', 'start b', 'start c', 'start d']);
  });

  it('drops what hasn’t started when cleared', async () => {
    const log: string[] = [];
    const queue = new RunQueue(1);
    const [a, b] = ['a', 'b'].map((name) => job(log, name));
    queue.add(a!.run);
    queue.add(b!.run);
    queue.clear();
    await settle();
    a!.end();
    await settle();
    expect(log).toEqual(['start a']);
  });
});
