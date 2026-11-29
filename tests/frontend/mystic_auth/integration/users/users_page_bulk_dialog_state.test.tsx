import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { useAuthStore } from '@/store/authStore';
import UsersPage from '@/users/UsersPage';
import { Toaster } from '@/ui/toaster/toaster';
import { toaster } from '@/ui/toaster/toasterInstance';

// State inside the bulk access dialog, which stays mounted while closed:
// nothing chosen or reported in one run may leak into the next.

const mock = new MockAdapter(api);
const initialAuthState = useAuthStore.getState();

function seed(permissions: string[], email = 'admin@example.com') {
  useAuthStore.setState(initialAuthState, true);
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Test Manager',
    email,
    role: 'admin',
    permissions,
    has_password: true,
    created_at: '2026-01-15T00:00:00Z',
    active_sessions: 1,
    brand_color: null,
  });
}

function renderPage({ withToaster = false } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <UsersPage />
          {withToaster && <Toaster />}
        </MemoryRouter>
    </QueryClientProvider>
  );
}

const SAMPLE_USERS = [
  {
    id: 1,
    name: 'Manager User',
    email: 'admin@example.com',
    role: 'admin',
    is_verified: true,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 2,
    name: 'Regular User',
    email: 'user@example.com',
    role: 'user',
    is_verified: true,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
];

async function selectAllRows(user: ReturnType<typeof userEvent.setup>) {
  const rowCheckboxes = await screen.findAllByRole('checkbox', { name: 'Select row' });
  for (const checkbox of rowCheckboxes) {
    await user.click(checkbox);
  }
}

describe('UsersPage bulk dialog state', () => {
  beforeEach(() => {
    mock.reset();
    seed(['users:list_all', 'users:assign_role', 'policies:read', 'policies:assign', 'policies:create']);
    mock.onGet('/users/').reply(200, SAMPLE_USERS);
    mock.onGet('/authorization/policies').reply(200, [
      { id: 1, name: 'reporting', description: 'Reports', resource_type: 'users', actions: ['users:list_all'], effect: 'allow', is_active: true },
    ]);
    const ok = { results: [], success_count: 2, error_count: 0 };
    mock.onPost('/authorization/bulk/users/role').reply(200, ok);
    mock.onPost('/authorization/bulk/policies/assign').reply(200, ok);
  });

  afterEach(async () => {
    await act(async () => {
      toaster.dismiss();
    });
  });

  it('starts empty after being closed, so an earlier choice cannot be applied to other users', async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByText('Regular User');
    await selectAllRows(user);
    await user.click(screen.getByRole('button', { name: 'Set role' }));
    let dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('switch', { name: 'Admin' }));
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Set role' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('switch', { name: 'Admin' })).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Set role for selected' })).toBeDisabled();
  });

  it('does not reopen an earlier role result when switching tabs', async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByText('Regular User');
    await selectAllRows(user);
    await user.click(screen.getByRole('button', { name: 'Set role' }));
    const dialog = await screen.findByRole('dialog');
    const closeResult = async () => {
      await screen.findByText('2 succeeded, 0 failed');
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByText('2 succeeded, 0 failed')).not.toBeInTheDocument());
    };
    await user.click(within(dialog).getByRole('switch', { name: 'Admin' }));
    await user.click(within(dialog).getByRole('button', { name: 'Set role for selected' }));
    await closeResult();
    await user.click(within(dialog).getByRole('tab', { name: 'Policies' }));
    await user.click(await within(dialog).findByRole('switch', { name: 'reporting' }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign to selected' }));
    await closeResult();

    await user.click(within(dialog).getByRole('tab', { name: 'Set role' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(screen.queryByText('2 succeeded, 0 failed')).not.toBeInTheDocument();
  });

  it('ignores a "select all matching" reply that arrives after the filters changed', async () => {
    mock.reset();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    mock.onGet('/users/').reply(async (config) => {
      if (config.params?.limit === 1000) await held;
      return [200, SAMPLE_USERS, { 'x-total-count': '30' }];
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByText('Regular User');
    await selectAllRows(user);
    await user.click(await screen.findByRole('button', { name: /Select all 30/ }));
    await user.type(screen.getByRole('textbox'), 'reg');
    await waitFor(() => expect(mock.history.get.some((request) => request.params?.search === 'reg')).toBe(true));

    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(screen.getByRole('button', { name: 'Set role' })).toBeDisabled();
  });
});
