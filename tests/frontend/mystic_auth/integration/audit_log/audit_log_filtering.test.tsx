// Each of the four log views: drawer shortcuts filter the table, chips undo
// them, and the filters reach the API.
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { queryClient } from '@/core/queryClient';
import { useAuthStore } from '@/store/authStore';
import AuditLogPage from '@/audit_log/AuditLogPage';

const mock = new MockAdapter(api);

const decision = {
  id: 7, user_email: 'person@example.com', action: 'users:read_own', resource_type: 'users',
  resource_identifier: 'record-7', allowed: true, granting_policy_names: ['self_access'],
  candidate_policy_names: ['self_access'], failed_conditions: null, context: null,
  created_at: '2026-01-01T00:00:00Z',
};
const securityEvent = {
  id: 9, user_email: 'person@example.com', event_type: 'login_failure', success: false,
  ip_address: '203.0.113.9', user_agent: 'agent', request_id: 'request-9', event_metadata: null,
  created_at: '2026-01-01T00:00:00Z',
};

type View = {
  name: string; category: string; scope: string; url: string; row: object;
  shortcuts: [button: string, param: string, value: unknown][];
};
const VIEWS: View[] = [
  {
    name: 'my decisions', category: 'authorization', scope: 'mine', url: '/authorization/audit-log/me',
    row: decision, shortcuts: [['Only this action', 'action', 'users:read_own']],
  },
  {
    name: 'all decisions', category: 'authorization', scope: 'all', url: '/authorization/audit-log',
    row: decision,
    shortcuts: [['Only this user', 'search', 'person@example.com'], ['Only this action', 'action', 'users:read_own']],
  },
  {
    name: 'my security events', category: 'security', scope: 'mine', url: '/audit/security-log/me',
    row: securityEvent,
    shortcuts: [['Only this IP', 'ip_address', '203.0.113.9'], ['Only this event', 'event_type', 'login_failure']],
  },
  {
    name: 'all security events', category: 'security', scope: 'all', url: '/audit/security-log',
    row: securityEvent,
    shortcuts: [
      ['Only this user', 'search', 'person@example.com'],
      ['Only this IP', 'ip_address', '203.0.113.9'],
      ['Only this event', 'event_type', 'login_failure'],
    ],
  },
];

function renderView({ category, scope }: View) {
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Reviewer', email: 'reviewer@example.com', role: 'user',
    permissions: ['policies:read', 'security_audit:read'], has_password: true,
    created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/audit-log?category=${category}&scope=${scope}`]}>
        <AuditLogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const lastParams = (url: string) => mock.history.get!.filter((request) => request.url === url).at(-1)!.params;
const chipButtons = () => screen.queryAllByRole('button', { name: 'Clear filters' });
const openFirstRow = async (user: ReturnType<typeof userEvent.setup>) => {
  await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row').length).toBeGreaterThan(1));
  await user.click(within(screen.getByRole('table')).getAllByRole('row')[1]);
  return screen.findByRole('dialog');
};
const rangeButton = (days: number) => screen.findByRole('button', { name: `Time range: Last ${days} days` });
const clearAll = () => screen.queryByRole('button', { name: /^Clear filters \(\d+\)$/ });

describe.each(VIEWS)('audit log filtering: $name', (view) => {
  const reply = (rows: object[]) => {
    mock.onGet(view.url).reply(200, rows, { 'x-total-count': String(rows.length) });
    mock.onGet(/login-trend$/).reply(200, []);
  };

  beforeEach(() => {
    mock.reset();
    queryClient.clear();
  });

  it('applies each drawer shortcut and removes it again from its chip', async () => {
    reply([view.row]);
    renderView(view);
    const user = userEvent.setup();

    for (const [button, param, value] of view.shortcuts) {
      await user.click(within(await openFirstRow(user)).getByRole('button', { name: button }));
      await waitFor(() => expect(lastParams(view.url)[param]).toBe(value));

      await user.click(chipButtons()[0]);
      await waitFor(() => expect(clearAll()).toBeNull());
    }
  });

  it('clears every filter at once and sorts by a column', async () => {
    reply([view.row]);
    renderView(view);
    const user = userEvent.setup();
    const [button, param] = view.shortcuts[0];
    await screen.findByRole('table');
    await user.click(within(await openFirstRow(user)).getByRole('button', { name: button }));

    await user.click(await screen.findByRole('button', { name: /^Clear filters \(1\)$/ }));
    await waitFor(() => expect(clearAll()).toBeNull());

    const table = screen.getByRole('table');
    await user.click(within(table).getByRole('button', { name: /When/ }));
    await waitFor(() => expect(lastParams(view.url).sort_by).toBe('created_at'));
    expect(lastParams(view.url)[param]).toBeFalsy();
  });

  it('offers a longer range when empty, and chips that undo it', async () => {
    reply([]);
    renderView(view);
    const user = userEvent.setup();
    const firstFrom = await waitFor(() => lastParams(view.url).from as string);

    await user.click(await screen.findByRole('button', { name: 'Show last 90 days' }));
    await waitFor(() => expect(lastParams(view.url).from < firstFrom).toBe(true));

    await user.click(chipButtons()[0]);
    expect(await rangeButton(14)).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Show last 90 days' }));
    expect(await rangeButton(90)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /^Clear filters \(1\)$/ }));
    expect(await rangeButton(14)).toBeInTheDocument();
  });

  it('offers to clear filters when they match nothing, and sends the result filter', async () => {
    reply([]);
    renderView(view);
    const user = userEvent.setup();
    const failed = view.category === 'security' ? 'Failed' : 'Denied';
    const param = view.category === 'security' ? 'success' : 'allowed';

    await user.click(await screen.findByRole('button', { name: failed }));
    await waitFor(() => expect(lastParams(view.url)[param]).toBe(false));
    await user.click(chipButtons()[0]);
    await waitFor(() => expect(clearAll()).toBeNull());

    await user.click(screen.getByRole('button', { name: failed }));
    await waitFor(() => expect(chipButtons()).toHaveLength(2)); // the chip and the empty state
    await user.click(chipButtons()[1]);
    await waitFor(() => expect(clearAll()).toBeNull());
  });
});
