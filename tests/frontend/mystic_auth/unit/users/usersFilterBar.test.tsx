// Each active user filter shows a readable chip that clears only that filter,
// and access filters stay hidden without policies:read.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { useAuthStore } from '@/store/authStore';
import UsersFilterBar from '@/users/UsersFilterBar';

const mock = new MockAdapter(api);

function show(values: Record<string, string>, permissions = ['policies:read']) {
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Viewer', email: 'viewer@example.com', role: 'user', permissions, has_password: true,
    created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
  });
  const setters = {
    setSearch: vi.fn(), setRole: vi.fn(), setVerified: vi.fn(), setStatus: vi.fn(),
    setPolicy: vi.fn(), setPermission: vi.fn(), setLastLogin: vi.fn(), onClearFilters: vi.fn(),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UsersFilterBar
        search="" role="" verified="" status="" policy="" permission="" lastLogin=""
        isFetching={false} totalResults={3} {...values} {...setters}
      />
    </QueryClientProvider>,
  );
  return setters;
}

const chip = (text: RegExp) => screen.getByText(text).querySelector('button')!;

beforeEach(() => {
  mock.reset();
  mock.onGet('/authorization/policies').reply(200, [
    { name: 'zeta', resource_type: 'users' }, { name: 'alpha', resource_type: 'users' },
    { name: 'audit', resource_type: 'security_audit' },
  ]);
});

describe('users filter bar chips', () => {
  it.each([
    [{ search: 'person' }, /person/, 'setSearch'],
    [{ role: 'user' }, /^Role/, 'setRole'],
    [{ verified: 'true' }, /^Verified/, 'setVerified'],
    [{ verified: 'false' }, /^Unverified/, 'setVerified'],
    [{ status: 'active' }, /^Active/, 'setStatus'],
    [{ status: 'deleted' }, /^Deactivated/, 'setStatus'],
    [{ policy: 'reporting' }, /reporting/, 'setPolicy'],
    [{ permission: 'users:delete_any' }, /^Permission/, 'setPermission'],
    [{ permissionSource: 'policy' }, /policy/i, 'setPermission'],
    [{ permissionSource: 'direct' }, /direct/i, 'setPermission'],
    [{ lastLogin: 'never' }, /never/i, 'setLastLogin'],
    [{ lastLogin: 'custom-value' }, /custom-value/, 'setLastLogin'],
  ] as const)('clears %o from its chip', async (values, text, setter) => {
    const setters = show(values);

    await userEvent.click(chip(text));

    expect(setters[setter]).toHaveBeenCalledWith('');
    for (const [name, spy] of Object.entries(setters)) {
      if (name !== setter) expect(spy).not.toHaveBeenCalled();
    }
  });

  it('hides the access filters and their chips without policies:read', async () => {
    show({ policy: 'reporting', permission: 'users:delete_any', permissionSource: 'direct' }, []);

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }));

    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    expect(screen.queryByRole('button', { name: /policy|permission/i })).toBeNull();
    expect(mock.history.get).toHaveLength(0);
  });

  it('lists policies grouped and sorted in the policy filter', async () => {
    const setters = show({});
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    await user.click(await screen.findByRole('button', { name: /Filter by policy/i }));

    const alpha = await screen.findByRole('button', { name: 'alpha' });
    const zeta = screen.getByRole('button', { name: 'zeta' });
    expect(alpha.compareDocumentPosition(zeta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(alpha);

    expect(setters.setPolicy).toHaveBeenCalledWith('alpha');
  });
});
