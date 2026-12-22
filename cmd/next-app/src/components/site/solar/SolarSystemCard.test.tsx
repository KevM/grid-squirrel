// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SolarSystemCard } from './SolarSystemCard';

function snapshot(hasLocation: boolean, downloadedDays: number) {
  return {
    onboarding: { status: 'active' },
    solarLayout: hasLocation ? { latitude: 42, longitude: -87 } : { latitude: null, longitude: null },
    presentation: { hasLocation, downloadedDays, days: [], isOnboardingActive: true, checkedDays: downloadedDays },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['request', 200],
  ['body', 200],
  ['rate limit', 5000],
] as const)('keeps a cleared location across a stale step (%s)', async (phase, delay) => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  const stale = phase === 'rate limit'
    ? { ...snapshot(true, 16), outcome: 'rate_limited', retryAfterSeconds: 5 }
    : { ...snapshot(true, 16), onboarding: { status: 'finished' } };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(snapshot(true, 15)))
    .mockReturnValueOnce(phase === 'request' ? pending.promise : Promise.resolve({
      status: 200, json: () => pending.promise.then(response => response.json()),
    }))
    .mockResolvedValueOnce(Response.json(snapshot(false, 16)))
    .mockResolvedValueOnce(Response.json(snapshot(false, 17)));
  vi.stubGlobal('fetch', request);
  const card = render(<SolarSystemCard siteId="home" />);
  const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await advance(0);
  await advance(250);
  expect(request).toHaveBeenLastCalledWith('/api/site/home/onboarding/step', expect.anything());
  fireEvent.click(card.getByRole('button', { name: 'Clear Location' }));
  await advance(0);
  expect(request).toHaveBeenLastCalledWith('/api/site/home/solar-layout/location', expect.objectContaining({ method: 'DELETE' }));
  expect(card.queryByText(/Saved coordinates/)).toBeNull();

  pending.resolve(Response.json(stale));
  await advance(0);
  expect(card.queryByText(/Saved coordinates/)).toBeNull();
  expect(card.queryByRole('button', { name: 'Clear Location' })).toBeNull();
  await advance(delay - 1);
  expect(request).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(card.getByText('17 days of history loaded')).toBeTruthy();
});

it('prevents overlapping edits during a clear and unlocks them after a failed delete', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  const saved = snapshot(true, 15);
  saved.onboarding.status = 'finished';
  saved.presentation.isOnboardingActive = false;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(saved)).mockReturnValueOnce(pending.promise));
  const card = render(<SolarSystemCard siteId="home" />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const restart = card.getByRole('button', { name: 'Check History Again' });
  const manual = card.getByRole('button', { name: 'Enter System Manually' });
  fireEvent.click(card.getByRole('button', { name: 'Clear Location' }));
  expect(restart.getAttribute('aria-disabled')).toBe('true');
  expect(manual.getAttribute('aria-disabled')).toBe('true');
  pending.resolve(Response.json({}, { status: 500 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(card.getByText(/Saved coordinates/)).toBeTruthy();
  expect(restart.getAttribute('aria-disabled')).toBeNull();
  expect(manual.getAttribute('aria-disabled')).toBeNull();
});
