import { describe, expect, it } from 'vitest';
import { TrmnlRenderer } from './renderer';
import type { RenderContext } from './types';

describe('TRMNL mashups', () => {
    it('separates today’s energy from the billing cycle in the vertical half', () => {
        const markup = TrmnlRenderer.renderHalfVertical({
            siteName: 'Oakridge',
            dateRange: '11/25 - 12/25',
            tariffGroups: [],
            totalCost: 68.31,
            currency: '$',
            displayCost: '$68.31',
            costLabel: 'Total Cost',
            batterySoc: null,
            todayHome: 26.1,
            todaySolar: 39.7,
            todayGrid: -7.6,
        });

        expect(markup).toContain('$68.31');
        expect(markup).toContain('--%');
        expect(markup).toContain('Today');
        expect(markup).toContain('26.1 kWh');
        expect(markup).toContain('39.7 kWh');
        expect(markup).toContain('-7.6 kWh');
    });

    it('keeps daily energy and unknown battery visible in a quadrant without pricing', () => {
        const markup = TrmnlRenderer.renderQuadrant({
            siteName: 'Oak & Pine',
            dateRange: '11/25 - 12/25',
            tariffGroups: [],
            totalCost: 0,
            currency: '$',
            displayCost: '--',
            costLabel: 'Pricing unavailable',
            batterySoc: null,
            todaySolar: 100.1,
            todayGrid: -105.6,
        });

        expect(markup).toContain('Oak &amp; Pine');
        expect(markup).toContain('Pricing unavailable');
        expect(markup).toContain('100.1 kWh');
        expect(markup).toContain('-105.6 kWh');
        expect(markup).toMatch(/>--<\/span>\s*<span[^>]*>%/);
    });
});

describe('TrmnlRenderer bill formatting', () => {
    it('renders negative period costs as credits in the bill table', () => {
        const ctx: RenderContext = {
            siteName: 'Oakridge',
            dateRange: '2/11 - 3/11',
            tariffGroups: [
                {
                    tariffId: 1,
                    tariffName: 'Default Tariff',
                    periods: [
                        {
                            touName: 'on_peak',
                            label: 'On-Peak',
                            home: 69000,
                            grid: -19000,
                            solar: 85000,
                            battery: -3000,
                            cost: -0.78
                        },
                        {
                            touName: 'off_peak',
                            label: 'Off-Peak',
                            home: 56000,
                            grid: -2000,
                            solar: 58000,
                            battery: 0,
                            cost: 0.50
                        }
                    ]
                }
            ],
            totalCost: 10.29,
            currency: '$',
            displayCost: '$10.29',
            costLabel: 'Total Cost',
            componentConfig: {
                showLiveGrid: false,
                showLiveSolar: false,
                showLiveBattery: false,
                showEnergyChart: false,
                showBatterySoc: false,
                showEstimatedBill: true,
                batterySocMode: 'glyph',
                showLoadTiming: false
            }
        };

        const markup = TrmnlRenderer.renderFull(ctx);

        expect(markup).toContain('+$0.78');
        expect(markup).toContain('$0.50');
        expect(markup).not.toContain('$-0.78');
    });

    it('renders half-horizontal home, solar, and grid stats from daily totals when provided', () => {
        const ctx: RenderContext = {
            siteName: 'Oakridge',
            dateRange: '4/1 - 5/1',
            tariffGroups: [
                {
                    tariffId: 1,
                    tariffName: 'Default Tariff',
                    periods: [
                        {
                            touName: 'all_day',
                            label: 'All-Day',
                            home: 69800,
                            grid: 64000,
                            solar: 0,
                            battery: 0,
                            cost: 9.12
                        }
                    ]
                }
            ],
            totalCost: 9.12,
            currency: '$',
            displayCost: '$9.12',
            costLabel: 'Total Cost',
            todayHome: 6.1,
            todaySolar: 0,
            todayGrid: 6.1,
            componentConfig: {
                showLiveGrid: true,
                showLiveSolar: true,
                showLiveBattery: false,
                showEnergyChart: false,
                showBatterySoc: false,
                showEstimatedBill: true,
                batterySocMode: 'glyph',
                showLoadTiming: false
            }
        };

        const markup = TrmnlRenderer.renderHalfHorizontal(ctx);

        expect(markup).toContain('6.1 kWh');
        expect(markup).toContain('0.0 kWh');
        expect(markup).not.toContain('69.8 kWh');
        expect(markup).not.toContain('64.0 kWh');
    });
});
