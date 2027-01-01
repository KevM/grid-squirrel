// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SolarAnalysisSnapshot } from '../contracts/solar-analysis-contract';
import { SNAPSHOT_RECHECK_MS, SolarAnalysisPanels } from './SolarAnalysisPanels';

const finishedAt = '2026-12-12T12:00:00.000Z';

function snapshotAt(computedAt: string): Response {
  const snapshot = {
    computedAt, currency: 'USD', savingsUnavailable: 'no_history', savings: undefined,
  } as unknown as SolarAnalysisSnapshot;
  return new Response(JSON.stringify({ snapshot }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

async function flush(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

describe('SolarAnalysisPanels after the full history finishes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T12:01:00.000Z'));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('explains the detected layout without asking for setup again or hiding the analysis', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ snapshot: {
      computedAt: finishedAt, currency: 'USD', savingsUnavailable: 'no_history',
      solarHealth: {
        source: 'detected',
        findings: [{ id: 'shade', title: 'Autumn shading', detail: 'Lower output in autumn.', meetsMinimumEvidence: true }],
        trend: { years: [{ year: 2026, factor: 1, clearDays: 18 }] },
      },
    } })));
    const panel = render(<SolarAnalysisPanels siteId="site-1" timeZone="UTC" surface="solar" />);
    await flush();

    expect(panel.getByText(/your detected panel layout/i)).toBeTruthy();
    expect(panel.getByText(/manually entered layout/i)).toBeTruthy();
    expect(panel.queryByText(/add your panel layout/i)).toBeNull();
    expect(panel.getByText('Autumn shading')).toBeTruthy();
    expect(panel.getByText(/18 clear days/)).toBeTruthy();
  });

  it('re-reads the results until they are newer than the finish', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(snapshotAt('2026-12-12T11:00:00.000Z'))
      .mockResolvedValueOnce(snapshotAt('2026-12-12T11:00:00.000Z'))
      .mockResolvedValueOnce(snapshotAt('2026-12-12T12:02:00.000Z'));
    vi.stubGlobal('fetch', fetchMock);
    render(<SolarAnalysisPanels siteId="site-1" timeZone="UTC" surface="bill" freshAfter={finishedAt} />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(SNAPSHOT_RECHECK_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(SNAPSHOT_RECHECK_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Newer than the finish: no more reads.
    await act(async () => { await vi.advanceTimersByTimeAsync(SNAPSHOT_RECHECK_MS * 3); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('starts re-reading when the finish arrives after the first read', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(snapshotAt('2026-12-12T11:00:00.000Z'))
      .mockResolvedValueOnce(snapshotAt('2026-12-12T12:02:00.000Z'));
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<SolarAnalysisPanels siteId="site-1" timeZone="UTC" surface="solar" />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(SNAPSHOT_RECHECK_MS * 2); });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(<SolarAnalysisPanels siteId="site-1" timeZone="UTC" surface="solar" freshAfter={finishedAt} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(SNAPSHOT_RECHECK_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after a bounded number of re-reads', async () => {
    const fetchMock = vi.fn(async () => snapshotAt('2026-12-12T11:00:00.000Z'));
    vi.stubGlobal('fetch', fetchMock);
    render(<SolarAnalysisPanels siteId="site-1" timeZone="UTC" surface="bill" freshAfter={finishedAt} />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(SNAPSHOT_RECHECK_MS * 100); });
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(31);
  });
});
