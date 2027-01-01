import type { HistoryPowerPoint } from '../domain/history-chart';
import { powerSeries, type chartClock } from '../domain/power-chart';

interface CustomTickProps {
    x?: number;
    y?: number;
    payload?: { value: number };
    themeColors: { axis: string; text: string };
}

interface ThemeColors {
    gridLines: string;
    axis: string;
    cursor: string;
    text: string;
    solar: string;
    battery: string;
    soc: string;
    load: string;
    grid: string;
}

interface TooltipProps {
    active?: boolean;
    payload?: {
        payload: HistoryPowerPoint & {
            batterySoc?: number | null;
            batterySocInterpolated?: number | null;
        };
    }[];
    label?: string | number;
    isDarkMode?: boolean;
    themeColors: ThemeColors;
}

export function BatteryGlyph({ level, color, stroke }: { level: number; color: string; stroke: string }) {
    const clamped = Math.max(0, Math.min(100, level));
    const fillWidth = (clamped / 100) * 14;
    return (
        <svg width="22" height="13" viewBox="0 0 22 13" aria-hidden="true">
            <rect x="1" y="1.5" width="16" height="10" rx="1.8" fill="none" stroke={stroke} strokeWidth="1.4" />
            <rect x="17.5" y="4" width="3" height="5" rx="1" fill={stroke} />
            <rect x="2.5" y="3" width={fillWidth} height="7" rx="0.8" fill={color} />
        </svg>
    );
}

export const TooltipContent = ({
    active,
    payload,
    label,
    isDarkMode = true,
    themeColors,
    timeZone,
}: TooltipProps & { timeZone?: string }) => {
    if (active && payload && payload.length) {
        const time = Number(label);
        const options: Intl.DateTimeFormatOptions = {
            hour: '2-digit',
            minute: '2-digit',
            timeZone,
        };
        const dateOptions: Intl.DateTimeFormatOptions = {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone,
        };
        const timeStr = new Intl.DateTimeFormat([], options).format(time);
        const dateStr = new Intl.DateTimeFormat([], dateOptions).format(time);

        const colors = {
            bg: isDarkMode ? 'rgba(17, 24, 39, 1)' : 'rgba(255, 255, 255, 1)',
            border: isDarkMode ? '#374151' : '#e5e7eb',
            text: isDarkMode ? '#f3f4f6' : '#111827',
            subText: isDarkMode ? '#d1d5db' : '#374151',
            dateText: isDarkMode ? '#9ca3af' : '#6b7280',
        };

        return (
            <div
                className="rounded-xl shadow-2xl z-50 min-w-[200px]"
                style={{
                    backgroundColor: colors.bg,
                    border: `1px solid ${colors.border}`,
                    padding: '12px',
                    color: colors.text,
                }}
            >
                <div className="flex justify-between items-start mb-3 border-b pb-2" style={{ borderColor: colors.border }}>
                    <div>
                        <p style={{ color: colors.subText, fontWeight: 500 }}>{timeStr}</p>
                        <p style={{ color: colors.dateText, fontSize: '10px' }}>{dateStr}</p>
                    </div>
                </div>

                {powerSeries.map(({ series, dataKey, label }) => {
                    const watts = payload[0].payload[dataKey];
                    if (watts === undefined) return null;
                    const color = themeColors[series];
                    return (
                        <div key={series} className="flex items-center justify-between gap-4 mb-1">
                            <span style={{ color }}>{label}</span>
                            <span style={{ color, fontWeight: 'bold', fontSize: '14px' }}>{(watts / 1000).toFixed(2)} kW</span>
                        </div>
                    );
                })}
                {typeof payload[0].payload.batterySocInterpolated === 'number' && (
                    <div className="flex items-center justify-between gap-4 mb-1">
                        <span style={{ color: themeColors.battery }}>Battery SoC</span>
                        <span style={{ color: themeColors.battery, fontWeight: 'bold', fontSize: '14px' }}>{payload[0].payload.batterySocInterpolated.toFixed(1)}%</span>
                    </div>
                )}
            </div>
        );
    }
    return null;
};

export const CustomTick = ({
    x,
    y,
    payload,
    themeColors,
    clock,
}: CustomTickProps & { clock: ReturnType<typeof chartClock> }) => {
    if (!payload || x === undefined || y === undefined) return null;
    const time = payload.value;
    const { minute, isMajor } = clock.tick(time);
    if (minute !== 0) return null;
    const label = isMajor ? clock.label(time) : null;
    const lineHeight = isMajor ? 10 : 5;
    const lineOpacity = isMajor ? 0.6 : 0.2;


    return (
        <g transform={`translate(${x},${y})`}>
            <line x1={0} y1={0} x2={0} y2={lineHeight} stroke={themeColors.axis} strokeOpacity={lineOpacity} />
            {label && (
                <text
                    x={0}
                    y={lineHeight + 12}
                    textAnchor="middle"
                    fill={themeColors.text}
                    fontSize={10}
                    fontWeight="normal"
                >
                    {label}
                </text>
            )}
        </g>
    );
};
