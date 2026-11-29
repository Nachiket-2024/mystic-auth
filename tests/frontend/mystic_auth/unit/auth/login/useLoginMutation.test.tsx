// A failed login keeps a useful message even when the response carries no
// error code, for example when a proxy answers instead of the backend.
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { translateErrorCode } from '@/api/apiError';
import { useLoginMutation } from '@/auth/login/useLoginMutation';

const mock = new MockAdapter(api);

async function failedLoginMessage() {
  const client = new QueryClient();
  const { result } = renderHook(() => useLoginMutation(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  result.current.mutate({ email: 'person@example.com', password: 'wrong' });
  await waitFor(() => expect(result.current.isError).toBe(true));
  return result.current.error!.message;
}

beforeEach(() => mock.reset());

describe('login failure messages without an error code', () => {
  it.each([
    [401, 'INVALID_CREDENTIALS'],
    [429, 'TOO_MANY_ATTEMPTS'],
    [502, 'SERVER_ERROR'],
  ])('explains a %i response', async (status, code) => {
    mock.onPost('/auth/login').reply(status, {});

    expect(await failedLoginMessage()).toBe(translateErrorCode(code, { endpoint: 'login' }));
  });

  it('explains a network failure', async () => {
    mock.onPost('/auth/login').networkError();

    expect(await failedLoginMessage()).toBe(translateErrorCode('NETWORK_ERROR'));
  });

  it('keeps the server message for other statuses', async () => {
    mock.onPost('/auth/login').reply(400, { detail: 'That request was not accepted' });

    expect(await failedLoginMessage()).toBe('That request was not accepted');
  });
});
