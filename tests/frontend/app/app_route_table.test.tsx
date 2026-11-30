// Every route in App.tsx renders its own page for a visitor allowed to see it,
// and the command palette shortcut only works while signed in.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import App from '@app/App';
import { useAuthStore } from '@/store/authStore';
import { APP_NAME, translations } from '@app/sdk';
import '@app/translations/registerLegalTranslations';
import '@app/translations/registerStatusPagesTranslations';

const mock = new MockAdapter(api);
const initialAuthState = useAuthStore.getState();
const SLOW = { timeout: 10_000 };

function renderAppAt(path: string) {
  window.history.pushState({}, '', path);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><App /></QueryClientProvider>);
}

// The whole heading text, with the app name filled in.
function appCopy(ns: string, key: string): RegExp {
  const text = translations.t(key, { ns, appName: APP_NAME });
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

const signedIn = () =>
  mock.onGet('/auth/me').reply(200, {
    name: 'Route User', email: 'routes@example.com', role: 'user',
    permissions: ['users:list_all', 'policies:read', 'permissions:read', 'rate_limits:read'],
  });

beforeEach(() => {
  mock.reset();
  useAuthStore.setState(initialAuthState, true);
});
afterEach(() => {
  cleanup();
  window.history.pushState({}, '', '/');
});

describe('App route table', () => {
  it.each([
    ['/users', /^Users$/], ['/policies', /^Policies$/], ['/permissions', /^Permissions$/],
    ['/rate-limits', /Rate limit/i], ['/audit-log', /Audit log/i], ['/account-settings', /Account settings/i],
  ])('renders %s for a permitted visitor', async (path, heading) => {
    signedIn();
    mock.onAny().reply(404);
    renderAppAt(path);

    expect(await screen.findByRole('heading', { level: 1, name: heading }, SLOW)).toBeInTheDocument();
    expect(window.location.pathname).toBe(path);
  });

  it.each([
    ['/signup', /sign up|create/i], ['/verify-account', /verif/i], ['/password-reset-request', /password/i],
    ['/reset-password', /password/i], ['/confirm-delete', /delet/i],
    // App-owned pages: their copy is the project's own.
    ['/privacy', appCopy('legal', 'privacy.title')],
    ['/terms', appCopy('legal', 'terms.title')],
    ['/not-authorized', appCopy('status_pages', 'notAuthorized.title')],
  ])('renders the public page %s', async (path, heading) => {
    mock.onGet('/auth/me').reply(401);
    mock.onAny().reply(404);
    renderAppAt(path);

    await waitFor(() => expect(screen.getAllByRole('heading', { name: heading }).length).toBeGreaterThan(0), SLOW);
    expect(window.location.pathname).toBe(path);
  });

  it('opens and closes the command palette with the shortcut once signed in', async () => {
    signedIn();
    mock.onAny().reply(404);
    renderAppAt('/audit-log');
    await screen.findByRole('heading', { level: 1 }, SLOW);

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog', {}, SLOW)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await screen.findByRole('dialog');
    act(() => useAuthStore.getState().setAuthenticated(false));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('ignores the shortcut when signed out', async () => {
    mock.onGet('/auth/me').reply(401);
    renderAppAt('/login');
    await screen.findByRole('button', { name: 'Log in' }, SLOW);

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
