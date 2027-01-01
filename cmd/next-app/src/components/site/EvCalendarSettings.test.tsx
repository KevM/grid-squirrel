import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { EvTripsMapKitView } from '@/features/smart-shift/components/EvTripsMapKitView';
import { EvCalendarSettings } from './EvCalendarSettings';

it('explains shared trips and routing before calendar submission and separate place removal', () => {
    const html = renderToStaticMarkup(<EvCalendarSettings siteId="test-home" />);
    const form = html.slice(html.indexOf('<form'), html.indexOf('type="submit"'));
    expect(form.includes('Other members of this home can see your departure time, vehicle and estimated energy use. Appointment details stay private.')).toBe(true);
    expect(html.includes('trip titles')).toBe(false);
    expect(form).toContain('Apple Maps uses your saved home location and event locations');
    expect(html).toContain('even if you remove the calendar');
    expect(html).toContain('Stop Ignoring');
});

it('distinguishes temporary map stops from the saved home location', () => {
    const html = renderToStaticMarkup(
        <EvTripsMapKitView siteId="test-home" selectedDate="2026-01-01" home={null} stops={[]} />,
    );
    expect(html).toContain('stop coordinates in memory');
    expect(html).toContain('home location is saved separately');
});
