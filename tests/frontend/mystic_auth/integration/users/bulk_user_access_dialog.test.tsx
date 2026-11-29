// The bulk access dialog: what it sends, how it reports per-user outcomes, and
// that nothing chosen carries over to the next selection.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { queryClient } from '@/core/queryClient';
import { useAuthStore } from '@/store/authStore';
import { toaster } from '@/ui/toaster/toasterInstance';
import BulkUserAccessDialog from '@/users/bulk/BulkUserAccessDialog';

const mock = new MockAdapter(api);
const TWO_USERS = ['first@example.com', 'second@example.com'];
const policy = (name: string, resource_type: string, description: string | null) => ({
  id: name.length, name, description, resource_type, actions: ['users:read'], effect: 'allow',
  conditions: null, is_active: true,
});
const outcome = {
  success_count: 1, error_count: 1,
  results: [
    { user_email: 'first@example.com', identifier: 'reporting', status: 'success', error: null },
    { user_email: 'second@example.com', identifier: 'reporting', status: 'error', error: 'User is inactive' },
    { user_email: 'third@example.com', identifier: 'reporting', status: 'already_held', error: null },
  ],
};

function dialog(props: Partial<React.ComponentProps<typeof BulkUserAccessDialog>> = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <BulkUserAccessDialog isOpen userEmails={TWO_USERS} onClose={() => {}} {...props} />
    </QueryClientProvider>
  );
}
const body = (url: string) => JSON.parse(mock.history.post!.filter((r) => r.url === url).at(-1)!.data);

beforeEach(() => {
  mock.reset();
  queryClient.clear();
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Manager', email: 'manager@example.com', role: 'user', has_password: true,
    permissions: [
      'policies:read', 'policies:assign', 'policies:revoke', 'permissions:read', 'permissions:grant',
      'permissions:revoke', 'users:read', 'users:delete', 'users:update',
    ],
    created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  mock.onGet('/authorization/policies').reply(200, [
    policy('reporting', 'users', 'Read reports'), policy('cleanup', 'users', null),
  ]);
  mock.onGet('/authorization/permissions/catalog').reply(200, [
    { action: 'users:read', resource_type: 'users', description: 'Read users' },
    { action: 'users:delete', resource_type: 'users', description: '' },
  ]);
  mock.onPost(/\/authorization\/bulk\//).reply(200, outcome);
});

describe('bulk access dialog: policies', () => {
  it('assigns the chosen policy, then removes it, and filters the outcomes', async () => {
    const user = userEvent.setup();
    render(dialog());
    const assign = await screen.findByRole('button', { name: 'Assign to selected' });
    expect(assign).toBeDisabled();

    await user.type(screen.getByRole('textbox'), 'reports');
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'cleanup' })).toBeNull());
    await user.click(screen.getByRole('switch', { name: 'reporting' }));
    await user.click(assign);
    await waitFor(() => expect(body('/authorization/bulk/policies/assign').items).toEqual(TWO_USERS.map((user_email) => ({ user_email, policy_name: 'reporting' }))));

    const report = (await screen.findByText('User is inactive')).closest<HTMLElement>('[role="dialog"]')!;
    await user.click(within(report).getByRole('radio', { name: /Failed/ }));
    expect(within(report).queryByText('first@example.com')).toBeNull();
    await user.type(within(report).getByRole('textbox'), 'nobody');
    expect(within(report).queryByText('second@example.com')).toBeNull();
    await user.click(within(report).getAllByRole('button', { name: 'Close' })[0]);

    await user.click(screen.getByRole('button', { name: 'Remove from selected' }));
    await waitFor(() => expect(body('/authorization/bulk/policies/remove').items[0].policy_name).toBe('reporting'));
  });

  it('forgets every choice once closed', async () => {
    const user = userEvent.setup();
    const view = render(dialog());
    await user.click(await screen.findByRole('switch', { name: 'reporting' }));
    await user.click(screen.getByRole('switch', { name: 'reporting' }));
    expect(screen.getByRole('button', { name: 'Assign to selected' })).toBeDisabled();
    await user.click(screen.getByRole('switch', { name: 'reporting' }));

    view.rerender(dialog({ isOpen: false }));
    view.rerender(dialog({ userEmails: ['other@example.com'] }));

    expect(await screen.findByRole('switch', { name: 'reporting' })).not.toBeChecked();
  });
});

describe('bulk access dialog: permissions', () => {
  it('rejects invalid conditions, grants with valid ones, then revokes', async () => {
    const user = userEvent.setup();
    render(dialog({ initialTab: 'permissions' }));
    await user.click(await screen.findByRole('switch', { name: 'Read users' }));
    await user.click(screen.getByText('Add conditions', { exact: false }));
    const conditions = screen.getByRole('textbox');

    await user.type(conditions, 'not json');
    await user.click(screen.getByRole('button', { name: 'Grant to selected' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mock.history.post).toHaveLength(0);

    await user.clear(conditions);
    await user.type(conditions, '{{"owner_only": true}');
    await user.click(screen.getByRole('button', { name: 'Grant to selected' }));
    await waitFor(() => expect(body('/authorization/bulk/permissions/assign').items).toEqual(TWO_USERS.map((user_email) => ({
      user_email, action: 'users:read', resource_type: 'users', conditions: { owner_only: true },
    }))));
    await user.click(within((await screen.findByText('User is inactive')).closest<HTMLElement>('[role="dialog"]')!).getAllByRole('button', { name: 'Close' })[0]);

    await user.click(screen.getByRole('button', { name: 'Revoke from selected' }));
    await waitFor(() => expect(body('/authorization/bulk/permissions/remove').items[0].action).toBe('users:read'));
  });

  it('collapses groups, toggles a row by clicking it and copies its key', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    render(dialog({ initialTab: 'permissions' }));
    const read = await screen.findByRole('switch', { name: 'Read users' });

    await user.click(screen.getByText('Read users'));
    expect(read).toBeChecked();
    await user.click(read.closest('div.cursor-pointer')!);
    expect(read).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Copy users:read:users' }));
    expect(write).toHaveBeenCalledWith('users:read:users');
    expect(read).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByRole('switch')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Expand all: / }));
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: /^Collapse all: / }));
    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });
});

describe('bulk access dialog: roles, tabs and the selected users', () => {
  it('moves between tabs by keyboard and sets a role without offering the system role', async () => {
    const user = userEvent.setup();
    render(dialog());
    const [policies, permissions, roles] = screen.getAllByRole('tab');
    policies.focus();
    for (const [key, expected] of [['{ArrowRight}', permissions], ['{End}', roles], ['{ArrowLeft}', permissions], ['{Home}', policies], ['{ArrowUp}', roles]] as const) {
      await user.keyboard(key);
      await waitFor(() => expect(expected).toHaveFocus());
      expect(expected).toHaveAttribute('aria-selected', 'true');
    }

    expect(screen.queryByRole('switch', { name: 'System' })).toBeNull();
    const role = screen.getAllByRole('switch')[0];
    await user.click(role);
    await user.click(role);
    await user.click(role);
    await user.click(screen.getByRole('button', { name: 'Set role for selected' }));
    await waitFor(() => expect(body('/authorization/bulk/users/role').items).toHaveLength(2));
  });

  it.each([
    ['policies', 'reporting', 'Assign to selected'],
    ['policies', 'reporting', 'Remove from selected'],
    ['permissions', 'Read users', 'Grant to selected'],
    ['permissions', 'Read users', 'Revoke from selected'],
    ['roles', null, 'Set role for selected'],
  ] as const)('shows an error when the %s request fails (%s, %s)', async (initialTab, choice, action) => {
    mock.reset();
    mock.onGet('/authorization/policies').reply(200, [policy('reporting', 'users', null)]);
    mock.onGet('/authorization/permissions/catalog').reply(200, [{ action: 'users:read', resource_type: 'users', description: 'Read users' }]);
    mock.onPost().reply(500);
    const toast = vi.spyOn(toaster, 'create');
    const user = userEvent.setup();
    render(dialog({ initialTab }));
    await user.click(choice ? await screen.findByRole('switch', { name: choice }) : screen.getAllByRole('switch')[0]);

    await user.click(screen.getByRole('button', { name: action }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })));
    toast.mockRestore();
  });

  it('pages and searches a large selection', async () => {
    const many = Array.from({ length: 60 }, (_, i) => `user${String(i).padStart(2, '0')}@example.com`);
    const user = userEvent.setup();
    render(dialog({ userEmails: many }));
    await user.click(screen.getByRole('button', { name: /60.*selected|selected.*60/i }));
    const list = (await screen.findByText('user00@example.com')).closest<HTMLElement>('[role="dialog"]')!;
    expect(within(list).queryByText('user50@example.com')).toBeNull();

    await user.click(within(list).getByRole('button', { name: 'Next' }));
    expect(within(list).getByText('user50@example.com')).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Previous' }));
    expect(within(list).getByText('user00@example.com')).toBeInTheDocument();

    await user.type(within(list).getByRole('textbox'), 'user59');
    await waitFor(() => expect(within(list).queryByText('user00@example.com')).toBeNull());
    await user.type(within(list).getByRole('textbox'), 'zz');
    await waitFor(() => expect(within(list).queryByText('user59@example.com')).toBeNull());
    await user.click(within(list).getAllByRole('button', { name: 'Close' })[0]);
  });
});
