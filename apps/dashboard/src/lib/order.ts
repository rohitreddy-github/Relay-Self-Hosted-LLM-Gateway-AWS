/** Returns a copy in which one item has moved to another place. */
export function move<T>(items: T[], from: number, to: number): T[] {
  const copy = [...items];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}
