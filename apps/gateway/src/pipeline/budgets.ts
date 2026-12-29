import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { RelayError } from '../lib/errors.js';
import { redisFailures } from '../lib/metrics.js';
import { loadScript, type RedisScript } from '../redis/client.js';
import type { AuthContext } from './auth.js';

export interface BudgetReservation {
  /** Replaces the estimated cost with the real one. */
  settle: (costMicro: number) => Promise<void>;
}

interface Budget {
  name: string;
  key: string;
  limit: number;
  ttlSeconds: number;
}

const DAY_SECONDS = 86_400;
const NO_CHECK = -1;

/**
 * Enforces daily and monthly budgets in UTC. The estimate is reserved before the call, so
 * requests running at the same time cannot spend the same money twice.
 */
export class BudgetGuard {
  readonly #script: RedisScript;

  constructor(
    redis: Redis,
    private readonly logger: FastifyBaseLogger,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#script = loadScript(redis, 'budget');
  }

  async reserve(auth: AuthContext, estimateMicro: number): Promise<BudgetReservation> {
    const budgets = listBudgets(auth, this.now());
    if (budgets.length === 0) return { settle: () => Promise.resolve() };

    let exceeded: Budget | undefined;
    try {
      const position = await this.#add(budgets, estimateMicro, true);
      exceeded = position > 0 ? budgets[position - 1] : undefined;
    } catch (cause) {
      // Unlike rate limits, a budget protects money, so without its counter nothing is spent.
      redisFailures.inc({ purpose: 'budget' });
      this.logger.error({ err: cause }, 'request refused because its budget cannot be checked');
      throw new RelayError('internal_error', {
        status: 503,
        message: 'The budget cannot be checked right now. Try again later.',
        cause,
      });
    }
    if (exceeded) {
      throw new RelayError('budget_exceeded', {
        message: `This request would exceed the ${exceeded.name} budget.`,
      });
    }

    return {
      settle: async (costMicro) => {
        if (costMicro === estimateMicro) return;
        try {
          await this.#add(budgets, costMicro - estimateMicro, false);
        } catch (err) {
          redisFailures.inc({ purpose: 'budget' });
          this.logger.warn({ err }, 'budget keeps the estimated cost because redis failed');
        }
      },
    };
  }

  async #add(budgets: Budget[], amount: number, check: boolean): Promise<number> {
    const result = await this.#script(
      budgets.map((budget) => budget.key),
      [amount, ...budgets.flatMap((b) => [check ? b.limit : NO_CHECK, b.ttlSeconds])],
    );
    return Number(result);
  }
}

function listBudgets({ key, team }: AuthContext, now: Date): Budget[] {
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const budgets = [
    { owner: 'key', id: key.id, period: 'day', limit: key.dailyBudgetMicro },
    { owner: 'key', id: key.id, period: 'month', limit: key.monthlyBudgetMicro },
    { owner: 'team', id: team.id, period: 'day', limit: team.dailyBudgetMicro },
    { owner: 'team', id: team.id, period: 'month', limit: team.monthlyBudgetMicro },
  ] as const;
  return budgets.flatMap(({ owner, id, period, limit }) => {
    if (limit === null) return [];
    const daily = period === 'day';
    return {
      name: `${daily ? 'daily' : 'monthly'} ${owner}`,
      key: `budget:${period}:${id}:${daily ? day : month}`,
      limit,
      // Longer than the period, so that late corrections still find the counter.
      ttlSeconds: (daily ? 2 : 32) * DAY_SECONDS,
    };
  });
}
