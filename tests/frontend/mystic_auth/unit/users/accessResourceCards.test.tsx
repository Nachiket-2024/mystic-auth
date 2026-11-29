// The grouped list of someone's access: marks sensitive actions, names where
// each grant came from, and its groups work from the keyboard.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import AccessResourceCards from '@/users/dialogs/AccessResourceCards';

const items = [
  { action: 'users:read_own', resource_type: 'users', sourceLabels: ['self_access', 'Direct'] },
  { action: 'users:delete_any', resource_type: 'users' },
  { action: 'security_audit:read', resource_type: 'security_audit', sourceLabels: [] },
];

describe('access resource cards', () => {
  it('shows every group expanded with each grant\'s sources', () => {
    render(<AccessResourceCards items={items} emptyText="No access" />);

    expect(screen.getAllByRole('table')).toHaveLength(2);
    expect(screen.getByText('self_access, Direct')).toBeInTheDocument();
  });

  it('collapses and reopens a group by click and keyboard', async () => {
    render(<AccessResourceCards items={items} emptyText="No access" />);
    const user = userEvent.setup();
    const [users] = screen.getAllByRole('button', { expanded: true });

    await user.click(users);
    expect(screen.getAllByRole('table')).toHaveLength(1);
    users.focus();
    await user.keyboard('{Enter}');
    expect(screen.getAllByRole('table')).toHaveLength(2);
    await user.keyboard(' ');
    expect(users).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('a');
    expect(users).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the empty text without grants', () => {
    render(<AccessResourceCards items={[]} emptyText="No access" />);

    expect(screen.getByText('No access')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
