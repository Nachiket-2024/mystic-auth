// "Who holds this permission": loading, forbidden and empty must never look
// like each other, and links appear only for pages the viewer may open.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';

import { useAuthStore } from '@/store/authStore';
import PermissionDetailsDialog from '@/permissions/PermissionDetailsDialog';

const entry = { action: 'users:delete', resource_type: 'users', description: 'Delete users' };
const usage = {
  action: 'users:delete', resource_type: 'users', total_user_count: 2, policy_user_count: 2,
  direct_grant_count: 0, policies: [{ name: 'support', user_count: 2 }, { name: 'cleanup', user_count: 0 }],
};

function show(props: Partial<React.ComponentProps<typeof PermissionDetailsDialog>>, permissions: string[] = []) {
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Viewer', email: 'viewer@example.com', role: 'user', permissions, has_password: true,
    created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  render(
    <MemoryRouter>
      <PermissionDetailsDialog isOpen entry={entry} usage={usage} onClose={() => {}} {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => useAuthStore.getState().setAuthenticated(true));

describe('permission details dialog', () => {
  it('links holders and policies for a viewer who may open those pages', () => {
    show({}, ['policies:read', 'users:list_all']);

    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/users?permission=users%3Adelete&permission_source=policy', '/policies', '/policies',
    ]);
  });

  it('shows the same counts without links otherwise', () => {
    show({});

    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByText('support')).toBeInTheDocument();
  });

  it('distinguishes nobody from unknown', () => {
    show({ usage: { ...usage, total_user_count: 0, policy_user_count: 0, policies: [] } });
    const nobody = screen.getByRole('dialog').textContent;

    expect(nobody).toMatch(/nobody|no one/i);
  });

  it('shows dashes while this action has no usage entry', () => {
    show({ usage: undefined, entry: { ...entry, action: 'users:read', resource_type: 'unlisted' } });

    expect(screen.getAllByText('–')).toHaveLength(2);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/nobody|no one/i);
  });

  it('says it is still loading', () => {
    show({ usageLoading: true });

    expect(screen.getAllByText(/loading/i)).toHaveLength(2);
    expect(screen.queryByText('support')).toBeNull();
  });

  it.each([[true, /access|permission/i], [false, /load|couldn|failed/i]])(
    'explains unavailable holder data (forbidden: %s) and offers a retry',
    async (usageForbidden, message) => {
      const onRetryUsage = vi.fn();
      show({ usageError: true, usageForbidden, onRetryUsage });

      expect(screen.getByRole('alert').textContent).toMatch(message);
      expect(screen.queryByText('support')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: /retry/i }));
      expect(onRetryUsage).toHaveBeenCalled();
    },
  );

  it('offers no retry without a handler, and closes', async () => {
    const onClose = vi.fn();
    show({ usageError: true, onClose });

    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: /close/i })[0]);
    expect(onClose).toHaveBeenCalled();
  });

  it('renders nothing without an entry', () => {
    show({ entry: null });

    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
