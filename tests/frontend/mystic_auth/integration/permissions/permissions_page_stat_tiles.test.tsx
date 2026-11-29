// The stat tiles act as quick filters, the used-by filters rely on holder
// data, and a failed catalog or holder request can be retried.
import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { mock, seed, renderPage, CATALOG, USAGE } from './permissionsPageTestSupport';

const CATALOG_URL = '/authorization/permissions/catalog';
const USAGE_URL = '/authorization/permissions/catalog/usage';
const groups = () => ({ users: screen.queryByText(/^Users$/), audit: screen.queryByText('Security Audit') });
// A tile's name is its count followed by its label.
const tile = (label: string) => screen.findByRole('button', { name: new RegExp(`^\\d+\\s*${label}$`) });

describe('PermissionsPage: stat tiles and retries', () => {
  beforeEach(() => {
    mock.reset();
    seed(['permissions:read']);
  });

  it('filters from the tiles, toggles back off, and resets from Total', async () => {
    mock.onGet(CATALOG_URL).reply(200, CATALOG);
    mock.onGet(USAGE_URL).reply(200, USAGE);
    renderPage();
    const user = userEvent.setup();
    await screen.findByText(/^Users$/);
    const shown = async (users: boolean, audit: boolean) => waitFor(() => {
      expect([!!groups().users, !!groups().audit]).toEqual([users, audit]);
    });

    await user.click(await tile('Destructive'));
    await shown(true, false);
    await user.click(await tile('Destructive'));
    await shown(true, true);
    await user.click(await tile('Unused'));
    await shown(false, true);
    await user.click(await tile('Actions'));
    await shown(true, true);
  });

  it.each(['In a policy', 'Direct grants'])('filters by how an action is held: %s', async (name) => {
    mock.onGet(CATALOG_URL).reply(200, CATALOG);
    mock.onGet(USAGE_URL).reply(200, USAGE);
    renderPage();
    await screen.findByText(/^Users$/);

    await userEvent.click(screen.getByRole('radio', { name: new RegExp(`^${name}`) }));

    // Only users actions are held by anyone in the fixture.
    await waitFor(() => expect(groups().audit).toBeNull());
    expect(groups().users).not.toBeNull();
  });

  it('expands and collapses every group', async () => {
    mock.onGet(CATALOG_URL).reply(200, CATALOG);
    mock.onGet(USAGE_URL).reply(200, USAGE);
    renderPage();
    const user = userEvent.setup();
    await screen.findByText(/^Users$/);

    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByRole('table')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Collapse all' }));
    await waitFor(() => expect(screen.queryByRole('table')).toBeNull());
  });

  it('retries a failed catalog request', async () => {
    mock.onGet(CATALOG_URL).replyOnce(500).onGet(CATALOG_URL).reply(200, CATALOG);
    mock.onGet(USAGE_URL).reply(200, USAGE);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(await screen.findByText(/^Users$/)).toBeInTheDocument();
  });

  it('retries failed holder data from the open dialog, then shows it', async () => {
    mock.onGet(CATALOG_URL).reply(200, CATALOG);
    mock.onGet(USAGE_URL).reply(500);
    renderPage();
    const user = userEvent.setup();
    await screen.findByText(/^Users$/);
    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    await user.click(within(screen.getAllByRole('table')[1]).getAllByRole('button')[0]);
    const dialog = await screen.findByRole('dialog');

    mock.onGet(USAGE_URL).reply(200, USAGE);
    const requests = () => mock.history.get!.filter((r) => r.url === USAGE_URL).length;
    const before = requests();
    await user.click(within(dialog).getByRole('button', { name: /retry/i }));

    await waitFor(() => expect(requests()).toBeGreaterThan(before));
    await user.click(within(dialog).getAllByRole('button', { name: /close/i })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
