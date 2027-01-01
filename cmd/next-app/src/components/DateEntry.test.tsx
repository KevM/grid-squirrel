// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BillDateNav } from '@/features/billing/components/BillDateNav';
import LoadAnalysisClientPage from '@/features/history/components/LoadAnalysisClientPage';
import { SystemCostsEditor } from '@/features/solar/components/SystemCostsEditor';
import { DateField } from './ui/DateField';

const push = vi.fn();
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push }),
    usePathname: () => '/history',
    useSearchParams: () => new URLSearchParams('tab=history'),
}));
vi.mock('@/features/history/components/NILMChart', () => ({
    default: ({ data, emptyMessage }: { data: unknown[]; emptyMessage: string }) =>
        <div>{data.length ? 'Chart with saved readings' : emptyMessage}</div>,
}));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T01:00Z'));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    push.mockClear();
});

function enter(input: HTMLElement, value: string) {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
}

it('applies only a complete ordered billing range using the home year', () => {
    render(<BillDateNav siteId="home" timeZone="America/Chicago" billingDay={1} prevDateStr="2026-11-01"
        nextDateStr="2027-01-01" isCurrentPeriod dateRangeLabel="Dec" currentMonthVal="2026-12" fullBillDateStr="2026-12-01" />);
    const start = screen.getByLabelText<HTMLInputElement>('Start Date');
    const end = screen.getByLabelText('End Date');
    enter(start, '12/01');
    expect(start.value).toBe('12/01/2026');
    enter(end, '113026');
    fireEvent.click(screen.getByText('Apply'));
    expect(push).not.toHaveBeenCalled();
    fireEvent.change(end, { target: { value: '123126' } });
    // Apply must receive the pointer down that moves focus out of the last field.
    expect(screen.getByText('Apply').getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.blur(end);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Apply'));
    expect(push).toHaveBeenCalledExactlyOnceWith('/site/home/usage?start=2026-12-01&end=2026-12-31');
});

it('bounds browser-mode History arrows by the home date across midnight', async () => {
    // At 11:00 UTC it is already tomorrow in Kiritimati and yesterday in UTC-12.
    vi.setSystemTime(new Date('2027-01-01T11:00Z'));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ days: [] })));
    const history = (siteTimezone: string, defaultDate: string) => (
        <LoadAnalysisClientPage siteId="home" siteName="Home" siteTimezone={siteTimezone}
            earliestDate="2025-01-01" displayMode="BROWSER" defaultDate={defaultDate}
            installed="2025-01-01" historyAccess={null} />
    );
    const next = () => screen.getByRole('button', { name: 'Next' });
    const view = render(history('Etc/GMT+12', '2026-12-31'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Previous' }).getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(next());
    expect(push).not.toHaveBeenCalled();
    view.unmount();
    render(history('Pacific/Kiritimati', '2027-01-01'));
    await waitFor(() => expect(next().getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(next());
    expect(push).toHaveBeenCalledExactlyOnceWith('/history?tab=history&date=2027-01-02');
});

it('navigates History only on commit and respects installation and site-local today', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(<LoadAnalysisClientPage siteId="home" siteName="Home" siteTimezone="America/Chicago"
        earliestDate="2025-01-01" displayMode="SITE" installed="2025-01-01" historyAccess={null} />);
    const input = screen.getByRole('textbox', { name: 'Date' });
    enter(input, '12/31/24');
    enter(input, '01/01/27');
    fireEvent.change(input, { target: { value: '010225' } });
    expect(push).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).toHaveBeenCalledExactlyOnceWith('/history?tab=history&date=2025-01-02');
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    const calendar = screen.getByLabelText<HTMLInputElement>('Date');
    enter(calendar, '');
    expect(calendar.value).toBe('2025-01-02');
    expect(push).toHaveBeenCalledTimes(1);
});

it('keeps saved costs, rejects invalid edits and sends an intentionally cleared install date as null', async () => {
    const cost = { installDate: '2024-10-15', price: 0.02, incentives: 0.01, taxCreditPercent: null };
    const request = vi.fn().mockResolvedValueOnce(Response.json({ systemCosts: { solar: cost, powerwall: cost } }))
        .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', request);
    render(<SystemCostsEditor siteId="home" timeZone="America/Chicago" />);
    fireEvent.click(screen.getByText('Edit System Costs'));
    const [solar, battery] = await screen.findAllByLabelText<HTMLInputElement>('Install date');
    expect(solar.value).toBe('10/15/2024');
    for (const bad of ['02/30', '12/31/1999', '01/03/27']) {
        enter(solar, bad);
        expect(solar.checkValidity()).toBe(false);
        fireEvent.click(screen.getByText('Save System Costs'));
        expect(request).toHaveBeenCalledTimes(1);
    }
    enter(solar, '1/2/25');
    enter(battery, '');
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Save System Costs'));
    await screen.findByText(/System Costs saved/);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
        solar: { ...cost, installDate: '2025-01-02' }, powerwall: { ...cost, installDate: null },
    });
});

it('replaces even an unblurred draft when the parent supplies another date', () => {
    const props = { id: 'example', year: '2026', label: 'Choose a date', onCommit: vi.fn() };
    const view = render(<DateField {...props} value="2026-01-01" />);
    const field = screen.getByRole<HTMLInputElement>('textbox');
    fireEvent.change(field, { target: { value: '2/' } });
    view.rerender(<DateField {...props} value="2025-03-04" />);
    expect(field.value).toBe('03/04/2025');
    fireEvent.blur(field);
    expect(props.onCommit).not.toHaveBeenCalled();
});

it('blocks saving a partial native year instead of restoring the old installation date', async () => {
    const solar = { installDate: '2024-10-15', price: 0.02, incentives: 0, taxCreditPercent: null };
    const request = vi.fn().mockResolvedValueOnce(Response.json({ systemCosts: { solar, powerwall: null } }))
        .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', request);
    render(<SystemCostsEditor siteId="home" timeZone="America/Chicago" />);
    fireEvent.click(screen.getByText('Edit System Costs'));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose solar install date' }));
    const picker = screen.getByLabelText<HTMLInputElement>('Choose solar install date');
    fireEvent.keyDown(picker, { key: '2' });
    enter(picker, '0002-10-15');
    fireEvent.click(screen.getByText('Save System Costs'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(picker.getAttribute('aria-invalid')).toBe('true');
    expect(picker.value).toBe('0002-10-15');
    enter(picker, '2025-10-15');
    fireEvent.click(screen.getByText('Save System Costs'));
    await screen.findByText(/System Costs saved/);
    expect(JSON.parse(request.mock.calls[1][1].body).solar.installDate).toBe('2025-10-15');
});

it('revalidates a billing end date after correcting only the start', () => {
    render(<BillDateNav siteId="home" timeZone="America/Chicago" billingDay={1} prevDateStr="2026-11-01"
        nextDateStr="2027-01-01" isCurrentPeriod dateRangeLabel="Dec" currentMonthVal="2026-12" fullBillDateStr="2026-12-01" />);
    const start = screen.getByLabelText('Start Date');
    enter(start, '3/10');
    enter(screen.getByLabelText('End Date'), '3/5');
    expect(screen.getByText('Choose 03/10/2026 or later.')).toBeTruthy();
    enter(start, '3/1');
    fireEvent.click(screen.getByText('Apply'));
    expect(push).toHaveBeenCalledExactlyOnceWith('/site/home/usage?start=2026-03-01&end=2026-03-05');
});

it.each(['text', 'calendar', 'clear'])('preserves the install date unless explicitly cleared after rejection (%s)', async mode => {
    const solar = { installDate: '2024-10-15', price: 0.02, incentives: 0, taxCreditPercent: null };
    const request = vi.fn().mockResolvedValueOnce(Response.json({ systemCosts: { solar, powerwall: null } }))
        .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', request);
    render(<SystemCostsEditor siteId="home" timeZone="America/Chicago" />);
    fireEvent.click(screen.getByText('Edit System Costs'));
    const button = await screen.findByRole('button', { name: 'Choose solar install date' });
    if (mode !== 'calendar') enter(screen.getAllByLabelText('Install date')[0], '02/30');
    fireEvent.click(button);
    const picker = screen.getByLabelText<HTMLInputElement>('Choose solar install date');
    if (mode === 'calendar') {
        enter(picker, '1999-12-31');
        expect(picker.checkValidity()).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Type Date' }));
        expect(screen.getAllByLabelText<HTMLInputElement>('Install date')[0].value).toBe('10/15/2024');
    } else {
        expect(picker.value).toBe(solar.installDate);
        if (mode === 'clear') enter(picker, '');
        expect(picker.checkValidity()).toBe(true);
    }
    fireEvent.change(screen.getAllByLabelText('Price')[0], { target: { value: '0.04' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByText('Save System Costs'));
    await screen.findByText(/System Costs saved/);
    expect(JSON.parse(request.mock.calls[1][1].body).solar).toMatchObject({
        price: 0.04, installDate: mode === 'clear' ? null : solar.installDate,
    });
});

it('drops an invalid History edit when switching to the selected calendar day', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(<LoadAnalysisClientPage siteId="home" siteName="Home" siteTimezone="America/Chicago"
        earliestDate="2025-01-01" displayMode="SITE" installed="2025-01-01" historyAccess={null} />);
    enter(screen.getByRole('textbox', { name: 'Date' }), '2/30');
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Type Date' }));
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Date' }).value).toBe('12/31/2026');
    expect(push).not.toHaveBeenCalled();
});

it.each([
    ['History', '2026-01-01', '2027-01-01'],
    ['optional installation', '', '0002-10-15'],
])('reopens the %s calendar from the accepted date after a rejected native edit', (kind, value, rejected) => {
    const commit = vi.fn();
    render(<DateField id="test" label="Date" value={value} year="2026" max="2026-12-31"
        displayLabel={kind === 'History' ? 'Jan 1' : undefined} onCommit={commit} />);
    const toggle = () => fireEvent.click(screen.getByRole('button'));
    toggle();
    const native = () => screen.getByLabelText<HTMLInputElement>('Date', { selector: 'input' });
    enter(native(), rejected);
    expect(screen.getByRole('alert')).toBeTruthy();
    toggle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe(value ? '01/01/2026' : '');
    toggle();
    expect(native().value).toBe(value);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(commit).not.toHaveBeenCalled();
});

it('rejects a native three-digit billing year until completed', () => {
    render(<BillDateNav siteId="home" timeZone="America/Chicago" billingDay={1} prevDateStr="2026-11-01"
        nextDateStr="2027-01-01" isCurrentPeriod dateRangeLabel="Dec" currentMonthVal="2026-12" fullBillDateStr="2026-12-01" />);
    enter(screen.getByLabelText('End Date'), '11/15/25');
    fireEvent.click(screen.getByLabelText('Choose start date', { selector: 'button' }));
    const start = screen.getByLabelText('Choose start date', { selector: 'input' });
    fireEvent.keyDown(start, { key: '2' });
    enter(start, '0202-10-15');
    fireEvent.click(screen.getByText('Apply'));
    expect(push).not.toHaveBeenCalled();
    enter(start, '2025-10-15');
    fireEvent.click(screen.getByText('Apply'));
    expect(push).toHaveBeenCalledExactlyOnceWith('/site/home/usage?start=2025-10-15&end=2025-11-15');
});

it('distinguishes an unfinished native segment from clearing an already empty optional date', () => {
    render(<DateField id="test" label="Date" value="" year="2026" onCommit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button'));
    const picker = screen.getByLabelText<HTMLInputElement>('Date', { selector: 'input' });
    Object.defineProperty(picker.validity, 'badInput', { value: true, configurable: true });
    fireEvent.blur(picker);
    expect(screen.getByRole('alert')).toBeTruthy();
    Object.defineProperty(picker.validity, 'badInput', { value: false, configurable: true });
    fireEvent.input(picker);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(picker.checkValidity()).toBe(true);
});

it('shows saved readings, missing days and failed reads separately while disconnected', async () => {
    const fetchDays = vi.fn(async (url: string) => {
        if (url.includes('from=2026-12-29')) return new Response(null, { status: 403 });
        if (url.includes('from=2026-12-30')) return Response.json({ days: [{
            day: '2026-12-30', dayStart: '2026-12-30T06:00:00Z', status: 'complete', loadWh: [42],
        }] });
        return Response.json({ days: [{ day: '2026-12-31', status: 'open' }] });
    });
    vi.stubGlobal('fetch', fetchDays);
    render(<LoadAnalysisClientPage siteId="home" siteName="Home" siteTimezone="America/Chicago"
        earliestDate="2025-01-01" displayMode="SITE" installed="2025-01-01" historyAccess={null} savedOnly />);
    expect(await screen.findByText('No readings were saved for this day.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Chart with saved readings')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Couldn’t load saved readings. Try again.')).toBeTruthy();
    expect(screen.queryByText('Chart with saved readings')).toBeNull();
    expect(fetchDays.mock.calls.every(([url]) => url.startsWith('/api/site/home/days?'))).toBe(true);
});
