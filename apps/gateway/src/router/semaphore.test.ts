import { expect, it } from 'vitest';
import { Semaphore } from './semaphore.js';

const never = new AbortController().signal;

it('passes slots on in order and never exceeds the limit', async () => {
  const semaphore = new Semaphore();
  let running = 0;
  let highest = 0;
  const order: number[] = [];
  await Promise.all(
    Array.from({ length: 20 }, async (_, index) => {
      const release = await semaphore.acquire(3, 1000, never);
      order.push(index);
      highest = Math.max(highest, (running += 1));
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      release!();
      release!();
    }),
  );
  expect(highest).toBe(3);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(semaphore.running).toBe(0);
});

it('gives up after the waiting time', async () => {
  const semaphore = new Semaphore();
  const release = await semaphore.acquire(1, 10, never);
  expect(await semaphore.acquire(1, 10, never)).toBeUndefined();
  release!();
  expect(await semaphore.acquire(1, 10, never)).toBeDefined();
});

it('stops waiting when the client leaves', async () => {
  const semaphore = new Semaphore();
  const release = await semaphore.acquire(1, 10, never);
  const client = new AbortController();
  const waiting = semaphore.acquire(1, 1000, client.signal);
  client.abort(new Error('gone'));
  await expect(waiting).rejects.toThrow('gone');
  release!();
  expect(semaphore.running).toBe(0);
});
