import { RelayError } from '../lib/errors.js';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

/** Turns broken database constraints into messages that make sense to the user. */
export async function explainConflicts<T>(
  work: Promise<T>,
  messages: { duplicate?: string; missing?: string },
): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const code = databaseCode(error);
    if (code === UNIQUE_VIOLATION && messages.duplicate) {
      throw new RelayError('conflict', { message: messages.duplicate, cause: error });
    }
    if (code === FOREIGN_KEY_VIOLATION && messages.missing) {
      throw new RelayError('invalid_request', { message: messages.missing, cause: error });
    }
    throw error;
  }
}

/** The driver's error is wrapped by the query builder. */
function databaseCode(error: unknown): unknown {
  if (!(error instanceof Error)) return undefined;
  if ('code' in error) return error.code;
  return databaseCode(error.cause);
}

export function found<T>(row: T | undefined): T {
  if (row === undefined) throw new RelayError('not_found');
  return row;
}
