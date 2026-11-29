// Pages and search entries a downstream app adds follow the same permission
// rules as the built-in ones.
import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MockAdapter from 'axios-mock-adapter';
import { Folder } from 'lucide-react';

import api from '@/api/axiosInstance';
import { useAuthStore } from '@/store/authStore';
import { useCommandPaletteResults } from '@/layout/command_palette/CommandPaletteResults';

const mock = new MockAdapter(api);
const NAV = [
  { label: 'Projects', to: '/projects', icon: Folder },
  { label: 'Secret projects', to: '/secret-projects', permission: 'projects:read', icon: Folder },
];
const ITEMS = [
  { label: 'Archive a project', group: 'Projects', detail: 'Danger zone', to: '/projects?tab=archive', icon: Folder, matchKeys: ['retire'] },
  { label: 'Hidden export', group: 'Projects', to: '/projects?tab=export', permission: 'projects:read', icon: Folder },
];

function search(query: string, permissions: string[]) {
  // In act(): a hook from an earlier search() may still be mounted and subscribed.
  act(() => {
    useAuthStore.getState().setAuthenticated(true);
    useAuthStore.getState().setProfile({
      name: 'Viewer', email: 'viewer@example.com', role: 'user', permissions, has_password: true,
      created_at: '2026-01-15T00:00:00Z', active_sessions: 1, brand_color: null,
    });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useCommandPaletteResults(query, NAV, ITEMS), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}
const found = (result: ReturnType<typeof search>['result']) => JSON.stringify(result.current, (key, value) => (key === 'icon' ? undefined : value));

beforeEach(() => {
  mock.reset();
  mock.onGet('/authorization/permissions/catalog').reply(200, [
    { action: 'users:read_any', resource_type: 'users', description: 'Read project members' },
    { action: 'users:read_any', resource_type: 'users', description: 'Read project members' },
  ]);
  mock.onGet('/users/').reply(200, [{ name: 'Project Person', email: 'person@example.com' }]);
  mock.onGet('/authorization/policies').reply(200, [{ name: 'project_policy', description: null }]);
});

describe('command palette extensions', () => {
  it('finds added entries by label and extra keyword, hiding unpermitted ones', () => {
    const byLabel = found(search('project', []).result);
    expect(byLabel).toContain('/projects?tab=archive');
    expect(byLabel).not.toContain('/secret-projects');
    expect(byLabel).not.toContain('tab=export');

    expect(found(search('retire', []).result)).toContain('Projects · Danger zone');
    expect(mock.history.get).toHaveLength(0);
  });

  it('adds permitted entries, one row per permission, plus users and policies', async () => {
    const { result } = search('project', ['projects:read', 'permissions:read', 'users:list_all', 'policies:read']);

    await waitFor(() => expect(found(result)).toContain('person@example.com'));
    await waitFor(() => expect(found(result)).toContain('project_policy'));
    const text = found(result);
    expect(text).toContain('/secret-projects');
    expect(text).toContain('tab=export');
    await waitFor(() => expect(found(result).match(/users:read_any · users/g)).toHaveLength(1));
  });
});
