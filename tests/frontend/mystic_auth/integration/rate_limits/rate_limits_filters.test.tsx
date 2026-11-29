// Stat tiles and filters narrow the live counters; each chip undoes its own
// filter, and the login-lockout view never stays on with another endpoint.
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { useAuthStore } from '@/store/authStore';
import RateLimitsPage from '@/rate_limits/RateLimitsPage';

const mock = new MockAdapter(api);
const URL = '/rate-limits/';
const lastParams = () => mock.history.get!.filter((r) => r.url === URL).at(-1)!.params;
const tile = (label: RegExp) => screen.findByRole('button', { name: label });
const chips = () => screen.queryAllByRole('button', { name: 'Clear filters' });

function renderPage() {
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Viewer', email: 'viewer@example.com', role: 'user', permissions: ['rate_limits:read'],
    has_password: true, created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><RateLimitsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mock.reset();
  mock.onGet(URL).reply(200, { entries: [], total: 0, truncated: true });
  mock.onGet('/rate-limits/summary').reply(200, {
    total: 9, at_limit: 2, login_lockouts: 1, by_scope: { ip: 4, account: 3, account_ip: 2 },
  });
});

describe('rate limit tiles and filters', () => {
  it('switches the at-limit and lockout views on and off from their tiles', async () => {
    renderPage();
    const user = userEvent.setup();

    await user.click(await tile(/^2\s*At/i));
    await waitFor(() => expect(lastParams().kind).toBe('at_limit'));
    await user.click(await tile(/lockout/i));
    await waitFor(() => expect(lastParams()).toMatchObject({ kind: 'login_lockouts', endpoint: 'login_lock' }));
    await user.click(chips()[0]);
    await waitFor(() => expect(chips()).toHaveLength(0));

    await user.click(await tile(/lockout/i));
    await waitFor(() => expect(chips()).toHaveLength(1));
    await user.click(await tile(/lockout/i));
    await waitFor(() => expect(chips()).toHaveLength(0));
    await user.click(await tile(/^9\s*/));
    expect(chips()).toHaveLength(0);
  });

  it.each([[/^IP/, 'ip'], [/^Account\s*3/, 'account']])(
    'filters by scope %s and toggles it off',
    async (name, scope) => {
      renderPage();
      const user = userEvent.setup();
      const segment = await screen.findByRole('radio', { name });

      await user.click(segment);
      await waitFor(() => expect(lastParams().scope).toBe(scope));
      expect(chips()).toHaveLength(1);

      await user.click(segment);
      await waitFor(() => expect(chips()).toHaveLength(0));
    },
  );

  it('clears the identifier and scope together and each from its chip', async () => {
    renderPage();
    const user = userEvent.setup();
    const identifier = await screen.findByRole('textbox', { name: /identifier/i });

    await user.type(identifier, '203.0.113');
    await user.click(await screen.findByRole('radio', { name: /^IP/ }));
    await waitFor(() => expect(lastParams()).toMatchObject({ identifier: '203.0.113', scope: 'ip' }));

    await user.click(chips()[0]);
    expect(identifier).toHaveValue('');
    await user.click(chips()[0]);
    await waitFor(() => expect(chips()).toHaveLength(0));

    await user.type(identifier, 'x');
    await user.click(screen.getByRole('button', { name: /^Clear filters \(1\)$/ }));
    expect(identifier).toHaveValue('');
  });
});
