import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

import { queryClient } from '@/core/queryClient';
import PoliciesPage from '@/policies/PoliciesPage';
import { Toaster } from '@/ui/toaster/toaster';
import { toaster } from '@/ui/toaster/toasterInstance';

import { mock, seed, PERMISSION_CATALOG, SAMPLE_POLICIES } from './policiesPageTestSupport';

// What is on screen must match what is saved: after Undo on the status
// switch, and around the edit form's save-immediately action switches.

const PERMISSIONS = ['policies:read', 'policies:update', 'users:read_own', 'policies:create'];

// Mutations refresh the app's shared client, so the page must use it too.
function renderPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PoliciesPage />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('PoliciesPage: saved and unsaved state', () => {
  beforeEach(() => {
    mock.reset();
    queryClient.clear();
    seed(PERMISSIONS);
    mock.onGet('/authorization/permissions/catalog').reply(200, PERMISSION_CATALOG);
  });

  afterEach(async () => {
    await act(async () => {
      toaster.remove();
    });
  });

  it('shows the policy as active again after Undo', async () => {
    let isActive = true;
    mock.onGet('/authorization/policies').reply(() => [200, [{ ...SAMPLE_POLICIES[0], is_active: isActive }]]);
    mock.onPut('/authorization/policies/report_viewer').reply((config) => {
      isActive = JSON.parse(config.data).is_active;
      return [200, { ...SAMPLE_POLICIES[0], is_active: isActive }];
    });
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('switch', { name: 'Deactivate' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(mock.history.put.length).toBe(2));

    await waitFor(() => expect(screen.getByRole('switch', { name: 'Deactivate' })).toBeChecked());
  });

  async function openEditForm() {
    mock.onGet('/authorization/policies').reply(200, SAMPLE_POLICIES);
    mock.onPut('/authorization/policies/report_viewer').reply(200, SAMPLE_POLICIES[0]);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    return user;
  }

  it('still warns about an unsaved description after an action was saved', async () => {
    seed([...PERMISSIONS, 'policies:delete']);
    const user = await openEditForm();
    await user.type(screen.getByDisplayValue('Basic report viewing access'), ' changed');
    await user.click(screen.getByRole('tab', { name: /^Actions/ }));
    // A second action, so revoking it never leaves the policy empty.
    await user.click(await screen.findByRole('switch', { name: 'Read own users' }));
    await waitFor(() => expect(mock.history.put.length).toBe(1));

    await user.click(screen.getByRole('tab', { name: /Basics/ }));
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
  });

  it('does not save an action on its own while a new resource type is unsaved', async () => {
    const user = await openEditForm();
    await user.click(screen.getByRole('combobox', { name: 'Resource type' }));
    await user.click(await screen.findByRole('option', { name: 'Policies' }));
    await user.click(screen.getByRole('tab', { name: /^Actions/ }));
    await user.click(await screen.findByRole('switch', { name: 'Read policies' }));

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(mock.history.put.length).toBe(0);
  });

  it('does not grant a revoked action back after switching tabs', async () => {
    seed([...PERMISSIONS, 'policies:delete']);
    let saved = { ...SAMPLE_POLICIES[0], actions: ['policies:read', 'policies:update'], resource_type: 'policies' };
    mock.onGet('/authorization/policies').reply(() => [200, [saved]]);
    mock.onPut('/authorization/policies/report_viewer').reply((config) => {
      saved = { ...saved, ...JSON.parse(config.data), updated_at: '2026-02-01T00:00:00Z' };
      return [200, saved];
    });
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('tab', { name: /^Actions/ }));
    await user.click(await screen.findByRole('switch', { name: 'Read policies' }));
    await waitFor(() => expect(mock.history.put.length).toBe(1));

    await user.click(screen.getByRole('tab', { name: 'Details' }));
    await user.click(screen.getByRole('tab', { name: 'Edit' }));
    await user.click(screen.getByRole('tab', { name: /^Actions/ }));

    expect(await screen.findByRole('switch', { name: 'Read policies' })).not.toBeChecked();
  });
});
