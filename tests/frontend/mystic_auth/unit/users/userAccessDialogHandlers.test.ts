// Access changes from the user dialog: what is sent, what is reported, and
// that Undo sends the exact reverse change.
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';

import * as handlers from '@/users/dialogs/userAccessDialogHandlers';
import { toaster } from '@/ui/toaster/toasterInstance';

type Options = { onSuccess?: () => void; onError?: (error: Error) => void };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FakeMutation = any;

/** A mutation that succeeds or fails at once and records what it was sent. */
function mutation(fails = false) {
  const mutate = vi.fn((_input: unknown, options: Options) =>
    fails ? options.onError?.(new Error('server refused')) : options.onSuccess?.());
  // One fake stands in for every mutation type; the handlers only call mutate.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { mutate } as any as FakeMutation;
}

const t = ((key: string) => key) as never;
const user = { userEmail: 'person@example.com', t };
let created: Mock;
let updated: Mock;
let dismissed: Mock;

beforeEach(() => {
  vi.restoreAllMocks();
  created = vi.spyOn(toaster, 'create').mockReturnValue('pending' as never) as unknown as Mock;
  updated = vi.spyOn(toaster, 'update').mockReturnValue(undefined as never) as unknown as Mock;
  dismissed = vi.spyOn(toaster, 'dismiss').mockReturnValue(undefined as never) as unknown as Mock;
});

const clickUndo = (spy: Mock) => spy.mock.calls.map((call) => call.at(-1)).find((toast) => toast.action)!.action.onClick();
const errors = () => created.mock.calls.filter(([toast]) => toast.type === 'error');
const titles = () => created.mock.calls.map(([toast]) => toast.title);

describe.each([
  [false, 'users:accessDialog.policyAssignedToast', 'users:accessDialog.policyRevokedToast'],
  [true, 'users:accessDialog.policyRevokedToast', 'users:accessDialog.policyAssignedToast'],
])('toggling a policy (was assigned: %s)', (wasAssigned, done, undone) => {
  const run = (forwardFails = false, reverseFails = false) => {
    const forward = mutation(forwardFails);
    const reverse = mutation(reverseFails);
    handlers.togglePolicy({
      ...user, policyName: 'reporting', wasAssigned,
      assignMutation: wasAssigned ? reverse : forward,
      revokeMutation: wasAssigned ? forward : reverse,
    });
    return { forward, reverse };
  };

  it('sends the change and offers an Undo that reverses it', () => {
    const { forward, reverse } = run();
    expect(forward.mutate).toHaveBeenCalledWith({ userEmail: user.userEmail, policyName: 'reporting' }, expect.anything());
    expect(reverse.mutate).not.toHaveBeenCalled();

    clickUndo(created);

    expect(reverse.mutate).toHaveBeenCalledWith({ userEmail: user.userEmail, policyName: 'reporting' }, expect.anything());
    expect(titles()).toEqual([done, undone]);
  });

  it('reports a failed change and a failed Undo', () => {
    run(true);
    expect(errors()).toHaveLength(1);

    created.mockClear();
    run(false, true);
    clickUndo(created);
    expect(errors()).toEqual([[{ title: 'server refused', type: 'error' }]]);
  });
});

describe('toggling a direct permission', () => {
  const grant = { action: 'users:read', resourceType: 'users' };

  it.each([
    ['grant', undefined],
    ['revoke', { conditions: { owner_only: true } }],
    ['revoke without conditions', {}],
  ])('can %s and undo it, keeping conditions', (_name, currentGrant) => {
    const grantMutation = mutation();
    const revokePermissionMutation = mutation();
    handlers.toggleDirectPermission({ ...user, ...grant, currentGrant, grantMutation, revokePermissionMutation });

    clickUndo(updated);

    expect(grantMutation.mutate).toHaveBeenCalledTimes(1);
    expect(revokePermissionMutation.mutate).toHaveBeenCalledTimes(1);
    if (currentGrant) {
      expect(grantMutation.mutate.mock.calls[0][0]).toMatchObject({ conditions: (currentGrant as { conditions?: unknown }).conditions });
    }
    expect(errors()).toHaveLength(0);
  });

  it.each([['grant', undefined], ['revoke', {}]])('replaces the pending message when a %s fails', (_name, currentGrant) => {
    handlers.toggleDirectPermission({
      ...user, ...grant, currentGrant, grantMutation: mutation(true), revokePermissionMutation: mutation(true),
    });

    expect(dismissed).toHaveBeenCalledWith('pending');
    expect(errors()).toHaveLength(1);
  });

  it.each([['grant', undefined], ['revoke', {}]])('reports a failed Undo of a %s', (_name, currentGrant) => {
    handlers.toggleDirectPermission({
      ...user, ...grant, currentGrant,
      grantMutation: mutation(!!currentGrant), revokePermissionMutation: mutation(!currentGrant),
    });

    clickUndo(updated);

    expect(errors()).toHaveLength(1);
  });
});

describe('revoking one action from a policy', () => {
  it.each([[false, 'success'], [true, 'error']])('reports the result (fails: %s)', (fails, type) => {
    handlers.requestRevokePolicyAction({
      ...user, policyName: 'reporting', action: 'users:read', revokeActionMutation: mutation(fails),
    });

    expect(created).toHaveBeenCalledWith(expect.objectContaining({ type }));
  });
});

describe('saving grant conditions', () => {
  const save = (conditionsText: string, fails = false) => {
    const grantMutation = mutation(fails);
    const onSaved = vi.fn();
    const problem = handlers.saveConditions({
      ...user, action: 'users:read', resourceType: 'users', conditionsText, grantMutation, onSaved,
    });
    return { problem, grantMutation, onSaved };
  };

  it.each(['not json', 'null', '[1]', '3'])('sends nothing for %s', (text) => {
    const { problem, grantMutation } = save(text);
    expect(problem).toBe('users:permissionsDialog.invalidConditionsJson');
    expect(grantMutation.mutate).not.toHaveBeenCalled();
  });

  it.each([['{"owner_only": true}', { owner_only: true }], ['  ', undefined]])('saves %j', (text, conditions) => {
    const { problem, grantMutation, onSaved } = save(text);
    expect(problem).toBeNull();
    expect(grantMutation.mutate.mock.calls[0][0].conditions).toEqual(conditions);
    expect(onSaved).toHaveBeenCalled();
  });

  it('keeps the editor open when saving fails', () => {
    const { onSaved } = save('{}', true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(errors()).toHaveLength(1);
  });
});

describe('without a selected user', () => {
  it('sends nothing', () => {
    const idle = mutation();
    const none = { userEmail: null, t };
    handlers.togglePolicy({ ...none, policyName: 'p', wasAssigned: false, assignMutation: idle, revokeMutation: idle });
    handlers.requestRevokePolicyAction({ ...none, policyName: 'p', action: 'a', revokeActionMutation: idle });
    handlers.toggleDirectPermission({ ...none, action: 'a', resourceType: 'r', currentGrant: undefined, grantMutation: idle, revokePermissionMutation: idle });
    expect(handlers.saveConditions({ ...none, action: 'a', resourceType: 'r', conditionsText: '', grantMutation: idle, onSaved: () => {} })).toBeNull();
    expect(idle.mutate).not.toHaveBeenCalled();
  });
});
