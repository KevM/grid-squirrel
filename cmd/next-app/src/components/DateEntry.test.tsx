// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BillDateNav } from './BillDateNav';
import LoadAnalysisClientPage from './LoadAnalysisClientPage';
import { SystemCostsEditor } from './site/solar-analysis/SystemCostsEditor';
import { DateField } from './ui/DateField';

const push = vi.fn();
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push }),
    usePathname: () => '/history',
    useSearchParams: () => new URLSearchParams('tab=history'),
}));
vi.mock('./NILMChart', () => ({ default: () => null }));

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
