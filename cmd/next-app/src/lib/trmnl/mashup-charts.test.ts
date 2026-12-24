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

    it('uses a single home sparkline in quadrants and three measured kW series in halves', () => {
        const html = render({ ...ctx, componentConfig: { ...DEFAULT_TRMNL_COMPONENT_CONFIG, showBatterySoc: false } });
        expect(html).toContain('Home today');
        if (pane === 'quadrant') {
            expect(html.match(/<path d="M/g)).toHaveLength(1);
            expect(html).not.toMatch(/Solar|Battery|<text|<line/);
            const changed = ctx.seriesData?.map(row => ({ ...row, solar_power: 0, battery_power: 0 }));
            expect(render({ ...ctx, seriesData: changed, componentConfig: {
                ...DEFAULT_TRMNL_COMPONENT_CONFIG, showBatterySoc: false,
            } })).toBe(html);
        } else {
            expect(html.match(/<path d="M/g)).toHaveLength(3);
            for (const label of ['Solar', 'Home', 'Battery', 'kW']) expect(html).toContain(label + '</span>');
            // 200 Wh and -100 Wh in five minutes span 2.4 kW to -1.2 kW.
            expect(html).toContain('>3</text>');
            expect(html).toContain('>-2</text>');
        }
    });

    it('places paired charts along the long axis of each half', () => {
        const html = render(ctx);
        const direction = pane === 'horizontal' ? 'row' : 'col';
        expect(html).toMatch(new RegExp('<div class="flex flex--' + direction + ' [^>]+>\\s*<div data-chart="energy"'));
    });

    it('uses a summary when only battery glyphs are selected', () => {
        const html = render({ ...ctx, componentConfig: {
            ...DEFAULT_TRMNL_COMPONENT_CONFIG, showEnergyChart: false, batterySocMode: 'glyph',
        } });
        expect(html).not.toContain('data-chart');
        expect(html).toContain(ctx.displayCost);
    });

    it('distinguishes absent history from missing battery samples', () => {
        expect(render({ ...ctx, seriesData: [] }).match(/No history yet/g)).toHaveLength(2);
        const html = render({ ...ctx, seriesData: ctx.seriesData?.map(row => ({ ...row, battery_soc: null })) });
        const [energy, battery] = html.split('data-chart="battery"');
        expect(energy).toContain('<path d="M');
        expect(battery).toContain('No history yet');
        expect(battery).not.toContain('<path');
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
