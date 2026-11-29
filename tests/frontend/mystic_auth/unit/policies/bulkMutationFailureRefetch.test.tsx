// A bulk change is sent in batches of 200. If a later batch fails, earlier ones
// are already saved, so the cached data must be refetched.
import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import MockAdapter from 'axios-mock-adapter';

import api from '@/api/axiosInstance';
import { queryClient } from '@/core/queryClient';
import {
  useBulkAssignPoliciesMutation,
  useBulkRemovePoliciesMutation,
  useBulkAssignPermissionsMutation,
  useBulkRemovePermissionsMutation,
  useBulkUpdateRoleMutation,
} from '@/policies/queries/bulkAssignmentMutations';

const mock = new MockAdapter(api);
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);
const userEmails = Array.from({ length: 201 }, (_, i) => `user${i}@example.com`);
const CACHED = ['cached-before-bulk'];

beforeEach(() => {
  mock.reset();
  queryClient.clear();
});

const cases = [
  ['assign policies', useBulkAssignPoliciesMutation, { userEmails, policyName: 'p' }],
  ['remove policies', useBulkRemovePoliciesMutation, { userEmails, policyName: 'p' }],
  ['assign permissions', useBulkAssignPermissionsMutation, { userEmails, action: 'a:b', resourceType: 'a' }],
  ['remove permissions', useBulkRemovePermissionsMutation, { userEmails, action: 'a:b', resourceType: 'a' }],
  ['update roles', useBulkUpdateRoleMutation, { userEmails, role: 'user' }],
] as const;

describe('a bulk change that fails after its first batch', () => {
  it.each(cases)('marks cached data stale: %s', async (_name, useMutationHook, variables) => {
    mock.onAny().replyOnce(200, { results: [], success_count: 200, error_count: 0 });
    mock.onAny().reply(500);
    queryClient.setQueryData(CACHED, 'old');
    const useHook = useMutationHook as () => { mutate: (v: unknown) => void; isError: boolean };
    const { result } = renderHook(() => useHook(), { wrapper });

    result.current.mutate(variables);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(Object.values(mock.history).flat().length).toBe(2);
    expect(queryClient.getQueryState(CACHED)?.isInvalidated).toBe(true);
  });
});
