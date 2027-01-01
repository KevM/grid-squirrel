// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startOnboardingPoll } from './onboarding-poller';

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let stop: () => void;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function visibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

it('keeps a single request in flight and respects rate limits across tab changes', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ presentation: {}, onboarding: { status: 'finished' } }));
  vi.stubGlobal('fetch', fetch);
  stop = startOnboardingPoll({ siteId: 'home', surface: 'banner', onStep: vi.fn() });
  visibility('hidden');
  visibility('visible');
  await advance(100);
  expect(fetch).toHaveBeenCalledTimes(1);
  pending.resolve(Response.json({ presentation: {}, retryAfterSeconds: 8 }, { status: 529 }));
  await advance(1000);
  visibility('hidden');
  visibility('visible');
  await advance(6999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  visibility('hidden');
  visibility('visible');
  await advance(10000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([['settings', 250, 3000, 200], ['banner', 0, 4000, 150]] as const)(
  'keeps %s lease and active timing', async (surface, start, lease, active) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ presentation: {}, outcome: 'leased' }))
      .mockResolvedValueOnce(Response.json({ presentation: {}, onboarding: { status: 'active' } }))
      .mockResolvedValueOnce(Response.json({ presentation: {}, onboarding: null }));
    vi.stubGlobal('fetch', fetch);
    const onStep = vi.fn();
    stop = startOnboardingPoll({ siteId: 'home', surface, onStep });
    await advance(start);
    expect(onStep).toHaveBeenLastCalledWith(expect.anything(), lease);
    await advance(lease);
    expect(onStep).toHaveBeenLastCalledWith(expect.anything(), active);
    await advance(active);
    expect(onStep).toHaveBeenLastCalledWith(expect.anything(), null);
  },
);

it('ignores a response disposed during body decoding', async () => {
  const pending = Promise.withResolvers<unknown>();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200, json: () => pending.promise }));
  const onStep = vi.fn();
  stop = startOnboardingPoll({ siteId: 'home', surface: 'banner', onStep });
  await advance(0);
  stop();
  pending.resolve({ presentation: {}, outcome: 'leased' });
  await advance(5000);
  expect(onStep).not.toHaveBeenCalled();
});
