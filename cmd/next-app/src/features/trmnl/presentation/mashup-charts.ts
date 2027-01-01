import { whToKilowatts } from '@/lib/energy-utils';
import { escapeHtml } from '@/lib/escape-html';
import { powerSeries } from '@/lib/today-power-plot';
import { buildHourTicks, type HourTick } from './chart-axis';
import type { RenderContext } from './types';

export type MashupPane = 'half_vertical' | 'half_horizontal' | 'quadrant';
type Chart = 'energy' | 'battery';
type Line = { label: string; values: (number | null)[]; weight: number; dashed?: boolean };

function isReading(value: number | null | undefined): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function series(ctx: RenderContext, chart: Chart, spark: boolean): Line[] {
    const rows = ctx.seriesData ?? [];
    if (chart === 'battery') {
        return [{ label: 'Battery', values: rows.map(r => r.battery_soc), weight: 3 }];
    }
    if (spark) return [{ label: 'Home', values: rows.map(r => whToKilowatts(r.load_power)), weight: 3 }];
    const { home, solar, battery } = powerSeries(rows);
    return [
        { label: 'Solar', values: solar, weight: 3.5 },
        { label: 'Home', values: home, weight: 1.5 },
        { label: 'Battery', values: battery, weight: 1.5, dashed: true },
    ];
}

interface TimeAxis {
    times: number[];
    ticks: HourTick[];
}

function plot(axis: TimeAxis, chart: Chart, lines: Line[], width: number, height: number, spark: boolean): string {
    const { times } = axis;
    const start = times[0];
    const end = times[times.length - 1];
    const values = lines.flatMap(line => line.values.filter(isReading));
    if (values.length < 2 || !(end > start)) {
        return '<span class="label label--small">No history yet</span>';
    }

    const battery = chart === 'battery';
    const min = battery ? 0 : Math.floor(Math.min(0, ...values));
    const max = battery ? 100 : Math.ceil(Math.max(1, ...values));
    const left = spark ? 3 : 42;
    const right = width - (spark ? 3 : 20);
    const top = spark ? 4 : 9;
    const bottom = height - (spark ? 4 : 22);
    const x = (t: number) => left + (t - start) / (end - start) * (right - left);
    const y = (v: number) => bottom - (v - min) / (max - min) * (bottom - top);

    const ticks = [min, min < 0 ? 0 : max / 2, max];
    const grid = spark ? '' : ticks.map((v, i) => {
        if (i === 1 && Math.min(bottom - y(v), y(v) - top) < 15) return '';
        return `<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" stroke="#999" stroke-dasharray="2 4"/>
            <text x="${left - 5}" y="${y(v) + 4}" text-anchor="end">${v}${battery ? '%' : ''}</text>`;
    }).join('');
    const hours = spark ? '' : axis.ticks.map(tick =>
        `<text x="${x(tick.epochMs)}" y="${height - 3}" text-anchor="middle">${tick.label}</text>`
    ).join('');

    // Round to display precision so returning all four layouts stays below TRMNL's markup limit.
    const paths = lines.map(line => {
        // Leave gaps in history visible. A single observation between two gaps
        // needs a dot because an SVG move alone paints nothing.
        const adjacent = (i: number) => isReading(line.values[i]) && isReading(line.values[i + 1])
            && times[i + 1] - times[i] <= 5 * 60_000;
        const dots: string[] = [];
        const d = line.values.map((v, i) => {
            if (!isReading(v)) return '';
            const px = x(times[i]).toFixed(1);
            const py = y(v).toFixed(1);
            if (!adjacent(i - 1) && !adjacent(i)) {
                dots.push(`<circle cx="${px}" cy="${py}" r="1.5"/>`);
                return '';
            }
            return `${adjacent(i - 1) ? 'L' : 'M'}${px} ${py}`;
        }).join('');
        return `${dots.join('')}<path d="${d}" vector-effect="non-scaling-stroke" fill="none" stroke="black" stroke-width="${line.weight}" stroke-linejoin="round" ${line.dashed ? 'stroke-dasharray="5 4"' : ''}/>`;
    }).join('');

    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" preserveAspectRatio="none" font-family="TRMNL12, sans-serif" font-size="12" font-weight="bold" xmlns="http://www.w3.org/2000/svg">
        ${grid}${hours}${paths}
    </svg>`;
}

function panel(ctx: RenderContext, axis: TimeAxis, chart: Chart, pane: MashupPane, paired: boolean): string {
    const spark = pane === 'quadrant';
    const lines = series(ctx, chart, spark);
    const energy = chart === 'energy';
    const label = energy ? 'Home today' : 'Battery';
    const value = energy
        ? (ctx.todayHome == null ? '--' : ctx.todayHome.toFixed(1)) + ' kWh'
        : (isReading(ctx.batterySoc) ? Math.round(Math.max(0, Math.min(100, ctx.batterySoc))) : '--') + '%';
    const width = pane === 'half_horizontal' && !paired ? 750 : 360;
    const height = spark ? (paired ? 46 : 120) : pane === 'half_vertical' ? (paired ? 135 : 330) : 115;
    const legend = energy && !spark ? `
        <div class="flex flex--row flex--center-y gap--medium">
            ${lines.map(line => `<span class="label flex flex--row flex--center-y gap--xsmall"><span style="width:18px;border-top:${line.weight}px ${line.dashed ? 'dashed' : 'solid'} black"></span> ${line.label}</span>`).join('')}
            <span class="label">kW</span>
        </div>` : '';

    return `<div data-chart="${chart}" class="flex flex--col gap--xsmall" style="flex:1;min-height:0;min-width:0;width:100%;height:100%;">
        <div class="flex flex--row flex--center-y flex--between w--full">
            <span class="title title--small">${label}</span>
            <span class="value ${paired || pane === 'half_horizontal' ? 'value--small' : ''}">${value}</span>
        </div>
        ${legend}
        <div class="flex flex--center w--full" style="flex:1;min-height:0;">${plot(axis, chart, lines, width, height, spark)}</div>
    </div>`;
}

export function renderMashupCharts(ctx: RenderContext, pane: MashupPane): string {
    const cfg = ctx.componentConfig;
    const charts: Chart[] = [];
    if (cfg?.showEnergyChart) charts.push('energy');
    if (cfg?.showBatterySoc && cfg.batterySocMode === 'chart') charts.push('battery');
    if (!charts.length) return '';

    const times = (ctx.seriesData ?? []).map(row => row.timestamp.getTime());
    const end = times[times.length - 1];
    const axis = {
        times,
        ticks: pane !== 'quadrant' && end > times[0] ? buildHourTicks(times[0], end, ctx.timezone) : [],
    };
    const wide = pane === 'half_horizontal';
    return `<div class="view view--${pane}">
        <div class="layout layout--col gap--small">
            ${ctx.connectionMessage ? `<span class="label label--small">${escapeHtml(ctx.connectionMessage)}</span>` : ''}
            <span class="title title--small w--full" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(ctx.siteName)}</span>
            <div class="flex ${wide ? 'flex--row gap--large' : 'flex--col gap--medium'} w--full" style="flex:1;min-height:0;">
                ${charts.map(chart => panel(ctx, axis, chart, pane, charts.length === 2)).join('')}
            </div>
        </div>
    </div>`;
}
