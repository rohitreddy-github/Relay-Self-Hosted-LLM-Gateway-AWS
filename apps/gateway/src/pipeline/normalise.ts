import { chatRequestSchema, type ChatRequest, type UnifiedChatRequest } from '@relay/shared';
import { RelayError } from '../lib/errors.js';
import { parseBody } from '../lib/validate.js';
import type { ProviderRegistry, Route } from '../providers/registry.js';
import type { AuthContext } from './auth.js';

export function parseChatRequest(body: unknown): ChatRequest {
  return parseBody(chatRequestSchema, body);
}

/** Direct `provider/model` names skip the configured routes, so a key must list them by name. */
export function mayUseRoute({ key }: AuthContext, route: Route): boolean {
  if (key.allowedRoutes.includes(route.alias)) return true;
  return key.allowedRoutes.length === 0 && !route.direct;
}

export function selectRoute(registry: ProviderRegistry, auth: AuthContext, model: string): Route {
  const route = registry.resolve(model);
  if (route && mayUseRoute(auth, route)) return route;
  if (route) throw new RelayError('route_not_allowed');
  throw new RelayError('invalid_request', {
    status: 404,
    message: `The model "${model.slice(0, 100)}" does not exist. GET /v1/models lists the available ones.`,
  });
}

/** Everything a provider needs except the model name, which depends on the chosen target. */
export function toUnified(body: ChatRequest): Omit<UnifiedChatRequest, 'model'> {
  const maxTokens = body.max_completion_tokens ?? body.max_tokens;
  return {
    messages: body.messages,
    ...(maxTokens != null && { maxTokens }),
    ...(body.temperature != null && { temperature: body.temperature }),
    ...(body.top_p != null && { topP: body.top_p }),
    ...(body.stop != null && { stop: [body.stop].flat() }),
    ...(body.seed != null && { seed: body.seed }),
    ...(body.presence_penalty != null && { presencePenalty: body.presence_penalty }),
    ...(body.frequency_penalty != null && { frequencyPenalty: body.frequency_penalty }),
    ...(body.response_format != null && { responseFormat: body.response_format }),
    ...(body.tools?.length && { tools: body.tools }),
    ...(body.tool_choice != null && { toolChoice: body.tool_choice }),
  };
}
