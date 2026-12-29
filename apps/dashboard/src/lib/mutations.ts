import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type ApiOptions } from './api.js';
import { notify } from './notify.js';

type Entity = 'keys' | 'teams' | 'providers' | 'routes' | 'cache';

/** Changing one thing also changes lists that mention it. */
const AFFECTED: Record<Entity, string[]> = {
  keys: ['keys', 'teams'],
  teams: ['teams', 'keys'],
  providers: ['providers', 'routes', 'health'],
  routes: ['routes'],
  cache: ['cache'],
};

export interface Change extends Omit<ApiOptions, 'params'> {
  path: string;
  method: 'POST' | 'PUT' | 'DELETE';
  /** Shown once it worked. */
  done: string;
}

export function useChange<T = unknown>(entity: Entity) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method, body }: Change) => api<T>(path, { method, body }),
    onSuccess: async (_result, { done }) => {
      notify(done);
      await Promise.all(
        AFFECTED[entity].map((key) => queries.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
}
