import {
  IconActivity,
  IconArrowsSplit2,
  IconCloud,
  IconDatabase,
  IconKey,
  IconList,
  IconLogout,
  IconMenu2,
  IconMessage,
  IconMoon,
  IconSettings,
  IconSun,
  IconUsers,
} from '@tabler/icons-react';
import type { AdminUser } from '@relay/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Suspense, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { api } from '../lib/api.js';
import { useNotice } from '../lib/notify.js';
import { setTheme, useTheme } from '../lib/theme.js';
import { IconButton, Skeleton } from './ui.js';

const LINKS = [
  ['/', 'Overview', IconActivity],
  ['/requests', 'Requests', IconList],
  ['/playground', 'Playground', IconMessage],
  ['/keys', 'Keys', IconKey],
  ['/teams', 'Teams', IconUsers],
  ['/providers', 'Providers', IconCloud],
  ['/routes', 'Routes', IconArrowsSplit2],
  ['/cache', 'Cache', IconDatabase],
  ['/settings', 'Settings', IconSettings],
] as const;

export function Shell({ user }: { user: AdminUser }) {
  const [open, setOpen] = useState(false);
  const theme = useTheme();
  const queries = useQueryClient();
  const navigate = useNavigate();

  const signOut = async () => {
    await api('/auth/logout', { method: 'POST' });
    queries.clear();
    void navigate('/');
    queries.setQueryData(['me'], null);
  };

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[13rem_1fr]">
      <a
        href="#content"
        className="sr-only z-10 rounded bg-good px-3 py-2 text-on-good focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <aside className="border-line bg-panel max-md:border-b md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:border-r">
        <div className="flex items-center justify-between py-3 pr-2 pl-4">
          <span className="flex items-center gap-2 text-base font-semibold">
            <img src="/icon.svg" alt="" className="size-6" />
            Relay
          </span>
          <IconButton
            label={open ? 'Hide menu' : 'Show menu'}
            aria-expanded={open}
            className="md:hidden"
            onClick={() => setOpen(!open)}
          >
            <IconMenu2 size={20} />
          </IconButton>
        </div>
        <nav aria-label="Main" className={`px-2 pb-2 md:block md:flex-1 ${open ? '' : 'hidden'}`}>
          {LINKS.map(([to, label, Icon]) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                `flex min-h-9 items-center gap-2.5 rounded px-2 transition ${isActive ? 'bg-raised font-medium' : 'text-dim hover:text-text'}`
              }
            >
              <Icon size={18} stroke={1.6} aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        <div
          className={`items-center gap-1 border-t border-line p-2 md:flex ${open ? 'flex' : 'hidden'}`}
        >
          <span className="min-w-0 flex-1 truncate px-2 text-dim" title={user.email}>
            {user.email}
          </span>
          <IconButton
            label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
          </IconButton>
          <IconButton label="Sign out" onClick={() => void signOut()}>
            <IconLogout size={18} />
          </IconButton>
        </div>
      </aside>
      <main id="content" className="min-w-0">
        <Suspense fallback={<Skeleton rows={6} />}>
          <Outlet />
        </Suspense>
      </main>
      <Notice />
    </div>
  );
}

function Notice() {
  const message = useNotice();
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-10 flex justify-center"
    >
      {message && (
        <p className="rounded border border-line bg-raised px-4 py-2 shadow-lg">{message}</p>
      )}
    </div>
  );
}
