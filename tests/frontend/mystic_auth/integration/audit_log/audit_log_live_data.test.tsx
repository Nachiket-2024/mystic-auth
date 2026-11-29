// The audit log is a live feed: new events keep arriving while the page is open.
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { queryClient } from '@/core/queryClient';
import { useAuthStore } from '@/store/authStore';
import AuditLogPage from '@/audit_log/AuditLogPage';
import { timeRangeToApiParams } from '@/audit_log/auditLogListConfig';
import TimeRangeControl from '@/ui/filters/TimeRangeControl';

const mock = new MockAdapter(api);
const URL = '/authorization/audit-log/me';

const entry = (id: number) => ({
  id, user_email: 'user@example.com', action: 'users:read_own', resource_type: 'users',
  resource_identifier: `record-${id}`, allowed: true, granting_policy_names: [], candidate_policy_names: [],
  failed_conditions: null, context: null, created_at: '2026-01-01T00:00:00Z',
});
const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => entry(from - i));

function renderPage() {
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Test User', email: 'user@example.com', role: 'user', permissions: [], has_password: true,
    created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><AuditLogPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('audit log with live data', () => {
  beforeEach(() => {
    mock.reset();
    queryClient.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('does not cut preset ranges off at the time the page was opened', () => {
    const { from, to } = timeRangeToApiParams({ range: '14', customFrom: '', customTo: '' }, Date.now());
    expect(from).toBeDefined();
    expect(to).toBeUndefined();
  });

  it('keeps the open event on screen when a refresh adds a newer one', async () => {
    mock.onGet(URL).reply(200, rows(10, 2), { 'x-total-count': '2' });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByText('record-10'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('10')).toBeInTheDocument();

    mock.reset();
    mock.onGet(URL).reply(200, rows(11, 3), { 'x-total-count': '3' });
    await act(async () => { await queryClient.invalidateQueries(); });
    await screen.findByText('record-11');

    expect(within(drawer).getByText('10')).toBeInTheDocument();
    expect(within(drawer).queryByText('11')).toBeNull();
  });

  it('keeps the rows on screen while the next page loads, and the drawer follows onto it', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mock.onGet(URL).reply(async (config) => {
      if (config.params.offset === 0) return [200, rows(100, 25), { 'x-total-count': '30' }];
      await gate;
      return [200, rows(75, 5), { 'x-total-count': '30' }];
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByText('record-76'));
    const drawer = await screen.findByRole('dialog');

    await user.click(within(drawer).getByRole('button', { name: 'Next' }));
    // Still loading: nothing disappears.
    expect(screen.getByText('record-100')).toBeInTheDocument();
    expect(within(drawer).getByText('26 of 30')).toBeInTheDocument();

    await act(async () => { release(); });
    await waitFor(() => expect(within(drawer).getByText('75')).toBeInTheDocument());
  });

  it('allows picking the local today even when it is still yesterday in UTC', async () => {
    const original = process.env.TZ;
    process.env.TZ = 'Asia/Kolkata';
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-03-10T20:00:00Z')); // 11 March, 01:30 in India
      render(<TimeRangeControl value={{ range: '14', customFrom: '', customTo: '' }} onChange={() => {}} />);
      await userEvent.click(screen.getByRole('button', { name: /Last 14 days/ }));
      expect(screen.getByLabelText('To')).toHaveAttribute('max', '2026-03-11');
    } finally {
      process.env.TZ = original;
    }
  });
});
