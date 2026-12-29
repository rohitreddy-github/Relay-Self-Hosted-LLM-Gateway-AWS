import { UNSUPPORTED_CONTENT } from '@relay/shared';
import { z } from 'zod';
import { RelayError } from './errors.js';

/** Checks input from a client. The error names the first problem and where it is. */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const path = issue?.path.join('.');
  const message = `${path ? `${path}: ` : ''}${issue?.message ?? 'Invalid request'}`;
  throw new RelayError(isUnsupportedContent(issue) ? UNSUPPORTED_CONTENT : 'invalid_request', {
    message,
  });
}

const idSchema = z.object({ id: z.uuid() });

/** The `:id` of a path. Something that is no id cannot exist either. */
export function parseId(params: unknown): string {
  const { data } = idSchema.safeParse(params);
  if (!data) throw new RelayError('not_found');
  return data.id;
}

function isUnsupportedContent(issue: z.core.$ZodIssue | undefined): boolean {
  return issue?.code === 'custom' && issue.params?.reason === UNSUPPORTED_CONTENT;
}
