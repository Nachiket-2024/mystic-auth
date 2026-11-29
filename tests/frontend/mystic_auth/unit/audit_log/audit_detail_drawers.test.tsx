// The two audit detail drawers: how stored values are shown, and copying.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SecurityDetailsDrawer from '@/audit_log/security_log/SecurityDetailsDrawer';
import AuthorizationDetailsDrawer from '@/audit_log/authorization_log/AuthorizationDetailsDrawer';

const navigation = {
  onClose: () => {}, index: 1, total: 2, onPrevious: () => {}, onNext: () => {},
  canGoPrevious: false, canGoNext: true, language: 'en' as const,
};
const securityEvent = {
  id: 9, user_email: null, event_type: 'custom_app-event', success: true, ip_address: '203.0.113.9',
  user_agent: null, request_id: null, created_at: '2026-01-01T00:00:00Z',
  event_metadata: {
    custom_flag: true, other_flag: false, nothing: null, empty_list: [], names: ['a', 'b'],
    nested: { inner_key: 'inner value' }, items: [{ item_name: 'first' }], count: 3,
  },
};
const denial = {
  id: 7, user_email: 'person@example.com', action: 'users:delete', resource_type: 'users',
  resource_identifier: null, allowed: false, granting_policy_names: [], candidate_policy_names: ['support'],
  failed_conditions: { support: ['owner_only'] },
  context: { requested_at: '2026-01-02T03:04:05Z', is_owner: false, tags: [], scope: { team_name: 'blue' }, missing: null },
  created_at: '2026-01-01T00:00:00Z',
};

describe('security details drawer', () => {
  it('shows stored metadata as readable text', () => {
    render(<SecurityDetailsDrawer {...navigation} entry={securityEvent} />);
    const text = screen.getByRole('dialog').textContent!;
    for (const expected of ['Custom app event', 'Custom Flag', 'Yes', 'No', 'a, b', 'inner value', 'first', '3']) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('[object Object]');
    expect(screen.queryByRole('button', { name: 'Only this user' })).toBeNull();
  });

  it('copies the IP address and only confirms a copy that worked', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('refused'));
    render(<SecurityDetailsDrawer {...navigation} entry={securityEvent} />);

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(write).toHaveBeenLastCalledWith('203.0.113.9');
    expect(await screen.findByRole('button', { name: 'Copy' }, { timeout: 3000 })).toBeInTheDocument();
  });
});

describe('authorization details drawer', () => {
  it('explains a denial with readable context', () => {
    render(<AuthorizationDetailsDrawer {...navigation} entry={denial} />);
    const text = screen.getByRole('dialog').textContent!;
    for (const expected of ['Denied', 'support', 'blue']) expect(text).toContain(expected);
    expect(text).not.toContain('2026-01-02T03:04:05Z');
    expect(text).not.toContain('[object Object]');
  });

  it('copies the user and the event id', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    render(<AuthorizationDetailsDrawer {...navigation} entry={denial} />);

    const [copyUser, copyEvent] = screen.getAllByRole('button', { name: 'Copy' });
    await user.click(copyUser);
    expect(write).toHaveBeenLastCalledWith('person@example.com');
    await user.click(copyEvent);
    expect(write).toHaveBeenLastCalledWith('7');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('says so when no policy was considered', () => {
    render(<AuthorizationDetailsDrawer {...navigation} entry={{ ...denial, candidate_policy_names: [], failed_conditions: null, context: null }} />);
    expect(screen.getByRole('dialog').textContent).toMatch(/no policies/i);
  });
});
