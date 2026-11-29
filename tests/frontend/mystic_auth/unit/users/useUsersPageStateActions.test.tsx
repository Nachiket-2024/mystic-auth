// A refused user action shows the server's reason and keeps its confirmation
// open, so it never looks as if the change happened.
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { useAuthStore } from '@/store/authStore';
import { toaster } from '@/ui/toaster/toasterInstance';
import { useUsersPageState } from '@/users/useUsersPageState';
import type { ManagedUserRead } from '@/api/users_api';

const mock = new MockAdapter(api);
const target = { id: 2, email: 'target@example.com', role: 'user' } as ManagedUserRead;
let created: Mock;

function setup() {
  useAuthStore.getState().setAuthenticated(true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useUsersPageState(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
    ),
  }).result;
}

type State = ReturnType<typeof useUsersPageState>;
const errorShown = () => waitFor(() => expect(created).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })));

beforeEach(() => {
  vi.restoreAllMocks();
  created = vi.spyOn(toaster, 'create') as unknown as Mock;
  mock.reset();
  mock.onGet('/users/').reply(200, [target], { 'x-total-count': '1' });
  mock.onAny().reply(403, { detail: 'Not allowed' });
});

describe('users page actions that the server refuses', () => {
  it.each([
    ['deactivate', (s: State) => s.setDeletingUser(target), (s: State) => s.handleDeleteConfirm(), (s: State) => s.deletingUser],
    ['delete', (s: State) => s.setPurgingUser(target), (s: State) => s.handlePurgeConfirm(), (s: State) => s.purgingUser],
    ['role change', (s: State) => s.setPendingRoleChange({ user: target, role: 'auditor' }), (s: State) => s.handleRoleChangeConfirm(), (s: State) => s.pendingRoleChange],
  ])('keeps the %s confirmation open', async (_name, open, confirm, pending) => {
    const state = setup();
    act(() => open(state.current));

    act(() => confirm(state.current));

    await errorShown();
    expect(pending(state.current)).not.toBeNull();
  });

  it.each([
    ['deactivate', (s: State) => s.handleDeleteConfirm()],
    ['delete', (s: State) => s.handlePurgeConfirm()],
    ['role change', (s: State) => s.handleRoleChangeConfirm()],
  ])('sends nothing for a %s with no user chosen', async (_name, confirm) => {
    const state = setup();

    act(() => confirm(state.current));

    await waitFor(() => expect(mock.history.get!.length).toBeGreaterThan(0));
    expect([...mock.history.post!, ...mock.history.delete!, ...mock.history.put!, ...mock.history.patch!]).toHaveLength(0);
  });

  it('reports a refused export and a failed "select all matching"', async () => {
    const state = setup();

    act(() => state.current.handleExport());
    await errorShown();

    created.mockClear();
    mock.reset();
    mock.onAny().reply(500);
    await act(() => state.current.handleSelectAllMatching());
    await errorShown();
    expect(state.current.selectAllMatching).toBe(false);
  });
});
