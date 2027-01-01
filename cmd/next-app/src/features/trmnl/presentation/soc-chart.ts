import type { EnergyData } from '@/lib/db-types';
import { buildSocCheckpoints, SocSample } from '@/lib/soc-checkpoints';
import { smoothSoc } from '@/lib/soc-chart';
import { CHART_FONT_FAMILY, buildHourLabelEntries, buildHourTicks } from './chart-axis';

export function buildSocSeriesForChart(
    knownSoc: SocSample[],
    latestBatterySoc: number | null | undefined,
    startTime: number,
    endTime: number
): SocSample[] {
    if (knownSoc.length > 1) {
        return knownSoc;
    }

    if (knownSoc.length === 1) {
        const only = knownSoc[0];
        return [
            { timestamp: startTime, soc: only.soc },
            { timestamp: endTime, soc: only.soc }
        ];
    }

    if (typeof latestBatterySoc === 'number') {
        return [
            { timestamp: startTime, soc: latestBatterySoc },
            { timestamp: endTime, soc: latestBatterySoc }
        ];
    }

    return [];
}

export function buildSmoothedSocSeriesForChart(
    data: EnergyData[],
    latestBatterySoc: number | null | undefined,
    startTime: number,
    endTime: number
): SocSample[] {
    const sorted = [...data].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    const values = smoothSoc(sorted.map(row => row.battery_soc), 'centered');
    if (!values.length) return buildSocSeriesForChart([], latestBatterySoc, startTime, endTime);
    return sorted.map((row, i) => ({ timestamp: row.timestamp.getTime(), soc: values[i] }));
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function chartWindow(data: EnergyData[], left: number, chartWidth: number) {
    const startTime = data.length > 0 ? data[0].timestamp.getTime() : Date.now() - 24 * 60 * 60 * 1000;
    const endTime = data.length > 1 ? data[data.length - 1].timestamp.getTime() : Date.now();
    const duration = Math.max(1, endTime - startTime);
    const getX = (ts: number) => left + ((ts - startTime) / duration) * chartWidth;
    return { startTime, endTime, getX };
}

export function renderSocChart(
    data: EnergyData[],
    latestBatterySoc?: number | null,
    chartHeight = 102,
    options?: { showXAxis?: boolean; timeZone?: string }
): string {
    const width = 760;
    const height = Math.max(92, chartHeight);
    const showXAxis = options?.showXAxis !== false;
    const bottomPadding = showXAxis
        ? (height < 96 ? 24 : 30)
        : 10;
    const padding = { top: 10, right: 26, bottom: bottomPadding, left: 24 };
    const chartWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;

    const { startTime, endTime, getX } = chartWindow(data, padding.left, chartWidth);
    const getSocY = (soc: number) => padding.top + plotHeight - (clamp(soc, 0, 100) / 100) * plotHeight;

    const socSeries = buildSmoothedSocSeriesForChart(data, latestBatterySoc, startTime, endTime);

    if (socSeries.length === 0) {
        return `<span class="label">Battery SoC unavailable</span>`;
    }

    const socPath = socSeries
        .map((point, i) => `${i === 0 ? 'M' : 'L'} ${getX(point.timestamp)} ${getSocY(point.soc)}`)
        .join(' ');

    const hourLabelEntries = buildHourLabelEntries(
        startTime,
        endTime,
        getX,
        padding.left,
        options?.timeZone
    );
    const xAxisLabelY = Math.min(height - 4, getSocY(0) + 14);
    const xAxisLabelLayer = showXAxis
        ? hourLabelEntries
            .map((entry) => {
                const anchor = entry.anchor === 'middle' ? 'middle' : 'start';
                return `<text x="${entry.x}" y="${xAxisLabelY}" font-family="${CHART_FONT_FAMILY}" font-size="12" font-weight="700" text-anchor="${anchor}">${entry.label}</text>`;
            })
            .join('')
        : '';

    return `
            <div style="position: relative; width: 100%; height: 100%; min-width: 280px;">
                <svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" style="display: block;" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
                    <line x1="${padding.left}" y1="${getSocY(100)}" x2="${width - padding.right}" y2="${getSocY(100)}" stroke="#eee" stroke-width="1" />
                    <line x1="${padding.left}" y1="${getSocY(50)}" x2="${width - padding.right}" y2="${getSocY(50)}" stroke="#eee" stroke-width="1" />
                    <line x1="${padding.left}" y1="${getSocY(0)}" x2="${width - padding.right}" y2="${getSocY(0)}" stroke="#eee" stroke-width="1" />
                    <path d="${socPath}" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
                    <text x="${padding.left}" y="${padding.top - 2}" font-family="${CHART_FONT_FAMILY}" font-size="10" font-weight="700" text-anchor="start">Battery Level (%)</text>
                    <text x="${width - 4}" y="${getSocY(100) + 4}" font-family="${CHART_FONT_FAMILY}" font-size="10" font-weight="700" text-anchor="end">100%</text>
                    <text x="${width - 4}" y="${getSocY(50) + 4}" font-family="${CHART_FONT_FAMILY}" font-size="10" font-weight="700" text-anchor="end">50%</text>
                    <text x="${width - 4}" y="${getSocY(0) + 4}" font-family="${CHART_FONT_FAMILY}" font-size="10" font-weight="700" text-anchor="end">0%</text>
                    ${xAxisLabelLayer}
                </svg>
            </div>
        `;
}

/* ------------------------------------------------------------------ */
/*  SoC glyph strip                                                   */
/* ------------------------------------------------------------------ */

export function renderBatterySocGlyphStrip(
    data: EnergyData[],
    latestBatterySoc?: number | null,
    options?: { showXAxis?: boolean; timeZone?: string }
): string {
    const width = 760;
    const padding = { right: 10, left: 30 };
    const chartWidth = width - padding.left - padding.right;
    const { startTime, endTime, getX } = chartWindow(data, padding.left, chartWidth);
    const knownSoc = data
        .map((row): SocSample | null => (
            typeof row.battery_soc === 'number'
                ? { timestamp: row.timestamp.getTime(), soc: row.battery_soc }
                : null
        ))
        .filter((row): row is SocSample => row !== null)
        .sort((a, b) => a.timestamp - b.timestamp);

    const checkpoints = buildSocCheckpoints({
        samples: knownSoc,
        startTime,
        endTime,
        baseAnchorMs: 4 * 60 * 60 * 1000,
        rapidAnchorMs: 2 * 60 * 60 * 1000,
        deltaThreshold: 20,
        rapidSegmentDeltaThreshold: 20
    });

    const points = checkpoints.slice(0, 3);
    if (points.length === 0 && typeof latestBatterySoc !== 'number') {
        return `
                <div class="flex flex--row flex--center-x flex--center-y w--full" style="height: 100%;">
                    <span class="label label--small">Battery SoC unavailable</span>
                </div>
            `;
    }
    const fallbackPoint = typeof latestBatterySoc === 'number'
        ? [{ timestamp: endTime, soc: latestBatterySoc, delta: null as number | null }]
        : [];
    const renderPoints = points.length > 0 ? points : fallbackPoint;
    const showXAxis = Boolean(options?.showXAxis);
    const rowHeight = showXAxis ? 40 : 20;
    const axisY = 24;

    const renderGlyph = (timestamp: number, soc: number, delta: number | null): string => {
        const clampedSoc = clamp(soc, 0, 100);
        const fillWidth = 13.5 * (clampedSoc / 100);
        const marker = delta === null ? '' : (delta >= 0 ? '▲' : '▼');
        const safeX = clamp(getX(timestamp), padding.left + 30, width - padding.right - 20);
        return `
                <g transform="translate(${safeX}, 0)">
                    <text x="-12" y="9" font-family="${CHART_FONT_FAMILY}" font-size="10" text-anchor="end">${Math.round(clampedSoc)}%</text>
                    <rect x="-9" y="1" width="16" height="10" rx="1.6" fill="none" stroke="black" stroke-width="1.2"/>
                    <rect x="7" y="3.8" width="2.6" height="4.4" rx="0.7" fill="black"/>
                    <rect x="-7.2" y="2.6" width="${fillWidth}" height="6.8" rx="0.7" fill="black"/>
                    <text x="12" y="9" font-family="${CHART_FONT_FAMILY}" font-size="10" text-anchor="start">${marker}</text>
                </g>
            `;
    };

    const hourLabels: string[] = [];
    if (showXAxis) {
        for (const tick of buildHourTicks(startTime, endTime, options?.timeZone)) {
            const x = getX(tick.epochMs);
            hourLabels.push(`<text x="${x}" y="${rowHeight - 2}" font-family="${CHART_FONT_FAMILY}" font-size="10" text-anchor="middle">${tick.label}</text>`);
        }
    }

    return `
            <div style="width: 100%; min-width: 280px;">
                <svg viewBox="0 0 ${width} ${rowHeight}" width="100%" style="height: auto; display: block;" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
                    ${renderPoints.map((point) => renderGlyph(point.timestamp, point.soc, point.delta)).join('')}
                    ${showXAxis ? `<line x1="${padding.left}" y1="${axisY}" x2="${width - padding.right}" y2="${axisY}" stroke="#000" stroke-width="1" />` : ''}
                    ${hourLabels.join('')}
                </svg>
            </div>
        `;
}
