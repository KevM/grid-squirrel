import type { EnergyData } from '@/lib/db-types';
import { energyPlot } from './energy-plot';
import { escapeHtml } from '@/lib/escape-html';
import type { TrmnlSolarForecast } from './types';
import { CHART_FONT_FAMILY, buildHourLabelEntries } from './chart-axis';

export interface EnergyChartOptions {
    chartHeight: number;
    denseLegend?: boolean;
    veryDenseLegend?: boolean;
    timeZone?: string;
    solarForecast?: TrmnlSolarForecast;
}

export function renderEnergyChart(
    data: EnergyData[],
    options: EnergyChartOptions
): string {
    const start = Date.now();
    const height = Math.max(110, options.chartHeight);
    const denseLegend = Boolean(options.denseLegend);
    const veryDenseLegend = Boolean(options.veryDenseLegend);
    const forecast = options.solarForecast;
    const plot = energyPlot(data, height, forecast);
    if (!plot) return '';
    const {
        width, startTime, endTime, padding, chartWidth, getX, getY, yTicks, plotBottom, nowX,
        forecastPath, homePath, solarPath, batteryPath,
    } = plot;

    // Grid lines (kW)
    const gridLines = yTicks.map(v => {
        const y = getY(v);
        const stroke = v === 0 ? '#bbb' : '#eee';
        const strokeWidth = v === 0 ? '1.25' : '1';
        const yLabelX = padding.left - 4;
        return `<line x1="${padding.left}" y1="${y}" x2="${chartWidth + padding.left}" y2="${y}" stroke="${stroke}" stroke-width="${strokeWidth}" />
                    <text x="${yLabelX}" y="${y + 4}" font-family="${CHART_FONT_FAMILY}" font-size="13" font-weight="700" text-anchor="end">${v}</text>`;
    }).join('');

    // Time labels (Every 6 hours). Ensure 12am is visible early in the day.
    const renderHourLabels = buildHourLabelEntries(
        startTime,
        endTime,
        getX,
        padding.left,
        options.timeZone
    );
    const hourLabelY = height - 6;
    const hourLabelLayer = renderHourLabels
        .map((entry) => {
            const anchor = forecast && entry.x >= width - padding.right ? 'end' : entry.anchor;
            return `<text x="${entry.x}" y="${hourLabelY}" font-family="${CHART_FONT_FAMILY}" font-size="12" font-weight="700" text-anchor="${anchor}">${entry.label}</text>`;
        })
        .join('');

    const legendTextSizePx = veryDenseLegend ? 10 : (denseLegend ? 11 : 12);
    const legendSampleWidthPx = veryDenseLegend ? 10 : (denseLegend ? 12 : 14);
    const legendGroupGapPx = veryDenseLegend ? 8 : (denseLegend ? 10 : 12);
    const legendItemGapPx = veryDenseLegend ? 3 : 4;
    const legendTopPx = veryDenseLegend ? 4 : 6;
    const legendPadding = veryDenseLegend ? '1px 4px' : (denseLegend ? '1px 5px' : '2px 6px');
    const legendOverlay = `
            <div class="flex flex--row" style="position: absolute; top: ${legendTopPx}px; right: 8px; z-index: 2; background: white; padding: ${legendPadding}; border-radius: 2px; gap: ${legendGroupGapPx}px;">
                <div class="flex flex--row flex--center-y" style="gap: ${legendItemGapPx}px;">
                    <span style="display:inline-block; width: ${legendSampleWidthPx}px; border-top: 3px solid black;"></span>
                    <span class="value value--xsmall" style="line-height: 1; font-size: ${legendTextSizePx}px;">Solar</span>
                </div>
                <div class="flex flex--row flex--center-y" style="gap: ${legendItemGapPx}px;">
                    <span style="display:inline-block; width: ${legendSampleWidthPx}px; border-top: 1px solid black;"></span>
                    <span class="value value--xsmall" style="line-height: 1; font-size: ${legendTextSizePx}px;">Home</span>
                </div>
                <div class="flex flex--row flex--center-y" style="gap: ${legendItemGapPx}px;">
                    <span style="display:inline-block; width: ${legendSampleWidthPx}px; border-top: 1px dashed black;"></span>
                    <span class="value value--xsmall" style="line-height: 1; font-size: ${legendTextSizePx}px;">Battery</span>
                </div>${forecast ? `
                <div class="flex flex--row flex--center-y" style="gap: ${legendItemGapPx}px;">
                    <span aria-hidden="true" style="display:inline-block; width: ${legendSampleWidthPx}px; border-top: 2px dotted black;"></span>
                    <a href="${escapeHtml(forecast.attribution.url)}" class="value value--xsmall" style="line-height: 1; font-size: ${legendTextSizePx}px;">${escapeHtml(forecast.attribution.label)}</a>
                </div>` : ''}
            </div>
        `;

    const svg = `
            <div style="position: relative; width: 100%; height: 100%;">
            <svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" style="display: block;" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg"${forecast ? ` role="img" aria-label="Today's energy chart with solar forecast"` : ''}>
                <!-- Background and Grid -->
                <rect width="${width}" height="${height}" fill="none" />
                ${gridLines}

                <!-- Series -->${forecastPath ? `
                <path data-series="solar-forecast" d="${forecastPath}" fill="none" stroke="black" stroke-width="2" stroke-dasharray="0 5" stroke-linecap="round" vector-effect="non-scaling-stroke" />` : ''}${nowX === null ? '' : `
                <line x1="${nowX}" y1="${padding.top}" x2="${nowX}" y2="${plotBottom}" stroke="#777" stroke-width="1" />
                <text x="${nowX}" y="${plotBottom + 11}" font-size="10" text-anchor="middle">Now</text>`}
                <path d="${solarPath}" fill="none" stroke="black" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
                <path d="${homePath}" fill="none" stroke="black" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" />
                <path d="${batteryPath}" fill="none" stroke="black" stroke-width="1" stroke-dasharray="4,4" stroke-linecap="round" stroke-linejoin="round" />
                ${hourLabelLayer}
            </svg>
            ${legendOverlay}
            </div>
        `;
    const renderDuration = Date.now() - start;
    console.log(`[TrmnlRenderer] renderChart completed in ${renderDuration}ms`);
    return svg;
}
