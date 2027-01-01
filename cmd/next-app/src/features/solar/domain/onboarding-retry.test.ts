import { expect, it } from 'vitest';
import { incompleteSlice } from './onboarding-retry';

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
