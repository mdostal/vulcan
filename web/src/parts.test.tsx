import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { WAITING_HOLD_MS, Waiting } from './parts';

describe('Waiting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows no bars for a load that ends before the hold', () => {
    const { container, unmount } = render(<Waiting testId="w">Loading…</Waiting>);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByTestId('w')).toHaveClass('sr');
    act(() => {
      vi.advanceTimersByTime(WAITING_HOLD_MS - 1);
    });
    expect(container.querySelector('svg')).toBeNull();
    unmount();
    act(() => {
      vi.runAllTimers();
    });
  });

  it('shows the bars once the load has run for 200 ms', () => {
    const { container } = render(<Waiting testId="w">Loading…</Waiting>);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('w')).not.toHaveClass('sr');
    expect(screen.getByTestId('w')).toHaveAttribute('data-shown', 'true');
  });

  it('gives screen readers the words from the start', () => {
    render(<Waiting>Loading status…</Waiting>);
    expect(screen.getByRole('status')).toHaveTextContent('Loading status…');
  });
});
