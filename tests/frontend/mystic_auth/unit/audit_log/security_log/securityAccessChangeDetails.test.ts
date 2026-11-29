// How an access change reads in the security drawer and the user dialog.
import { describe, it, expect } from 'vitest';
import i18next, { type TFunction } from 'i18next';

import { securityAccessChangeDetails, securityAccessChangeSummary } from '@/audit_log/security_log/securityAccessChangeDetails';

const t = i18next.getFixedT('en', 'audit_log') as unknown as TFunction<'audit_log'>;
const entry = (event_type: string, event_metadata: Record<string, unknown> | null, user_email: string | null = 'target@example.com') => ({
  id: 1, user_email, event_type, success: true, ip_address: null, user_agent: null,
  request_id: null, event_metadata, created_at: '2026-01-01T00:00:00Z',
});

const CHANGES: [string, Record<string, string>][] = [
  ['policy_assigned', { policy_name: 'reporting', assigned_by: 'actor@example.com' }],
  ['policy_revoked', { policy_name: 'reporting', revoked_by: 'actor@example.com' }],
  ['policy_action_revoked', { policy_name: 'reporting', action: 'users:read', revoked_by: 'actor@example.com' }],
  ['permission_granted', { action: 'users:read', resource_type: 'users', granted_by: 'actor@example.com' }],
  ['permission_revoked', { action: 'users:read', resource_type: 'users', revoked_by: 'actor@example.com' }],
  ['user_role_changed', { old_role: 'user', new_role: 'auditor', changed_by: 'actor@example.com' }],
];

describe.each(CHANGES)('security access change: %s', (eventType, metadata) => {
  it('names the target, the actor and every changed value', () => {
    const values = securityAccessChangeDetails(entry(eventType, metadata), t).map((detail) => detail.value);
    expect(values.sort()).toEqual(['target@example.com', ...Object.values(metadata)].sort());

    const summary = securityAccessChangeSummary(entry(eventType, metadata), t)!;
    for (const value of Object.values(metadata)) expect(summary).toContain(value);
  });

  it('leaves out missing or blank values and dashes them in the summary', () => {
    const blank = Object.fromEntries(Object.keys(metadata).map((key) => [key, '  ']));
    expect(securityAccessChangeDetails(entry(eventType, blank, null), t)).toEqual([]);
    expect(securityAccessChangeSummary(entry(eventType, blank), t)).toContain('-');
    for (const value of Object.values(metadata)) {
      expect(securityAccessChangeSummary(entry(eventType, blank), t)).not.toContain(value);
    }
  });
});

describe('security access change: other events', () => {
  it.each([['login_success', { policy_name: 'reporting' }], ['policy_assigned', null]] as const)(
    'has no details or summary for %s with %o',
    (eventType, metadata) => {
      expect(securityAccessChangeDetails(entry(eventType, metadata), t)).toEqual([]);
      expect(securityAccessChangeSummary(entry(eventType, metadata), t)).toBeNull();
    },
  );
});
