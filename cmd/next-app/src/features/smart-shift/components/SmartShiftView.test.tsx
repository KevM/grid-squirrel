// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_CHANGED_EVENT, type HistoryChangedDetail } from '@/features/site-state/history-events';
import type { DayRecordJson } from '@/lib/day-records';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import { smartShiftJobCookieName } from '@/features/smart-shift/domain/job-pick';
import { buildSmartShiftPresentation } from '@/features/smart-shift/presentation/build-presentation';
import type { SmartShiftViewModel } from '../view-model';
import {
  getSiteStore,
  resetSiteStoresForTests,
  type SiteStoreInitialData,
} from '@/features/site-state/site-store';
import {
  reconcileRefreshedSmartShift,
  resolveServerUpdate,
} from '../presentation/job-selection';
import { SmartShiftView } from './SmartShiftView';

const { routerRefreshMock } = vi.hoisted(() => ({
  routerRefreshMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: routerRefreshMock,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

function makeJob(id: string, name: string, isSelected: boolean, sortOrder: number): SiteLoadProfile {
  return {
    id,
    name,
    kind: 'appliance',
    energyKwh: 3,
    durationHours: 2,
    carSettings: null,
    size: 'medium',
    actionVerb: 'run',
    symbol: null,
    isSelected,
    isLastEv: false,
    sortOrder,
  };
}

function makeCarJob(id: string, name: string, isSelected: boolean, sortOrder: number): SiteLoadProfile {
  return {
    id,
    name,
    kind: 'car',
    energyKwh: 16,
    durationHours: 2,
    carSettings: {
      capacityKwh: 80,
      initialStateOfCharge: 40,
      targetStateOfCharge: 60,
      chargingLevel: 'level2',
    },
    size: null,
    actionVerb: 'charge',
    symbol: null,
    isSelected,
    isLastEv: true,
    sortOrder,
  };
}

function makeReadyModel(
  jobs: SiteLoadProfile[],
  selectedJobId: string,
  overrides: Partial<SmartShiftViewModel> = {},
): SmartShiftViewModel {
  const nowSec = Math.floor(Date.parse('2026-11-28T16:00:00Z') / 1000);
  const recEnd = nowSec + 2 * 3600;
  return {
    state: 'ready',
    site: { id: 's1', name: 'Home', timezone: 'UTC' },
    currencyCode: 'USD',
    nowSec,
    billingCycleEndSec: nowSec + 5 * 86400,
    balanceSourceTimeSec: nowSec,
    minorUnit: 0.01,
    jobs,
    selectedJobId,
    timing: {
      hasTariff: true,
      hasCycleData: true,
      activeIsCheapest: true,
      periods: [],
      pricingPeriods: [
        {
          name: 'OFF_PEAK',
          marginalCost: 0.15,
          basis: 'buyRate',
          cycleNetExportKwh: -10,
          isActive: true,
          nextStartPhrase: null,
          buyRate: 0.15,
          sellRate: 0.04,
        },
      ],
      tariffTimeline: [
        {
          start: nowSec - 3600,
          end: recEnd + 3600,
          periodKey: 'OFF_PEAK',
          name: 'OFF_PEAK',
          buyRate: 0.15,
          sellRate: 0.04,
        },
      ],
      nextStartPhraseByKey: {},
    },
    evaluations: jobs.map((job) => ({
      profileId: job.id,
      projection: 'flat',
      comparison: {
        costNow: 0.45,
        recommendedStart: nowSec,
        recommendedEnd: recEnd,
        recommendedCost: 0.45,
        savings: 0,
        bestAlternativeSavings: 0,
        estimatedSolarContribution: 0,
        horizonStart: nowSec,
        horizonEnd: nowSec + 86400,
        evaluatedStarts: [nowSec],
        assumptions: [],
        hasUnobservedBalance: false,
        periodSwitches: [],
        projectionEnd: recEnd,
        projectionEndsAtRateChange: false,
        safetyEnd: recEnd,
        usesHistory: false,
        lanes: [
          {
            periodKey: 'OFF_PEAK',
            startKwh: -10,
            recommended: [],
            startNow: [],
            projectedKwh: -10,
            projectedAfterRecommendedKwh: -13,
            projectedAfterStartNowKwh: -13,
          },
        ],
        safety: { kind: 'nowSafe' },
      },
      summary: {
        kind: 'nowBest',
        costNow: 0.45,
      },
    })),
    unavailableReason: null,
    usesSolar: false,
    solarAttribution: null,
    forecastStatus: 'none',
    forecastFetchedAtSec: null,
    energyDataThrough: '2026-11-28T16:00:00Z',
    calculatedAt: '2026-11-28T16:00:00Z',
    ...overrides,
  };
}

function dayRecord(day: string, fetchedAt: string): DayRecordJson {
  return {
    day,
    dayStart: `${day}T00:00:00.000Z`,
    status: 'open',
    final: false,
    fetchedAt,
    solarWh: [10],
    gridWh: [10],
    loadWh: [10],
  };
}

function storeInitial(overrides: Partial<SiteStoreInitialData> = {}): SiteStoreInitialData {
  return {
    site: { id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 1 },
    tariffs: [],
    priorCycle: null,
    today: dayRecord('2026-11-28', '2026-11-28T16:00:00Z'),
    todayEtag: '"t1"',
    yesterday: dayRecord('2026-11-27', '2026-11-28T00:10:00Z'),
    power: null,
    ...overrides,
  };
}

function setVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

describe('reconcileRefreshedSmartShift', () => {
  it('applies refreshed server model while preserving the user-selected job', () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const refreshedModel = makeReadyModel(jobs, 'j1');
    const serverPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const reconciled = reconcileRefreshedSmartShift({
      nextModel: refreshedModel,
      nextPresentation: serverPresentation,
      currentSelectedJobId: 'j2',
      currentChoice: 'recommended',
      previousModelState: 'ready',
    });

    expect(reconciled.model).toBe(refreshedModel);
    expect(reconciled.selectedJobId).toBe('j2');
    expect(reconciled.presentation?.kind).toBe('verdict');
    if (reconciled.presentation?.kind === 'verdict') {
      expect(reconciled.presentation.verdict.title.toLowerCase()).toContain('dryer');
    }
    expect(reconciled.selectedChoice).toBe('now');
  });

  it('transitions cleanly from an initially unavailable model to a refreshed ready model', () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const refreshedModel = makeReadyModel(jobs, 'j1');
    const serverPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const reconciled = reconcileRefreshedSmartShift({
      nextModel: refreshedModel,
      nextPresentation: serverPresentation,
      currentSelectedJobId: null,
      currentChoice: 'recommended',
      previousModelState: 'unavailable',
    });

    expect(reconciled.selectedJobId).toBe('j1');
    expect(reconciled.presentation?.kind).toBe('verdict');
  });
});

describe('resolveServerUpdate', () => {
  const jobs = [makeJob('car', 'Car', false, 0), makeJob('j2', 'Dryer', true, 1)];
  const model = makeReadyModel(jobs, 'car');
  const carPresentation = buildSmartShiftPresentation(model, { jobId: 'car' });

  it('keeps a job the user selected while the car edit was in flight', () => {
    const update = resolveServerUpdate(model, carPresentation, 'car', 'j2');
    expect(update.selectedJobId).toBe('j2');
    expect(update.presentation.kind).toBe('verdict');
    if (update.presentation.kind === 'verdict') {
      expect(update.presentation.verdict.title.toLowerCase()).toContain('dryer');
    }
  });

  it('uses the server presentation for the requested job when the selection did not change', () => {
    const update = resolveServerUpdate(model, carPresentation, 'car', 'car');
    expect(update.selectedJobId).toBe('car');
    expect(update.presentation).toBe(carPresentation);
  });

  it('falls back to the requested job when the current selection no longer exists', () => {
    expect(resolveServerUpdate(model, carPresentation, 'car', 'deleted').selectedJobId).toBe('car');
  });

  it("follows the server's selection when the requested job is gone", () => {
    const update = resolveServerUpdate(model, carPresentation, 'deleted', 'deleted');
    expect(update.selectedJobId).toBe('car');
    expect(update.presentation).toBe(carPresentation);
  });

  it('keeps a job picked while the requested job was being deleted', () => {
    const other = model.jobs.find(job => job.id !== 'car')!.id;
    expect(resolveServerUpdate(model, carPresentation, 'deleted', other).selectedJobId).toBe(other);
  });

  it("follows the server's selection when no job was requested", () => {
    expect(resolveServerUpdate(model, carPresentation, null, 'j2').selectedJobId).toBe('car');
  });
});

describe('SmartShiftView job pick', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    setVisibilityState('visible');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetSiteStoresForTests();
  });

  it('switching jobs sets the cookie and makes no request', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    getSiteStore('s1').hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={buildSmartShiftPresentation(initialModel, { jobId: 'j1' })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Dryer/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Dryer/i }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(document.cookie).toContain(`${smartShiftJobCookieName('s1')}=j2`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still fetches the new job when it has no cached evaluation', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const initialModel = makeReadyModel(jobs, 'j1', {
      evaluations: makeReadyModel(jobs, 'j1').evaluations.filter(e => e.profileId === 'j1'),
    });
    const refreshedModel = makeReadyModel(jobs, 'j2');
    const fetchMock = vi.fn(async () =>
      Response.json({
        model: refreshedModel,
        presentation: buildSmartShiftPresentation(refreshedModel, { jobId: 'j2' }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    getSiteStore('s1').hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={buildSmartShiftPresentation(initialModel, { jobId: 'j1' })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Dryer/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/smart-shift?jobId=j2',
        expect.objectContaining({ cache: 'no-store' }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/jobs'),
      expect.anything(),
    );
  });
});

describe('SmartShiftView job edits keep the job on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    setVisibilityState('visible');
    document.cookie = `${smartShiftJobCookieName('s1')}=; Max-Age=0; Path=/`;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetSiteStoresForTests();
  });

  /** A server with no cookie: answers the requested job when it exists, else the first job. */
  function stubServer(jobsAfterEdit: SiteLoadProfile[]) {
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/smart-shift')) {
        const requested = new URL(url, 'http://localhost').searchParams.get('jobId');
        const selected = jobsAfterEdit.find(j => j.id === requested)?.id ?? jobsAfterEdit[0].id;
        const model = makeReadyModel(jobsAfterEdit, selected);
        return Response.json({ model, presentation: buildSmartShiftPresentation(model, { jobId: selected }) });
      }
      void init;
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function renderOn(jobs: SiteLoadProfile[], selectedId: string) {
    const initialModel = makeReadyModel(jobs, selectedId);
    getSiteStore('s1').hydrate(storeInitial());
    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={buildSmartShiftPresentation(initialModel, { jobId: selectedId })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Manage Jobs' }));
  }

  function pressedText(): string {
    return Array.from(document.querySelectorAll('[aria-pressed="true"]'))
      .map(el => el.textContent ?? '')
      .join('|');
  }

  it('keeps the job on screen when reordering with no cookie', async () => {
    const j1 = makeJob('j1', 'Dishwasher', true, 0);
    const j2 = makeJob('j2', 'Dryer', false, 1);
    const fetchMock = stubServer([{ ...j2, sortOrder: 0 }, { ...j1, sortOrder: 1 }]);
    renderOn([j1, j2], 'j1');

    fireEvent.click(screen.getByRole('button', { name: 'Move Dishwasher down' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/smart-shift?jobId=j1',
        expect.objectContaining({ cache: 'no-store' }),
      );
    });
    await waitFor(() => expect(pressedText()).toContain('Dishwasher'));
    expect(pressedText()).not.toContain('Dryer');
  });

  it('keeps the job on screen when renaming with no cookie', async () => {
    const j1 = makeJob('j1', 'Dishwasher', true, 0);
    const j2 = makeJob('j2', 'Dryer', false, 1);
    const fetchMock = stubServer([j1, { ...j2, name: 'Tumble dryer' }]);
    renderOn([j1, j2], 'j2');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Tumble dryer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Job' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/smart-shift?jobId=j2',
        expect.objectContaining({ cache: 'no-store' }),
      );
    });
    await waitFor(() => expect(pressedText()).toContain('Tumble dryer'));
    expect(pressedText()).not.toContain('Dishwasher');
  });

  it('moves to the first job when the job on screen is deleted', async () => {
    const j1 = makeJob('j1', 'Dishwasher', true, 0);
    const j2 = makeJob('j2', 'Dryer', false, 1);
    stubServer([j2]);
    renderOn([j1, j2], 'j1');

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    await waitFor(() => expect(pressedText()).toContain('Dryer'));
    expect(pressedText()).not.toContain('Dishwasher');
  });
});

describe('SmartShiftView revalidation via SiteStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    setVisibilityState('visible');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetSiteStoresForTests();
  });

  it('does not refetch on baseline store hydration, then revalidates on todayEtag advance while preserving selected job', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const refreshedModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:10:00Z',
      calculatedAt: '2026-11-28T16:10:00Z',
    });
    const refreshedPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j2' });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/site/s1/jobs')) {
        return Response.json({ ok: true });
      }
      return Response.json({
        model: refreshedModel,
        presentation: refreshedPresentation,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Baseline hydration matching initialModel must not trigger a refetch.
    expect(fetchMock).not.toHaveBeenCalled();

    // User switches to Dryer locally.
    fireEvent.click(screen.getByRole('button', { name: /Dryer/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Dryer/i }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockClear();

    // SiteStore receives a newer todayEtag / fetchedAt.
    act(() => {
      store.hydrate(
        storeInitial({
          today: dayRecord('2026-11-28', '2026-11-28T16:10:00Z'),
          todayEtag: '"t2"',
        }),
      );
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/site/s1/smart-shift?jobId=j2',
      expect.objectContaining({ cache: 'no-store' }),
    );
    // Dryer remains selected and the refreshed timestamp is rendered in details.
    expect(screen.getByRole('button', { name: /Dryer/i }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /How this is worked out/i }));
    expect(screen.getByText(/Energy usage through/i).textContent).toContain('4:10 PM');
  });

  it('revalidates when HISTORY_CHANGED_EVENT fires for this site and deduplicates concurrent triggers', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const refreshedModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:15:00Z',
      calculatedAt: '2026-11-28T16:15:00Z',
    });
    const refreshedPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Event for a different site is ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 'other-site', changedDays: ['2026-11-25'] },
        }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Trigger via todayEtag advance and concurrent HISTORY_CHANGED_EVENTs (same state).
    act(() => {
      store.hydrate(
        storeInitial({
          today: dayRecord('2026-11-28', '2026-11-28T16:15:00Z'),
          todayEtag: '"t2"',
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-28'] },
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-25'] },
        }),
      );
    });

    // Only one in-flight request is sent while the first is pending.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFetch(
        Response.json({
          model: refreshedModel,
          presentation: refreshedPresentation,
        }),
      );
    });
    // The second HISTORY_CHANGED_EVENT arrived while the first request was in flight,
    // so exactly one trailing revalidation runs after the first completes.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('revalidates when stale (> 15 min) on visibility regain', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T16:00:00Z'));

    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const refreshedModel = makeReadyModel(jobs, 'j1', {
      calculatedAt: '2026-11-28T16:16:00Z',
    });
    const refreshedPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const fetchMock = vi.fn(async () =>
      Response.json({
        model: refreshedModel,
        presentation: refreshedPresentation,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    expect(fetchMock).not.toHaveBeenCalled();

    // Tab hides, 16 minutes pass, tab becomes visible again.
    act(() => {
      setVisibilityState('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(16 * 60 * 1000);
      setVisibilityState('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/site/s1/smart-shift?jobId=j1',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('skips revalidation while car-edit debounce or mutation is active and retries once idle', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T16:00:00Z'));

    const jobs = [makeCarJob('car', 'Model 3', true, 0)];
    const initialModel = makeReadyModel(jobs, 'car');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'car' });

    const updatedCarModel = makeReadyModel(jobs, 'car', {
      calculatedAt: '2026-11-28T16:00:01Z',
    });
    const updatedCarPresentation = buildSmartShiftPresentation(updatedCarModel, { jobId: 'car' });

    const revalidatedModel = makeReadyModel(jobs, 'car', {
      energyDataThrough: '2026-11-28T16:05:00Z',
      calculatedAt: '2026-11-28T16:05:00Z',
    });
    const revalidatedPresentation = buildSmartShiftPresentation(revalidatedModel, { jobId: 'car' });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH' && url.includes('includeSmartShift=1')) {
        return Response.json({
          model: updatedCarModel,
          presentation: updatedCarPresentation,
        });
      }
      return Response.json({
        model: revalidatedModel,
        presentation: revalidatedPresentation,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Start a car quick-edit (enters 220ms debounce and sets isUpdating=true).
    fireEvent.click(screen.getByRole('button', { name: 'Increase target charge by 5%' }));

    // Trigger revalidation while car-edit debounce is pending: must be skipped.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-27'] },
        }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Advance past 220ms debounce and flush async PATCH + idle retry GET.
    await act(async () => {
      vi.advanceTimersByTime(250);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toContain('/api/site/s1/jobs/car?includeSmartShift=1');
    expect(urls).toContain('/api/site/s1/smart-shift?jobId=car');
  });

  it('cancels and ignores an in-flight revalidation response when a car edit begins', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T16:00:00Z'));

    const jobs = [makeCarJob('car', 'Model 3', true, 0)];
    const initialModel = makeReadyModel(jobs, 'car');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'car' });

    const staleRevalModel = makeReadyModel(jobs, 'car', {
      energyDataThrough: '2026-11-28T15:00:00Z',
    });
    const staleRevalPresentation = buildSmartShiftPresentation(staleRevalModel, { jobId: 'car' });

    const editedJobs = [
      {
        ...jobs[0],
        carSettings: { ...jobs[0].carSettings!, targetStateOfCharge: 65 },
        energyKwh: 20,
      },
    ];
    const editedModel = makeReadyModel(editedJobs, 'car', {
      energyDataThrough: '2026-11-28T16:05:00Z',
      calculatedAt: '2026-11-28T16:05:00Z',
    });
    const editedPresentation = buildSmartShiftPresentation(editedModel, { jobId: 'car' });

    let resolveReval!: (res: Response) => void;
    let revalSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/site/s1/smart-shift')) {
        revalSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          resolveReval = resolve;
        });
      }
      return Response.json({ model: editedModel, presentation: editedPresentation });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Start background revalidation.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-27'] },
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(revalSignal?.aborted).toBe(false);

    // User starts a car edit while revalidation is still in flight -> aborts revalidation.
    fireEvent.click(screen.getByRole('button', { name: 'Increase target charge by 5%' }));
    expect(revalSignal?.aborted).toBe(true);

    // Finish the car edit.
    await act(async () => {
      vi.advanceTimersByTime(250);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Even if the stale revalidation promise resolves late, it must not overwrite the edited model.
    await act(async () => {
      resolveReval(
        Response.json({
          model: staleRevalModel,
          presentation: staleRevalPresentation,
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: /Model 3/i }).textContent).toContain('20 kWh');
  });

  it('calls router.refresh() at most once on 401', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-27'] },
        }),
      );
    });

    await waitFor(() => {
      expect(routerRefreshMock).toHaveBeenCalledTimes(1);
    });

    // Further triggers must not call router.refresh() or refetch after 401.
    act(() => {
      store.hydrate(
        storeInitial({
          today: dayRecord('2026-11-28', '2026-11-28T16:10:00Z'),
          todayEtag: '"t2"',
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-26'] },
        }),
      );
    });

    expect(routerRefreshMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('queues one trailing revalidation when HISTORY_CHANGED_EVENT arrives during an in-flight refresh', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const firstModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:15:00Z',
      calculatedAt: '2026-11-28T16:15:00Z',
    });
    const firstPresentation = buildSmartShiftPresentation(firstModel, { jobId: 'j1' });

    const trailingModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:20:00Z',
      calculatedAt: '2026-11-28T16:20:00Z',
    });
    const trailingPresentation = buildSmartShiftPresentation(trailingModel, { jobId: 'j1' });

    const resolvers: Array<(res: Response) => void> = [];
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Kick off first revalidation from a history fill slice.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-24'] },
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Two more past-day fill slices land while the first GET is still in flight.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-25'] },
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-26'] },
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Resolving the first request schedules exactly one trailing revalidation.
    await act(async () => {
      resolvers[0](
        Response.json({
          model: firstModel,
          presentation: firstPresentation,
        }),
      );
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    // Resolving the trailing request settles with no further fetches.
    await act(async () => {
      resolvers[1](
        Response.json({
          model: trailingModel,
          presentation: trailingPresentation,
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  function pendingForecast() {
    return {
      siteId: 's1',
      timeZone: 'UTC',
      currencyCode: 'USD',
      hasCalendars: true,
      subscriptions: [],
      lastSyncedAt: '2026-11-28T10:00:00Z',
      syncStatus: 'ok',
      detectedCharge: null,
      vehicles: [
        {
          vehicleJobId: 'car-1',
          vehicleName: 'EV',
          capacityKwh: 80,
          targetStateOfCharge: 80,
          comfortFloorPct: 20,
          estimatedSoc: { socPct: 50, confidence: 'estimated' as const, source: 'manual' as const, recordedAt: '2026-11-28T10:00:00Z' },
          status: 'no_driving' as const,
          mode: null,
          avoidedChargeNote: null,
          total10DayWallKwh: 0,
          coveredDays: 10,
          dailyTotals: [],
          charge1: null,
          charge2: null,
        },
      ],
      billSummary: {
        hasPlannedCharges: false,
        totalPlannedWallKwh: 0,
        totalEstimatedCost: 0,
        totalExportCushionKwh: 0,
        totalGridKwh: 0,
        currencyCode: 'USD',
      },
      generatedAt: '2026-11-28T16:00:00Z',
      syncPending: true,
    };
  }

  it('confirms and clears the estimate on the selected second car', async () => {
    const cars = [makeCarJob('first', 'First', false, 0), makeCarJob('car-1', 'Second', true, 1)];
    const forecast = { ...pendingForecast(), syncPending: false };
    const model = makeReadyModel(cars, 'car-1');
    const writes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH') {
        writes.push(url);
        cars[1] = { ...cars[1], carSettings: JSON.parse(String(init.body)).carSettings };
        return Response.json({});
      }
      if (url.endsWith('/trips')) return Response.json({ trips: [] });
      if (url.includes('/forecast')) return Response.json({ forecast });
      const updated = makeReadyModel([...cars], 'car-1');
      return Response.json({ model: updated, presentation: buildSmartShiftPresentation(updated) });
    }));
    render(<SmartShiftView siteId="s1" initialModel={model}
      initialPresentation={buildSmartShiftPresentation(model)} initialEvForecast={forecast} />);
    fireEvent.click(screen.getByRole('button', { name: /3.3 mi/ }));
    fireEvent.click(screen.getByRole('button', { name: /Crossover/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Job' }));
    await waitFor(() => expect(screen.queryByLabelText('Driving efficiency') === null).toBe(true));
    expect(screen.queryByText(/We estimate driving efficiency/) === null).toBe(true);
    expect(cars[1].carSettings?.efficiencyMiPerKwh).toBe(3.3);
    fireEvent.click(screen.getByRole('button', { name: 'Manage Jobs' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText('Driving efficiency'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Job' }));
    await waitFor(() => expect(screen.queryByText(/We estimate driving efficiency/) !== null).toBe(true));
    expect(cars[1].carSettings?.efficiencyMiPerKwh).toBeNull();
    expect(writes).toEqual(['/api/site/s1/jobs/car-1', '/api/site/s1/jobs/car-1']);
  });

  it.each([true, false])('keeps the stale-trip warning and correct charge after confirmation (claimed %s)', async claimed => {
    const car = makeCarJob('car-1', 'EV', true, 0);
    const model = makeReadyModel([car], car.id);
    const confirmed = { ...car, carSettings: { ...car.carSettings!, initialStateOfCharge: 55 } };
    const forecast = pendingForecast();
    const candidate = { vehicleJobId: car.id, vehicleName: car.name, estimatedSocPct: 55 };
    const detectedCharge = { ...candidate, addedWallKwh: 14, chargeEndedAt: forecast.generatedAt, candidates: [candidate] };
    let finishRead!: (response: Response) => void;
    let finishWrite!: (response: Response) => void;
    const read = new Promise<Response>(resolve => { finishRead = resolve; });
    const write = new Promise<Response>(resolve => { finishWrite = resolve; });
    let rechecks = 0;
    let sentCharge: number | undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') sentCharge = JSON.parse(String(init.body)).quickEditCarCharge.current;
      const url = String(input);
      if (url.endsWith('/trips')) return Response.json({ trips: [] });
      if (url.endsWith('/soc')) return write;
      if (url.endsWith('/forecast')) return read;
      if (url.endsWith('/forecast?sync=0')) rechecks++;
      return new Response(null, { status: 503 });
    }));
    render(<SmartShiftView siteId="s1" initialModel={model} initialPresentation={buildSmartShiftPresentation(model)}
      initialEvForecast={{ ...forecast, detectedCharge }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Update to 55%' }));
    const settled = { ...forecast, syncPending: false };
    await act(async () => finishRead(Response.json({ forecast: { ...settled, hasStaleTripEstimates: true } })));
    expect(screen.getByText(/Trip estimates need an update/)).toBeTruthy();
    const vehicle = settled.vehicles[0];
    const saved = { ...settled, vehicles: [{ ...vehicle, estimatedSoc: { ...vehicle.estimatedSoc, socPct: 55 } }] };
    const response = claimed
      ? { snapshot: { vehicleJobId: car.id, socPct: 55 }, jobs: [confirmed], forecast: saved }
      : { snapshot: null, jobs: [car], forecast: settled };
    await act(async () => finishWrite(Response.json(response)));
    expect(rechecks).toBe(1);
    expect(Boolean(screen.queryByText(/Charge saved/))).toBe(claimed);
    expect((screen.getByLabelText('Current charge percentage') as HTMLInputElement).value).toBe(claimed ? '55' : '50');
    expect(screen.getByText(/Trip estimates need an update/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Manage Jobs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Charge now (%)') as HTMLInputElement).value).toBe(claimed ? '55' : '40');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase current charge by 5%' }));
    await waitFor(() => expect(sentCharge).toBe(claimed ? 60 : 55));
  });

  it.each([
    ['Refresh Trips', false, false],
    ['Dismiss', false, false],
    ['Refresh Trips', true, false],
    ['Dismiss', false, true],
    ['Dismiss', false, 'late'],
    ['Refresh Trips', false, 'late'],
    ['Dismiss', false, 'failed'],
    ['Refresh Trips', false, 'failed'],
  ] as const)('rechecks after %s overlaps stale distances (pending %s, still stale %s)', async (action, pending, stale) => {
    const car = makeCarJob('car-1', 'EV', true, 0);
    const model = makeReadyModel([car], car.id);
    const forecast = pendingForecast();
    const settled = { ...forecast, syncPending: false, hasStaleTripEstimates: false };
    const candidate = { vehicleJobId: car.id, vehicleName: car.name, estimatedSocPct: 55 };
    const detectedCharge = { ...candidate, addedWallKwh: 14, chargeEndedAt: forecast.generatedAt, candidates: [candidate] };
    let finishRead!: (response: Response) => void;
    let finishWrite!: (response: Response) => void;
    let finishCheck!: (response: Response) => void;
    const read = new Promise<Response>(resolve => { finishRead = resolve; });
    const write = new Promise<Response>(resolve => { finishWrite = resolve; });
    const check = new Promise<Response>(resolve => { finishCheck = resolve; });
    let rechecks = 0;
    let firstRead = true;
    const retries: Array<(response: Response) => void> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/trips')) return Response.json({ trips: [] });
      if (url.endsWith('/forecast')) return rechecks || stale === 'late' && !firstRead ? new Promise<Response>(resolve => retries.push(resolve)) : read;
      if (url.endsWith('/forecast?sync=0')) {
        rechecks++;
        return check;
      }
      return write;
    }));
    render(<SmartShiftView siteId="s1" initialModel={model} initialPresentation={buildSmartShiftPresentation(model)}
      initialEvForecast={{ ...forecast, detectedCharge }} />);
    fireEvent.click(screen.getByRole('button', { name: action }));
    await act(async () => finishRead(Response.json({ forecast: { ...forecast, syncPending: pending, hasStaleTripEstimates: true } })));
    if (stale === 'late') {
      firstRead = false;
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await act(async () => retries[0](Response.json({ forecast: settled })));
      expect(screen.queryByText(/Trip estimates need an update/)).toBeNull();
      await act(async () => finishWrite(Response.json({ forecast: { ...settled, detectedCharge } })));
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
      expect(rechecks).toBe(1);
      await act(async () => finishCheck(Response.json({ forecast: settled })));
      return;
    }
    await act(async () => finishWrite(Response.json({ forecast: settled })));
    expect(screen.getByText(/Trip estimates need an update/)).toBeTruthy();
    expect(rechecks).toBe(1);
    if (stale === 'failed') {
      await act(async () => finishCheck(new Response(null, { status: 503 })));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      const checking = screen.getByRole('button', { name: 'Checking…' });
      expect(checking.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(checking);
      expect(retries).toHaveLength(1);
      await act(async () => retries[0](Response.json({ forecast: { ...settled, hasStaleTripEstimates: true } })));
      expect(screen.getByText(/still unavailable/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await act(async () => retries[1](new Response(null, { status: 503 })));
      expect(screen.getByText(/Could not check for updates/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await act(async () => retries[2](Response.json({ forecast: settled })));
      expect(screen.queryByText(/Trip estimates need an update/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Refresh Trips' })).toBeTruthy();
      return;
    }
    await act(async () => finishCheck(Response.json({ forecast: { ...settled, hasStaleTripEstimates: stale } })));
    expect(Boolean(screen.queryByText(/Trip estimates need an update/))).toBe(stale);
    expect(rechecks).toBe(1);
  });

  it.each(['delayed', 'failed'])('preserves a confirmed charge across a %s pricing refresh', async outcome => {
    const car = makeCarJob('car-1', 'EV', true, 0);
    const model = makeReadyModel([car], car.id);
    const confirmed = { ...car, carSettings: { ...car.carSettings!, initialStateOfCharge: 55 } };
    const updated = makeReadyModel([confirmed], car.id);
    const forecast = { ...pendingForecast(), syncPending: false };
    const candidate = { vehicleJobId: car.id, vehicleName: car.name, estimatedSocPct: 55 };
    const detectedCharge = { ...candidate, addedWallKwh: 14, chargeEndedAt: forecast.generatedAt, candidates: [candidate] };
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>(resolve => { finish = resolve; });
    let savedCharge: number | undefined;
    let refreshing = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/trips')) return Response.json({ trips: [] });
      if (url.endsWith('/soc')) return Response.json({ snapshot: { vehicleJobId: car.id, socPct: 55 }, jobs: [confirmed], forecast });
      if (url.includes('/forecast')) return Response.json({ forecast });
      if (init?.method === 'PATCH') {
        savedCharge = JSON.parse(String(init.body)).carSettings.initialStateOfCharge;
        return Response.json({});
      }
      if (!refreshing) {
        refreshing = true;
        return waiting;
      }
      const saved = makeReadyModel([{
        ...confirmed, carSettings: { ...confirmed.carSettings, efficiencyMiPerKwh: 3.3 },
      }], car.id);
      return Response.json({ model: saved, presentation: buildSmartShiftPresentation(saved) });
    }));
    render(<SmartShiftView siteId="s1" initialModel={model} initialPresentation={buildSmartShiftPresentation(model)}
      initialEvForecast={{ ...forecast, detectedCharge }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Update to 55%' }));
    await waitFor(() => expect(refreshing).toBe(true));
    if (outcome === 'failed') await act(async () => finish(new Response(null, { status: 503 })));
    fireEvent.click(screen.getByRole('button', { name: /3.3 mi/ }));
    expect((screen.getByLabelText('Charge now (%)') as HTMLInputElement).value).toBe('55');
    fireEvent.click(screen.getByRole('button', { name: /Crossover/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Job' }));
    await waitFor(() => expect(savedCharge).toBe(55));
    await waitFor(() => expect(screen.queryByLabelText('Driving efficiency') === null).toBe(true));
    if (outcome === 'delayed') {
      await act(async () => finish(Response.json({ model: updated, presentation: buildSmartShiftPresentation(updated) })));
    }
    expect(screen.queryByText(/We estimate driving efficiency/) === null).toBe(true);
  });

  it('waits for the current car charge before opening the efficiency editor', async () => {
    const car = makeCarJob('car-1', 'EV', true, 0);
    const model = makeReadyModel([car], car.id);
    const forecast = { ...pendingForecast(), syncPending: false };
    const updated = makeReadyModel([{ ...car, carSettings: { ...car.carSettings!, targetStateOfCharge: 65 } }], car.id);
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') return pending;
      return Response.json(String(input).endsWith('/trips') ? { trips: [] } : { forecast });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<SmartShiftView siteId="s1" initialModel={model}
      initialPresentation={buildSmartShiftPresentation(model)} initialEvForecast={forecast} />);
    fireEvent.click(screen.getByRole('button', { name: 'Increase target charge by 5%' }));
    const prompt = screen.getByRole('button', { name: /3.3 mi/ });
    fireEvent.click(prompt);
    expect(screen.queryByLabelText('Driving efficiency') === null).toBe(true);
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    expect(prompt.getAttribute('aria-disabled')).toBe('true');
    await act(async () => finish(Response.json({ model: updated, presentation: buildSmartShiftPresentation(updated) })));
    fireEvent.click(prompt);
    expect((screen.getByLabelText('Target charge (%)') as HTMLInputElement).value).toBe('65');
  });

  it('keeps the current home when a deferred calendar response belongs to another site', async () => {
    const car = makeCarJob('car-1', 'EV', true, 0);
    const model = makeReadyModel([car], car.id);
    const forecast = pendingForecast();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/forecast') ? pending : Response.json({ trips: [] })));
    render(<SmartShiftView siteId="s1" initialModel={model} initialPresentation={buildSmartShiftPresentation(model)}
      initialEvForecast={forecast} />);
    await act(async () => finish(Response.json({
      forecast: { ...forecast, siteId: 'other', syncPending: false, hasStaleTripEstimates: true },
    })));
    expect(screen.getByText(/No planned drives found/i)).toBeTruthy();
    expect(screen.queryByText(/Trip estimates need an update/)).toBeNull();
  });

  it('refetches the EV forecast in place when SSR deferred a stale calendar sync (syncPending)', async () => {
    const car = makeCarJob('car-1', 'EV', true, 0);
    const model = makeReadyModel([car], 'car-1');
    const presentation = buildSmartShiftPresentation(model);
    const staleForecast = pendingForecast();
    const refreshedForecast = {
      ...staleForecast,
      lastSyncedAt: '2026-11-28T16:00:05Z',
      generatedAt: '2026-11-28T16:00:05Z',
      syncPending: undefined,
      vehicles: [
        {
          ...staleForecast.vehicles[0],
          status: 'covered' as const,
          total10DayWallKwh: 24,
        },
      ],
    };

    const fetchMock = vi.fn(async (url: string) => Response.json(
      url.endsWith('/trips') ? { trips: [] } : { forecast: refreshedForecast },
    ));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={model}
        initialPresentation={presentation}
        initialEvForecast={staleForecast}
      />,
    );

    expect(screen.getByText(/No planned drives found/i)).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/ev-calendar/forecast',
        expect.objectContaining({ cache: 'no-store' }),
      );
      expect(screen.getByText(/Enough charge for the next 10 days/i)).toBeTruthy();
    });
    // Trips reload independently. Clearing syncPending must stop forecast polling.
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/forecast')).length).toBe(1);
  });
});
