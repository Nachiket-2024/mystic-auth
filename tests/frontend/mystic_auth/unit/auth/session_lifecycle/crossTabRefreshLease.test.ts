// The localStorage lease used without Web Locks (jsdom has none): only one tab
// may rotate the refresh token, and a stuck or crashed tab must not block others.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AxiosResponse } from 'axios';

import { runCrossTabRefresh } from '@/auth/session_lifecycle/crossTabRefresh';

const LEASE = 'mystic-auth:refresh-lease';
const RESULT = 'mystic-auth:refresh-rotation-result';
const rotated = { data: { message: 'rotated here' } } as AxiosResponse<unknown>;

const lease = () => JSON.parse(localStorage.getItem(LEASE) ?? 'null');
const result = () => JSON.parse(localStorage.getItem(RESULT) ?? 'null');
const otherTabHoldsLease = (expiresAt = Date.now() + 15_000) =>
  localStorage.setItem(LEASE, JSON.stringify({ owner: 'other-tab', expiresAt }));
const otherTabFinishes = (success: boolean) => {
  localStorage.setItem(RESULT, JSON.stringify({ epoch: 1, success }));
  localStorage.removeItem(LEASE);
  window.dispatchEvent(new StorageEvent('storage', { key: LEASE }));
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('cross-tab refresh without Web Locks', () => {
  it('holds the lease only while rotating and publishes the outcome', async () => {
    const request = vi.fn(async () => {
      expect(lease().owner).not.toBe('other-tab');
      return rotated;
    });

    await expect(runCrossTabRefresh(request)).resolves.toBe(rotated);

    expect(lease()).toBeNull();
    expect(result()).toEqual({ epoch: 1, success: true });
  });

  it('releases the lease and publishes a failure when rotation fails', async () => {
    await expect(runCrossTabRefresh(async () => { throw new Error('rejected'); })).rejects.toThrow('rejected');

    expect(lease()).toBeNull();
    expect(result()).toEqual({ epoch: 1, success: false });
  });

  it('keeps extending its lease during a slow rotation', async () => {
    vi.useFakeTimers();
    let finish!: (value: AxiosResponse<unknown>) => void;
    const pending = runCrossTabRefresh(() => new Promise((resolve) => { finish = resolve; }));
    const first = lease().expiresAt;

    await vi.advanceTimersByTimeAsync(20_000);
    expect(lease().expiresAt).toBeGreaterThanOrEqual(first + 15_000);

    finish(rotated);
    await pending;
    expect(lease()).toBeNull();
  });

  it('waits for the tab holding the lease and reuses its successful rotation', async () => {
    otherTabHoldsLease();
    const request = vi.fn(async () => rotated);
    const pending = runCrossTabRefresh(request);

    // An unrelated storage change must not end the wait.
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    otherTabFinishes(true);

    expect((await pending).status).toBe(200);
    expect(request).not.toHaveBeenCalled();
  });

  it('rotates itself when the other tab failed', async () => {
    otherTabHoldsLease();
    const request = vi.fn(async () => rotated);
    const pending = runCrossTabRefresh(request);

    otherTabFinishes(false);

    await expect(pending).resolves.toBe(rotated);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('wakes on the other tab\'s broadcast message', async () => {
    otherTabHoldsLease();
    const pending = runCrossTabRefresh(async () => rotated);
    const channel = new BroadcastChannel('mystic-auth-session');

    localStorage.removeItem(LEASE);
    channel.postMessage({ type: 'something-else' });
    channel.postMessage({ type: 'refresh-finished' });

    await expect(pending).resolves.toBe(rotated);
    channel.close();
  });

  it('takes over from a crashed tab once its lease expires', async () => {
    vi.useFakeTimers();
    otherTabHoldsLease();
    const request = vi.fn(async () => rotated);
    const pending = runCrossTabRefresh(request);

    await vi.advanceTimersByTimeAsync(14_000);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(pending).resolves.toBe(rotated);
  });

  it('retries when its lease write does not stick', async () => {
    const original = Storage.prototype.setItem;
    let dropped = false;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === LEASE && !dropped) { dropped = true; return; }
      original.call(this, key, value);
    });

    await expect(runCrossTabRefresh(async () => rotated)).resolves.toBe(rotated);
    expect(dropped).toBe(true);
  });

  it('still refreshes when storage cannot be written', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const request = vi.fn(async () => rotated);

    await expect(runCrossTabRefresh(request)).resolves.toBe(rotated);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(['not json', '{"owner": 5}'])('ignores a damaged lease and result: %s', async (damaged) => {
    localStorage.setItem(LEASE, damaged);
    localStorage.setItem(RESULT, damaged);

    await expect(runCrossTabRefresh(async () => rotated)).resolves.toBe(rotated);
    expect(result()).toEqual({ epoch: 1, success: true });
  });
});
