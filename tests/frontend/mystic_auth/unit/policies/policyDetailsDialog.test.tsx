// The read-only policy view: conditions as readable text, and no way into
// editing a protected policy or editing without permission.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { useAuthStore } from '@/store/authStore';
import PolicyDetailsDialog from '@/policies/dialogs/PolicyDetailsDialog';

const mock = new MockAdapter(api);
const policy = {
  id: 1, name: 'team_reporting', description: null, resource_type: 'users', actions: ['users:read_any'],
  effect: 'allow', is_active: false, created_by: 'maker@example.com',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
  conditions: { owner_only: true, is_open: false, allowed_teams: ['blue', 'green'], excluded: [], window: { start_hour: 9 }, note: null },
};

const Location = () => <p data-testid="location">{useLocation().pathname + useLocation().search}</p>;

function show(props: Partial<React.ComponentProps<typeof PolicyDetailsDialog>> = {}, permissions: string[] = []) {
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Viewer', email: 'viewer@example.com', role: 'user', permissions, has_password: true,
    created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <PolicyDetailsDialog isOpen policy={policy} onClose={() => {}} {...props} />
        <Routes><Route path="*" element={<Location />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return () => screen.getByRole('dialog').textContent!;
}

beforeEach(() => {
  mock.reset();
  mock.onAny().reply(200, []);
});

describe('policy details dialog', () => {
  it('shows conditions as readable text', () => {
    const text = show()();

    for (const expected of ['Owner only', 'Yes', 'Is open', 'No', 'blue, green', 'Start hour: 9', 'maker@example.com']) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('[object Object]');
  });

  it('says when a policy has no conditions and no creator', () => {
    const text = show({ policy: { ...policy, conditions: null, created_by: null, is_active: true } })();

    expect(screen.getByText('None')).toBeInTheDocument();
    expect(text).not.toContain('Owner only');
    expect(text).not.toContain('maker@example.com');
  });

  it('warns when permission to edit was lost while open', () => {
    show({ onSubmit: () => {}, onEdit: () => {}, initialTab: 'edit', onFormClose: () => {} });

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /edit/i })).toBeNull();
  });

  it('never opens a protected policy for editing', () => {
    show(
      { policy: { ...policy, name: 'system_superuser' }, onSubmit: () => {}, onEdit: () => {}, onFormClose: () => {}, initialTab: 'edit' },
      ['policies:update'],
    );

    expect(screen.getByRole('tab', { name: /details/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/protected/i, { selector: 'span' })).toBeInTheDocument();
  });

  it('opens the users who hold the policy, only for someone who may list users', async () => {
    show({}, ['users:list_all']);

    await userEvent.click(screen.getByRole('button', { name: /holders/i }));

    expect(screen.getByTestId('location')).toHaveTextContent('/users?policy=team_reporting');
  });

  it('hides the holders link otherwise, and closes', async () => {
    const onClose = vi.fn();
    show({ onClose });

    expect(screen.queryByRole('button', { name: /holders/i })).toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: /close/i })[0]);
    expect(onClose).toHaveBeenCalled();
  });
});
