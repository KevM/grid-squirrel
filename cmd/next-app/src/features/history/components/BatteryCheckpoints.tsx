import { useMemo } from 'react';
import { batteryCheckpoints, type ChartClock, type ChartRows } from '../domain/power-chart';
import { BatteryGlyph } from './HistoryChartLabels';

interface Props {
    rows: ChartRows;
    clock: ChartClock;
    themeColors: { axis: string; text: string; soc: string };
    axisWidth: number;
    rightMargin: number;
}

export function BatteryCheckpoints({ rows, clock, themeColors, axisWidth, rightMargin }: Props) {
    const socCheckpoints = useMemo(() => batteryCheckpoints(rows, clock), [rows, clock]);
    const socMinTime = rows[0]?.time ?? 0;
    const socRange = Math.max(1, (rows.at(-1)?.time ?? socMinTime) - socMinTime);

    return (
        <div className="relative w-full h-[54px] mt-1">
            <div
                className="absolute top-1 bottom-0"
                style={{ left: `${axisWidth}px`, right: rightMargin }}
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
    );
}
