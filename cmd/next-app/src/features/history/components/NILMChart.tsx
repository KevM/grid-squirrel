'use client';

import React from 'react';
import {
    LineChart,
    Line,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
} from 'recharts';
import { energyHex } from '@/lib/energy-colors';

import type { HistoryPowerPoint } from '../domain/history-chart';

import { chartRows, chartClock, hourTicks, batteryCheckpoints, powerSeries } from '../domain/power-chart';
import { BatteryGlyph, CustomTick, TooltipContent } from './HistoryChartLabels';

interface NILMChartProps {
    data: HistoryPowerPoint[];
    isDarkMode?: boolean;
    siteTimezone?: string;
    displayMode?: 'SITE' | 'BROWSER';
    emptyMessage?: string;
}

export default function NILMChart({
    data,
    isDarkMode = true,
    siteTimezone,
    displayMode,
    emptyMessage = 'Nothing to chart for this day.',
}: NILMChartProps) {
    const [isCompactSocView, setIsCompactSocView] = React.useState(false);
    const [visibleSeries, setVisibleSeries] = React.useState({
        load: true,
        solar: true,
        battery: true,
        grid: true,
    });

    const toggleSeries = (key: keyof typeof visibleSeries) => {
        setVisibleSeries(prev => {
            if (prev[key] && Object.values(prev).filter(Boolean).length <= 1) {
                return prev;
            }
            return { ...prev, [key]: !prev[key] };
        });
    };

    const isToggleDisabled = (key: keyof typeof visibleSeries) => {
        return visibleSeries[key] && Object.values(visibleSeries).filter(Boolean).length <= 1;
    };

    React.useEffect(() => {
        const media = window.matchMedia('(max-width: 1024px)');
        const update = () => setIsCompactSocView(media.matches);
        update();
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);

    const sharedYAxisWidth = 72;
    const sharedChartMargin = { top: 0, right: 10, left: 0, bottom: 0 };

    const themeColors = React.useMemo(() => ({
        gridLines: isDarkMode ? '#374151' : '#e5e7eb',
        axis: isDarkMode ? '#9CA3AF' : '#6B7280',
        cursor: isDarkMode ? '#6B7280' : '#9CA3AF',
        text: isDarkMode ? '#9CA3AF' : '#6B7280',
        solar: energyHex('solar', isDarkMode),
        battery: energyHex('battery', isDarkMode),
        soc: isDarkMode ? '#86efac' : '#166534',
        load: energyHex('load', isDarkMode),
        grid: energyHex('grid', isDarkMode),
    }), [isDarkMode]);

    const timeZone = displayMode === 'SITE' && siteTimezone ? siteTimezone : undefined;
    const clock = React.useMemo(() => chartClock(timeZone), [timeZone]);
    const formattedData = React.useMemo(() => chartRows(data), [data]);
    const xAxisTicks = React.useMemo(() => hourTicks(formattedData, clock), [formattedData, clock]);
    const socCheckpoints = React.useMemo(() => batteryCheckpoints(formattedData, clock), [formattedData, clock]);

    if (!data || data.length === 0) {
        return (
            <div className="w-full h-[500px] flex items-center justify-center rounded-xl border bg-gray-50 border-gray-200 text-gray-600 dark:bg-gray-900/50 dark:border-gray-800 dark:text-gray-400">
                {emptyMessage}
            </div>
        );
    }

    const socMinTime = formattedData[0]?.time ?? 0;
    const socMaxTime = formattedData[formattedData.length - 1]?.time ?? socMinTime;
    const socRange = Math.max(1, socMaxTime - socMinTime);

    return (
        <div className="w-full h-full">
            <div role="group" aria-label="Chart series" className="flex flex-wrap items-center gap-4 mb-4 text-xs font-medium select-none">
                {powerSeries.map(({ series, label }) => (
                    <button
                        tabIndex={0}
                        key={series}
                        type="button"
                        aria-pressed={visibleSeries[series]}
                        // The last visible series cannot be turned off; it stays focusable.
                        aria-disabled={isToggleDisabled(series) || undefined}
                        className={`flex items-center gap-2 rounded cursor-pointer transition-opacity ${visibleSeries[series] ? 'opacity-100' : 'opacity-60 hover:opacity-80'} ${isToggleDisabled(series) ? 'cursor-not-allowed' : ''}`}
                        onClick={() => {
                            if (!isToggleDisabled(series)) toggleSeries(series);
                        }}
                    >
                        <span
                            aria-hidden="true"
                            className={`w-3 h-3 rounded-full ${visibleSeries[series] ? '' : 'ring-1 ring-offset-1 ring-offset-transparent'}`}
                            style={{
                                backgroundColor: visibleSeries[series] ? themeColors[series] : 'transparent',
                                borderColor: themeColors[series],
                                borderWidth: visibleSeries[series] ? 0 : 1,
                            }}
                        />
                        <span className={visibleSeries[series] ? '' : 'line-through'} style={{ color: themeColors.text }}>{label}</span>
                    </button>
                ))}
            </div>

            <div style={{ width: '100%', height: 520 }}>
                <style>{`
                /* Hide the outline a mouse click leaves, never the keyboard focus ring. */
                .recharts-wrapper :focus:not(:focus-visible), .recharts-wrapper:focus:not(:focus-visible) {
                    outline: none !important;
                }
            `}</style>
                <ResponsiveContainer width="100%" height="82%">
                    <LineChart
                        data={formattedData}
                        syncId="history-power-and-soc"
                        margin={sharedChartMargin}
                    >
                        <CartesianGrid strokeDasharray="3 3" stroke={themeColors.gridLines} vertical={false} />
                        <XAxis
                            dataKey="time"
                            type="number"
                            domain={['dataMin', 'dataMax']}
                            ticks={xAxisTicks}
                            tick={<CustomTick themeColors={themeColors} clock={clock} />}
                            interval={0}
                            stroke={themeColors.axis}
                            height={40}
                        />
                        <YAxis
                            stroke={themeColors.axis}
                            tickFormatter={(val) => `${(val / 1000).toFixed(1)} kW`}
                            width={sharedYAxisWidth}
                        />

                        <Tooltip
                            content={<TooltipContent isDarkMode={isDarkMode} themeColors={themeColors} timeZone={timeZone} />}
                            cursor={{ stroke: themeColors.cursor, strokeWidth: 1, strokeDasharray: '3 3' }}
                            wrapperStyle={{ outline: 'none' }}
                        />
                        {powerSeries.map(({ series, dataKey, name }) => (
                            <Line
                                key={series}
                                type="linear"
                                dataKey={dataKey}
                                name={name}
                                stroke={themeColors[series]}
                                dot={false}
                                strokeWidth={2}
                                hide={!visibleSeries[series]}
                                isAnimationActive={false}
                            />
                        ))}
                    </LineChart>
                </ResponsiveContainer>
                {isCompactSocView ? (
                    <div className="relative w-full h-[54px] mt-1">
                        <div
                            className="absolute top-1 bottom-0"
                            style={{ left: `${sharedYAxisWidth}px`, right: '10px' }}
                        >
                            {socCheckpoints.map((cp, idx) => {
                                const marker = cp.delta === null ? '' : (cp.delta >= 0 ? '▲' : '▼');
                                const markerColor = cp.delta === null ? themeColors.text : (cp.delta >= 0 ? themeColors.soc : '#b91c1c');
                                const isFirst = idx === 0;
                                const isLast = idx === socCheckpoints.length - 1;
                                const xTransform = isFirst ? 'none' : (isLast ? 'translateX(-100%)' : 'translateX(-50%)');
                                return (
                                    <div
                                        key={`${cp.timestamp}-${idx}`}
                                        className="absolute"
                                        style={{
                                            left: `${((cp.timestamp - socMinTime) / socRange) * 100}%`,
                                            top: '2px',
                                            transform: xTransform,
                                        }}
                                    >
                                        <div className="flex flex-col items-center gap-0.5">
                                            <BatteryGlyph level={cp.soc} color={themeColors.soc} stroke={themeColors.axis} />
                                            <div className="text-[10px] leading-none" style={{ color: themeColors.text }}>{Math.round(cp.soc)}%</div>
                                            {marker && (
                                                <div className="text-[9px] leading-none" style={{ color: markerColor }}>{marker}</div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : (
                    <ResponsiveContainer width="100%" height="18%">
                        <LineChart data={formattedData} syncId="history-power-and-soc" margin={sharedChartMargin}>
                            <defs>
                                <linearGradient id="socFillGradient" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={themeColors.soc} stopOpacity={0.28} />
                                    <stop offset="100%" stopColor={themeColors.soc} stopOpacity={0.03} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke={themeColors.gridLines} vertical={false} />
                            <XAxis dataKey="time" type="number" domain={['dataMin', 'dataMax']} hide />
                            <YAxis
                                stroke={themeColors.axis}
                                domain={[0, 103]}
                                ticks={[0, 100]}
                                tickFormatter={(val) => `${val}%`}
                                width={sharedYAxisWidth}
                            />
                            <ReferenceLine
                                y={50}
                                stroke={themeColors.axis}
                                strokeDasharray="4 4"
                                strokeOpacity={0.35}
                            />
                            <Area
                                type="monotone"
                                dataKey="batterySocInterpolated"
                                stroke="none"
                                fill="url(#socFillGradient)"
                                isAnimationActive={false}
                            />
                            <Line
                                type="monotone"
                                dataKey="batterySocInterpolated"
                                name="Battery SoC (%)"
                                stroke={themeColors.soc}
                                dot={false}
                                strokeWidth={1.85}
                                connectNulls={true}
                                isAnimationActive={false}
                            />
                        </LineChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
}
