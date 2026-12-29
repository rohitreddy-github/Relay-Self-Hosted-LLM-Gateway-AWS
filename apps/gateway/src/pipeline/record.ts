import type { requests } from '../db/schema.js';

/** What is logged about a request. It never contains prompt or answer text. */
export type RequestRecord = typeof requests.$inferInsert & {
  createdAt: Date;
  timings: Record<string, number>;
};
