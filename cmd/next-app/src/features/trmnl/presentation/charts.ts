import type { EnergyData } from '@/lib/db-types';
import { energyToAveragePower, wattsToKilowatts, kilowattsToWatts } from '@/lib/energy-utils';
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
    const width = 760;
    const height = Math.max(110, options.chartHeight);
    const denseLegend = Boolean(options.denseLegend);
    const veryDenseLegend = Boolean(options.veryDenseLegend);
    const bottomPadding = height <= 175 ? 28 : 36;

    const forecast = options.solarForecast;
    if (data.length < 2 && !forecast) return '';

    const startTime = forecast?.todayStart.getTime() ?? data[0].timestamp.getTime();
    const endTime = forecast?.axisEnd.getTime() ?? data[data.length - 1].timestamp.getTime();
    const duration = Math.max(1, endTime - startTime);

    // Calculate scaling bounds (Convert 5-min Wh to average W)
    let maxValue = Math.max(1, kilowattsToWatts(forecast?.peakKw ?? 0));
    let minValue = 0;
    data.forEach(d => {
        const home = energyToAveragePower(d.load_power);
        const solar = energyToAveragePower(d.solar_power);
        const battery = energyToAveragePower(d.battery_power);
        maxValue = Math.max(maxValue, home, solar, battery);
        minValue = Math.min(minValue, home, solar, battery);
    });
    const hasNegative = minValue < 0;
    const maxPositiveKw = Math.max(0.1, wattsToKilowatts(maxValue));
    const minNegativeKw = Math.min(0, wattsToKilowatts(minValue));
    const yMaxKw = Math.max(1, Math.ceil(maxPositiveKw * 1.10));
    let yMinKw = 0;
    if (hasNegative) {
        // Keep negative headroom tight to observed discharge while avoiding extreme ranges.
        const negativeWithMargin = minNegativeKw * 1.15;
        const boundedNegative = Math.max(-5, negativeWithMargin);
        yMinKw = Math.floor(boundedNegative);
        if (yMinKw === 0) yMinKw = -1;
    }
    const yRangeKw = Math.max(0.1, yMaxKw - yMinKw);
    const yTicks = hasNegative
        ? (yMaxKw >= 2 ? [yMinKw, 0, Math.round(yMaxKw / 2), yMaxKw] : [yMinKw, 0, yMaxKw])
        : (yMaxKw >= 2 ? [0, Math.round(yMaxKw / 2), yMaxKw] : [0, yMaxKw]);

    const padding = {
        top: forecast ? 24 : 8,
        right: 10,
        bottom: bottomPadding,
        // Integer kW labels are intentionally short, so a fixed gutter is sufficient.
        left: 32
    };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    const getX = (ts: number) => padding.left + ((ts - startTime) / duration) * chartWidth;
    const getY = (w: number) => {
        const kw = wattsToKilowatts(w);
        return padding.top + ((yMaxKw - kw) / yRangeKw) * chartHeight;
    };
    // Series paths (5-min intervals - convert Wh to Average W)
    const powerPath = (field: 'load_power' | 'solar_power' | 'battery_power') => data.map((d, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(d.timestamp.getTime())} ${getY(energyToAveragePower(d[field]))}`
    ).join(' ');
    const homePath = powerPath('load_power');
    const solarPath = powerPath('solar_power');
    const batteryPath = powerPath('battery_power');
    const forecastPath = forecast?.points.map((point, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(point.t).toFixed(2)} ${getY(kilowattsToWatts(point.kw)).toFixed(2)}`
    ).join(' ');
    const nowX = forecast && forecast.now.getTime() < endTime ? getX(forecast.now.getTime()) : null;
    const plotBottom = height - padding.bottom;

    // Grid lines (kW)
    const gridLines = yTicks.map(v => {
        const y = getY(kilowattsToWatts(v)); // v is in kW, convert to Average W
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
