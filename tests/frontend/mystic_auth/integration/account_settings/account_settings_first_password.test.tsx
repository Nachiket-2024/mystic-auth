// A first password on an old session needs an identity check before it is saved.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import MockAdapter from 'axios-mock-adapter';
import { startAuthentication } from '@simplewebauthn/browser';

import api from '@/api/axiosInstance';
import AccountSettingsPage from '@/account_settings/AccountSettingsPage';
import { useAuthStore } from '@/store/authStore';

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
  browserSupportsWebAuthn: () => true,
}));

const mock = new MockAdapter(api);
const initialAuthState = useAuthStore.getState();

function seedProfile(overrides?: { hasPassword?: boolean }) {
  useAuthStore.setState(initialAuthState, true);
  useAuthStore.getState().setAuthenticated(true);
  useAuthStore.getState().setProfile({
    name: 'Test User',
    email: 'user@example.com',
    role: 'user',
    permissions: ['users:read_own', 'users:update_own'],
    has_password: overrides?.hasPassword ?? true,
    created_at: '2026-01-15T00:00:00Z',
    active_sessions: 1,
    brand_color: null,
  });
}

function renderAccountSettings() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AccountSettingsPage />
        </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AccountSettingsPage first password', () => {
  beforeEach(() => {
    mock.reset();
    mock.onGet('/authorization/users/me/policies').reply(200, { policies: [] });
    mock.onGet('/authorization/users/me/permissions').reply(200, { permissions: [] });
  });

  it('asks to confirm identity before a first password on an old session, then saves it', async () => {
    seedProfile({ hasPassword: false });
    mock.onPut('/users/me').replyOnce(403, { code: 'PASSKEY_STEP_UP_REQUIRED', detail: 'Confirm your identity to continue.' });
    mock.onPut('/users/me').reply(200, { has_password: true });
    mock.onGet('/auth/passkeys').reply(200, [{ id: 1, name: 'Laptop' }]);
    mock.onPost('/auth/passkeys/authentication/options').reply(200, {});
    mock.onPost('/auth/passkeys/step-up/passkey').reply(200, {});
    vi.mocked(startAuthentication).mockResolvedValue({ id: 'c' } as never);

    renderAccountSettings();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Password' }));
    await user.type(screen.getByPlaceholderText(/add a password so you can also sign in without google/i), 'NewPassword1');
    await user.click(screen.getByRole('button', { name: /set password/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /continue with google/i })).toBeInTheDocument();
    expect(document.getElementById('password-mutation-error')).toBeNull();

    await user.click(await within(dialog).findByRole('button', { name: /use a passkey/i }));

    await waitFor(() => expect(mock.history.put.length).toBe(2));
    expect(JSON.parse(mock.history.put[1].data)).toEqual({ password: 'NewPassword1' });
  });

  it('sends the typed first password along before going to Google, and keeps it out of browser storage', async () => {
    seedProfile({ hasPassword: false });
    mock.onPut('/users/me').reply(403, { code: 'PASSKEY_STEP_UP_REQUIRED', detail: 'Confirm your identity to continue.' });
    mock.onGet('/auth/passkeys').reply(200, []);
    mock.onPost('/auth/passkeys/step-up/google').reply(200, { authorization_url: '#google' });

    renderAccountSettings();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Password' }));
    await user.type(screen.getByPlaceholderText(/add a password so you can also sign in without google/i), 'NewPassword1');
    await user.click(screen.getByRole('button', { name: /set password/i }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /continue with google/i }));

    await waitFor(() => expect(window.location.hash).toBe('#google'));
    expect(JSON.parse(mock.history.post.at(-1)!.data)).toEqual({ password: 'NewPassword1' });
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('NewPassword1');
    window.history.replaceState({}, '', window.location.pathname);
  });
});
