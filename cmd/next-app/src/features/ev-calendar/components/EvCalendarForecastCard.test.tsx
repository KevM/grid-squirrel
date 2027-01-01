// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EvCalendarForecastDTO } from '../contracts/forecast';
import { BillPlannedEvCallout } from '@/features/estimated-bill/components/BillPlannedEvCallout';
import { ManageJobsDialog } from '@/features/smart-shift/components/ManageJobsDialog';
import { EvCalendarForecastCard } from './EvCalendarForecastCard';

vi.mock('./EvTripsMapKitView', () => ({
    EvTripsMapKitView: ({ stops }: { stops: { title: string }[] }) => <div>{stops.map(stop => stop.title).join(',')}</div>,
}));

function makeForecast(overrides: Partial<EvCalendarForecastDTO> = {}): EvCalendarForecastDTO {
    return {
        siteId: 's1',
        timeZone: 'America/Los_Angeles',
        currencyCode: 'USD',
        hasCalendars: true,
        subscriptions: [{
            id: 'sub-1',
            siteId: 's1',
            label: 'Family',
            urlHost: 'calendar.example.com',
            taggedOnly: false,
            maxRoundTripMiles: 300,
            lastFetchedAt: '2026-12-07T18:00:00Z',
            lastParsedAt: '2026-12-07T18:00:00Z',
            lastStatus: 'ok',
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-07T18:00:00Z',
        }],
        lastSyncedAt: '2026-12-07T18:00:00Z',
        syncStatus: 'ok',
        detectedCharge: {
            vehicleJobId: 'car-1',
            vehicleName: 'Ioniq 5',
            addedWallKwh: 34,
            estimatedSocPct: 80,
            chargeEndedAt: '2026-12-07T15:00:00Z',
            candidates: [{ vehicleJobId: 'car-1', vehicleName: 'Ioniq 5', estimatedSocPct: 80 }],
        },
        vehicles: [{
            vehicleJobId: 'car-1',
            vehicleName: 'Ioniq 5',
            capacityKwh: 77,
            targetStateOfCharge: 80,
            comfortFloorPct: 20,
            estimatedSoc: {
                socPct: 45,
                source: 'estimated_drift',
                confidence: 'estimated',
                recordedAt: '2026-12-07T14:00:00Z',
            },
            status: 'planned',
            mode: 'two_charges',
            avoidedChargeNote: null,
            total10DayWallKwh: 50,
            coveredDays: 1,
            dailyTotals: [{ date: '2026-12-08', totalWallKwh: 22, tripCount: 1 }],
            charge1: {
                startAt: '2026-12-08T04:00:00Z',
                endAt: '2026-12-08T06:30:00Z',
                deadlineAt: '2026-12-08T17:00:00Z',
                wallKwh: 22,
                fromSocPct: 45,
                toSocPct: 80,
                periodName: 'Off-Peak',
                estimatedCost: 3.3,
                baselineCost: 5.7,
                estimatedSavings: 2.4,
                usesExportCushion: false,
                exportCushionKwh: 0,
                gridKwh: 22,
                coveredThroughDate: '2026-12-09',
            },
            charge2: {
                startAt: '2026-12-10T04:00:00Z',
                endAt: '2026-12-10T07:00:00Z',
                deadlineAt: '2026-12-10T17:00:00Z',
                wallKwh: 28,
                fromSocPct: 30,
                toSocPct: 80,
                periodName: 'Off-Peak',
                estimatedCost: 4.2,
                baselineCost: 6.1,
                estimatedSavings: 1.9,
                usesExportCushion: false,
                exportCushionKwh: 0,
                gridKwh: 28,
                coveredThroughDate: '2026-12-12',
            },
        }],
        billSummary: {
            hasPlannedCharges: true,
            totalPlannedWallKwh: 50,
            totalEstimatedCost: 7.5,
            totalExportCushionKwh: 0,
            totalGridKwh: 50,
            currencyCode: 'USD',
        },
        generatedAt: '2026-12-07T18:00:00Z',
        ...overrides,
    };
}

describe('EvCalendarForecastCard and BillPlannedEvCallout', () => {
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
    });

    it('explains the home forecast only for adjusted estimates', () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ trips: [] }))));
        const forecast = makeForecast();
        forecast.vehicles[0].temperatureAdjusted = true;
        render(<EvCalendarForecastCard siteId="s1" selectedJobId="car-1" forecast={forecast}
            onEditEfficiency={vi.fn()} onForecastUpdated={vi.fn()} />);
        expect(screen.getByText(/forecast temperature at home/)).toBeTruthy();
    });

    it('withholds stale household guidance and bill totals until a fresh forecast arrives', () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ trips: [] })));
        vi.stubGlobal('fetch', fetchMock);
        const cards = (forecast: EvCalendarForecastDTO) => <>
            <EvCalendarForecastCard siteId="s1" selectedJobId="car-1" forecast={forecast}
                onEditEfficiency={vi.fn()} onForecastUpdated={vi.fn()} />
            <BillPlannedEvCallout siteId="s1" forecast={forecast} />
        </>;
        const view = render(cards(makeForecast({ hasStaleTripEstimates: true })));
        expect(screen.getByText(/Trip estimates need an update/)).toBeTruthy();
        expect(screen.queryByText(/Charge about 22 kWh/)).toBeNull();
        expect(screen.queryByText('Planned EV Charging')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        view.rerender(cards(makeForecast({ hasStaleTripEstimates: false })));
        expect(screen.getAllByText(/Charge about 22 kWh/)).toHaveLength(2);
        expect(screen.getByText('Planned EV Charging')).toBeTruthy();
    });

    it('renders Next-2-Charges summary and 1-tap charge confirmation', async () => {
        const forecast = makeForecast();
        const updatedForecast = makeForecast({ detectedCharge: null });
        const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(
            url.endsWith('/trips') ? { trips: [] } : { snapshot: { vehicleJobId: 'car-1', socPct: 80 }, forecast: updatedForecast, jobs: [] },
        )));
        vi.stubGlobal('fetch', fetchMock);
        const onUpdated = vi.fn();

        render(
            <EvCalendarForecastCard onEditEfficiency={vi.fn()}
                siteId="s1"
                selectedJobId="car-1"
                forecast={forecast}
                onForecastUpdated={onUpdated}
            />,
        );

        expect(screen.getByText(/Detected an estimated 34 kWh charge/)).toBeTruthy();
        expect(screen.getByRole('button', { name: /3.3 mi/ })).toBeTruthy();
        expect(screen.getByText(/Charge about 22 kWh/)).toBeTruthy();
        expect(screen.getByText(/Next charge planned/)).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Update to 80%' }));
        await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updatedForecast, [], 'car-1'));
    });

    it('shows the calendar assignment prompt even when tagged trips exist', () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ trips: [] }))));
        const calendarSummary = '1 upcoming trip. Choose a default car for untagged events.';
        render(
            <EvCalendarForecastCard onEditEfficiency={vi.fn()} siteId="s1" selectedJobId="car-1"
                forecast={makeForecast({ calendarSummary })} onForecastUpdated={vi.fn()} />,
        );
        expect(screen.getByText(calendarSummary).getAttribute('role')).toBe('status');
    });

    it('opens the selected car editor without a plan and hides the estimate for an explicit 3.3', async () => {
        const edit = vi.fn();
        const props = { siteId: 's1', selectedJobId: 'car-1', onEditEfficiency: edit,
            forecast: makeForecast({ vehicles: [], detectedCharge: null }), onForecastUpdated: vi.fn() };
        vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(
            url.endsWith('/trips') ? { trips: [
                { vehicleJobId: 'car-1', date: '2030-01-01', id: 1, displayTitle: 'Practice', startAt: '2030-01-01T12:00:00Z' },
                { vehicleJobId: 'car-2', date: '2030-01-01', id: 2, displayTitle: 'Other car' },
            ] } : { stops: [
                { vehicleJobId: 'car-1', date: '2030-01-01', title: 'Practice stop' },
                { vehicleJobId: 'car-2', date: '2030-01-01', title: 'Private stop' },
            ] },
        ))));
        const view = render(<EvCalendarForecastCard {...props} />);
        expect(await screen.findByText('Practice')).toBeTruthy();
        expect(await screen.findByText('Practice stop')).toBeTruthy();
        expect(screen.queryByText(/Private stop/)).toBeNull();
        expect(screen.queryByText('Other car')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /3.3 mi/ }));
        expect(edit).toHaveBeenCalledOnce();
        view.rerender(<EvCalendarForecastCard {...props} efficiencyMiPerKwh={3.3} />);
        expect(screen.queryByText(/3.3 mi/)).toBeNull();
        view.rerender(<EvCalendarForecastCard {...props} efficiencyMiPerKwh={null} />);
        expect(screen.getByText(/3.3 mi/)).toBeTruthy();
    });

    it('clears the previous car immediately and cancels its pending map request', async () => {
        const date = '2030-01-01';
        const trips = ['car-1', 'car-2'].map((vehicleJobId, index) => ({
            id: index + 1, vehicleJobId, date, displayTitle: 'Drive ' + vehicleJobId, startAt: date + 'T12:00:00Z',
        }));
        const signals: AbortSignal[] = [];
        let finishFirst!: (response: Response) => void;
        const firstMap = new Promise<Response>(resolve => { finishFirst = resolve; });
        vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
            if (url.endsWith('/trips')) return Response.json({ trips, home: null });
            signals.push(init.signal!);
            if (signals.length === 1) return firstMap;
            return Response.json({ stops: [{ vehicleJobId: 'car-2', date, title: 'Current stop' }] });
        }));
        const props = {
            siteId: 's1', onEditEfficiency: vi.fn(), onForecastUpdated: vi.fn(),
            forecast: makeForecast({ vehicles: [], detectedCharge: null }),
        };
        const view = render(<EvCalendarForecastCard {...props} selectedJobId="car-1" />);
        expect(await screen.findByText('Drive car-1')).toBeTruthy();
        expect(signals[0].aborted).toBe(false);
        view.rerender(<EvCalendarForecastCard {...props} selectedJobId="car-2" />);
        expect(screen.queryByText('Drive car-1')).toBeNull();
        expect(signals[0].aborted).toBe(true);
        finishFirst(Response.json({ stops: [{ vehicleJobId: 'car-1', date, title: 'Previous stop' }] }));
        expect(await screen.findByText('Current stop')).toBeTruthy();
        expect(screen.queryByText('Previous stop')).toBeNull();
        expect(screen.getByText('Drive car-2')).toBeTruthy();
    });

    it.each(['invalid JSON', '{}'])('keeps trips after a malformed map response (%s)', async payload => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/trips')
            ? Response.json({ trips: [{ vehicleJobId: 'car-1', date: '2030-01-01', id: 1,
                displayTitle: 'Practice', startAt: '2030-01-01T12:00:00Z' }] })
            : new Response(payload)));
        render(<EvCalendarForecastCard siteId="s1" selectedJobId="car-1" onEditEfficiency={vi.fn()}
            forecast={makeForecast({ vehicles: [], detectedCharge: null })} onForecastUpdated={vi.fn()} />);
        await waitFor(() => expect(screen.queryByText('Practice') !== null).toBe(true));
        expect(screen.queryByRole('alert') === null).toBe(true);
    });

    it.each(['blank', 'preset', 'clear'])('edits only the prompted car with %s efficiency', async action => {
        const save = vi.fn();
        const jobs = ['one', 'two'].map(id => ({
            id, name: id, kind: 'car' as const, sortOrder: 0, isSelected: false, isLastEv: false,
            energyKwh: 20, durationHours: 4,
            carSettings: {
                capacityKwh: 70, initialStateOfCharge: 20, targetStateOfCharge: 80, chargingLevel: 'level2' as const,
                chargingEfficiency: 0.8, efficiencyMiPerKwh: action === 'clear' ? 4 : null,
            },
        }));
        render(<ManageJobsDialog open editEfficiencyId="two" jobs={jobs} onClose={vi.fn()} onUpdateJob={save}
            onDeleteJob={vi.fn()} onDuplicateJob={vi.fn()} onCreateJob={vi.fn()} onReorderJobs={vi.fn()} />);
        const input = screen.getByLabelText('Driving efficiency') as HTMLInputElement;
        expect(input.value).toBe(action === 'clear' ? '4' : '');
        fireEvent.click(screen.getByRole('button', { name: 'km/kWh' }));
        if (action === 'preset') fireEvent.click(screen.getByRole('button', { name: /Crossover.*5.3 km/ }));
        if (action === 'clear') fireEvent.change(input, { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save Job' }));
        await waitFor(() => expect(save).toHaveBeenCalledOnce());
        expect(save.mock.calls[0][0]).toBe('two');
        expect(save.mock.calls[0][1].carSettings.efficiencyMiPerKwh).toBe(action === 'preset' ? 3.3 : null);
        expect(save.mock.calls[0][1].carSettings.chargingEfficiency).toBe(0.8);
    });

    it('renders BillPlannedEvCallout without per-trip distances', () => {
        const forecast = makeForecast();
        const { container } = render(<BillPlannedEvCallout siteId="s1" forecast={forecast} />);
        expect(screen.getByText('Planned EV Charging')).toBeTruthy();
        expect(screen.getByText(/Next planned charges: about 50 kWh · est. \$7\.50/)).toBeTruthy();
        expect(container.textContent).not.toContain(' mi');
    });
});
