import { expect, it } from 'vitest';
import { move } from './order.js';

it('moves an item up or down and leaves the original alone', () => {
  const items = ['a', 'b', 'c'];
  expect(move(items, 2, 0)).toEqual(['c', 'a', 'b']);
  expect(move(items, 0, 1)).toEqual(['b', 'a', 'c']);
  expect(items).toEqual(['a', 'b', 'c']);
});
