import type { AdminUser } from '@relay/shared';
import { QueryCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { lazy, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { config } from 'zod';
import { Shell } from './components/shell.js';
import { ErrorNote } from './components/ui.js';
import { Login } from './features/login.js';
import { api, ApiError } from './lib/api.js';
import { restoreTheme } from './lib/theme.js';
import './styles/index.css';

const Overview = lazy(() => import('./features/overview.js'));
const Requests = lazy(() => import('./features/requests.js'));
const Playground = lazy(() => import('./features/playground.js'));
const Keys = lazy(() => import('./features/keys.js'));
const Teams = lazy(() => import('./features/teams.js'));
const Providers = lazy(() => import('./features/providers.js'));
const RoutesPage = lazy(() => import('./features/routes.js'));
const Cache = lazy(() => import('./features/cache.js'));
const Settings = lazy(() => import('./features/settings.js'));

const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401;

const queries: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    // The session has ended, so the sign-in form replaces the page.
    onError: (error) => {
      if (isSignedOut(error)) queries.setQueryData(['me'], null);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 5000,
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400),
    },
  },
});

function App() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () =>
      api<AdminUser>('/me').catch((error: unknown) => {
        if (isSignedOut(error)) return null;
        throw error;
      }),
    staleTime: Infinity,
  });
  if (me.data === undefined) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorNote error={me.error} retry={() => void me.refetch()} />
      </div>
    );
  }
  if (me.data === null) return <Login />;
  return (
    <Routes>
      <Route element={<Shell user={me.data} />}>
        <Route index element={<Overview />} />
        <Route path="requests" element={<Requests />} />
        <Route path="playground" element={<Playground />} />
        <Route path="keys" element={<Keys />} />
        <Route path="teams" element={<Teams />} />
        <Route path="providers" element={<Providers />} />
        <Route path="routes" element={<RoutesPage />} />
        <Route path="cache" element={<Cache />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

// Compiled schemas need `eval`, which the content security policy forbids.
config({ jitless: true });
restoreTheme();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
