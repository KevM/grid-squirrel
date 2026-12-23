import { describe, expect, it } from 'vitest';
import { TrmnlRenderer } from '../trmnl-renderer';
import { DEFAULT_TRMNL_COMPONENT_CONFIG } from '../trmnl-component-config';
import { buildTrmnlDemoContext } from './demo-screen';
import type { RenderContext } from './types';

const start = Date.parse('2026-02-01T08:00:00Z');
const ctx: RenderContext = {
    ...buildTrmnlDemoContext(new Date(start)),
    siteName: 'Lake & Pine',
    componentConfig: DEFAULT_TRMNL_COMPONENT_CONFIG,
    seriesData: Array.from({ length: 288 }, (_, i) => ({
        timestamp: new Date(start + i * 300_000),
        site_id: 'home', tariff_id: 1, tariff_schedule_id: null,
        load_power: 100, solar_power: 200, grid_power: 0, battery_power: -100,
        battery_soc: i / 3,
    })),
};

describe.each([
    ['vertical', TrmnlRenderer.renderHalfVertical],
    ['horizontal', TrmnlRenderer.renderHalfHorizontal],
    ['quadrant', TrmnlRenderer.renderQuadrant],
] as const)('%s mashup', (pane, render) => {
    it.each([[true, true], [true, false], [false, true], [false, false]])(
        'follows energy=%s and battery=%s', (showEnergyChart, showBatterySoc) => {
            const html = render({ ...ctx, componentConfig: {
                ...DEFAULT_TRMNL_COMPONENT_CONFIG, showEnergyChart, showBatterySoc,
            } });
            expect(html.includes('data-chart="energy"')).toBe(showEnergyChart);
            expect(html.includes('data-chart="battery"')).toBe(showBatterySoc);
            expect(html).toContain('Lake &amp; Pine');
            if (showEnergyChart || showBatterySoc) {
                expect(html).not.toContain(ctx.displayCost);
                if (pane !== 'quadrant') expect(html).toContain('>6am</text>');
            } else {
                expect(html).toContain(ctx.displayCost);
            }
        });

    it('keeps unknown charge and reconnect warnings even with historical samples', () => {
        const html = render({ ...ctx, batterySoc: null, connectionMessage: 'Reconnect Tesla' });
        expect(html).toContain('Reconnect Tesla');
        expect(html).toContain('--%');
        expect(html).not.toContain('NaN');
    });

    it('does not draw history from one sample or a current charge alone', () => {
        const html = render({ ...ctx, seriesData: ctx.seriesData?.slice(0, 1) });
        expect(html).toContain('82%');
        expect(html).not.toContain('<path');
    });

    it('keeps glyph mode out of the battery chart', () => {
        const html = render({ ...ctx, componentConfig: { ...DEFAULT_TRMNL_COMPONENT_CONFIG, batterySocMode: 'glyph' } });
        expect(html).not.toContain('data-chart="battery"');
        expect(html).toContain('data-chart="energy"');
    });
});

it('leaves gaps between measured battery samples and marks isolated readings', () => {
    const rows = ctx.seriesData ?? [];
    const html = TrmnlRenderer.renderHalfVertical({
        ...ctx,
        componentConfig: { ...DEFAULT_TRMNL_COMPONENT_CONFIG, showEnergyChart: false },
        seriesData: [rows[0], rows[1], rows[5], rows[10], rows[11]],
    });
    expect(html).toContain('<circle');
    expect(html).toMatch(/d="M[\d. ]+L[\d. ]+M[\d. ]+L[\d. ]+"/);
});

it('keeps a full day of measurements under the combined device markup budget', () => {
    const response = {
        markup: TrmnlRenderer.renderFull(ctx),
        markup_half_vertical: TrmnlRenderer.renderHalfVertical(ctx),
        markup_half_horizontal: TrmnlRenderer.renderHalfHorizontal(ctx),
        markup_quadrant: TrmnlRenderer.renderQuadrant(ctx),
    };
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(500_000);
});
