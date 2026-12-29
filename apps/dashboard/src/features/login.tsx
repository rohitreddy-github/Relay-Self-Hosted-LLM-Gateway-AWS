import type { AdminUser } from '@relay/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, ErrorNote, Field, Input } from '../components/ui.js';
import { api } from '../lib/api.js';

export function Login() {
  const queries = useQueryClient();
  const login = useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      api<AdminUser>('/auth/login', { method: 'POST', body }),
    onSuccess: (user) => queries.setQueryData(['me'], user),
  });
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <title>Sign in – Relay</title>
      <form
        className="grid w-full max-w-sm gap-4 rounded-md border border-line bg-panel p-6"
        action={(form) =>
          login.mutate({
            email: form.get('email') as string,
            password: form.get('password') as string,
          })
        }
      >
        <div className="flex items-center gap-3">
          <img src="/icon.svg" alt="" className="size-9" />
          <h1>Sign in to Relay</h1>
        </div>
        <Field label="Email">
          {(props) => (
            <Input
              {...props}
              name="email"
              type="email"
              autoComplete="username"
              required
              autoFocus
            />
          )}
        </Field>
        <Field label="Password">
          {(props) => (
            <Input
              {...props}
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          )}
        </Field>
        <ErrorNote error={login.error} />
        <Button type="submit" look="primary" busy={login.isPending}>
          Sign in
        </Button>
      </form>
    </main>
  );
}
