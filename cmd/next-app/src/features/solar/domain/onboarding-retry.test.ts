import { expect, it } from 'vitest';
import { incompleteSlice, onboardingWait } from './onboarding-retry';

const start = new Date(0);

it('waits immediately for a busy import lock and caps the delay at fifteen minutes', () => {
  expect(incompleteSlice(start, 1, 0)).toEqual({ reason: 'busy', until: new Date(30_000) });
  expect(incompleteSlice(start, 12, 0)?.until).toEqual(new Date(900_000));
});

it('allows two partial fills before starting an independent one-hour backoff', () => {
  expect(incompleteSlice(start, 1, 2)).toBeNull();
  expect(incompleteSlice(start, 2, 2)).toBeNull();
  expect(incompleteSlice(start, 3, 2)).toEqual({ reason: 'retrying', until: new Date(60_000) });
  expect(incompleteSlice(start, 4, 2)?.until).toEqual(new Date(120_000));
  expect(incompleteSlice(start, 20, 2)?.until).toEqual(new Date(3_600_000));
});

it('keeps the provider cutoff distinct from a later local retry and expires each on its boundary', () => {
  const provider = new Date(10_000);
  const site = { nextAttemptAt: new Date(30_000), waitReason: 'busy' } as const;
  expect(onboardingWait(site, provider, start)).toEqual({
    provider, waitingUntil: site.nextAttemptAt, teslaLimited: true,
  });
  expect(onboardingWait(site, provider, provider)).toEqual({
    provider: null, waitingUntil: site.nextAttemptAt, teslaLimited: false,
  });
  expect(onboardingWait(site, provider, site.nextAttemptAt).waitingUntil).toBeNull();
  expect(onboardingWait(site, new Date(60_000), start).waitingUntil).toEqual(new Date(60_000));
  expect(onboardingWait({ ...site, waitReason: 'tesla_limited' }, null, start).teslaLimited).toBe(true);
});
