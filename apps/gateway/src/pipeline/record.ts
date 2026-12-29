import type { requests } from '../db/schema.js';
import type { Target } from '../providers/registry.js';

/** What is logged about a request. It never contains prompt or answer text. */
export type RequestRecord = typeof requests.$inferInsert & {
  createdAt: Date;
  timings: Record<string, number>;
  /** Prices of the target that answered. The usage writer turns them into the cost. */
  price?: Pick<Target, 'inputPriceMicroPerMtok' | 'outputPriceMicroPerMtok'>;
};
