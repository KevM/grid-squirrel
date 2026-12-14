// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SmartShiftSample } from './smart-shift-sample';

describe('SmartShiftSample', () => {
    afterEach(cleanup);

    it('labels itself as a sample day', () => {
        render(<SmartShiftSample />);
        expect(screen.getByText('Smart Shift · Sample day')).toBeTruthy();
        expect(screen.getByRole('heading', { name: 'Now or later?' })).toBeTruthy();
        expect(screen.getByText('Compare starting now at 30¢ per kWh with waiting until 10 PM, when the rate drops to 10¢.')).toBeTruthy();
    });

    it('shows EV charging by default', () => {
        render(<SmartShiftSample />);
        expect(screen.getByRole('button', { name: 'EV charging' }).getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByRole('button', { name: 'Dishwasher' }).getAttribute('aria-pressed')).toBe('false');
        expect(screen.getByText('Plug in at 10 PM')).toBeTruthy();
        expect(screen.getByText('Save about $4.80')).toBeTruthy();
        expect(screen.getByText('24 kWh costs $7.20 now or $2.40 later.')).toBeTruthy();
    });

    it('switches to the dishwasher when selected', () => {
        render(<SmartShiftSample />);
        fireEvent.click(screen.getByRole('button', { name: 'Dishwasher' }));
        expect(screen.getByRole('button', { name: 'Dishwasher' }).getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByRole('button', { name: 'EV charging' }).getAttribute('aria-pressed')).toBe('false');
        expect(screen.getByText('Start at 10 PM')).toBeTruthy();
        expect(screen.getByText('Save about $0.30')).toBeTruthy();
        expect(screen.getByText('1.5 kWh costs 45¢ now or 15¢ later.')).toBeTruthy();
        expect(screen.queryByText('Plug in at 10 PM')).toBeNull();
    });
});
