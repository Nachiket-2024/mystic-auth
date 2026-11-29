import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, renderHook, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import DetailsDrawer from '@/ui/display/DetailsDrawer';
import CopyLinkButton from '@/ui/feedback/CopyLinkButton';
import { useScrollToHash } from '@/ui/hooks/useScrollToHash';
import { useCooldown } from '@/ui/hooks/useCooldown';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('shared ui edge cases', () => {
  it('leaves Ctrl+K and Cmd+K alone while a details drawer is open', () => {
    const onPrevious = vi.fn();
    render(<DetailsDrawer isOpen onClose={() => {}} title="Details" onPrevious={onPrevious} canGoPrevious>x</DetailsDrawer>);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(onPrevious).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'k' });
    expect(onPrevious).toHaveBeenCalledTimes(1);
  });

  it('does not crash on a malformed URL hash', () => {
    expect(() =>
      renderHook(() => useScrollToHash(), {
        wrapper: ({ children }) => <MemoryRouter initialEntries={['/x#%']}>{children}</MemoryRouter>,
      }),
    ).not.toThrow();
  });

  it('does not claim a link was copied when the clipboard refuses', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    const { container } = render(<CopyLinkButton buildParams={() => ({})} />);
    await act(async () => { fireEvent.click(screen.getByRole('button')); });
    expect(container.querySelector('.lucide-check')).toBeNull();
  });

  it('runs one countdown even if started twice', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useCooldown());
    act(() => result.current.startCooldown(10));
    act(() => result.current.startCooldown(10));
    act(() => { vi.advanceTimersByTime(3000); });
    expect(result.current.cooldown).toBe(7);
  });
});
