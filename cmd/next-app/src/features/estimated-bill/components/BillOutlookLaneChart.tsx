'use client';

import {
    ComposedChart,
    Line,
    ReferenceArea,
    ReferenceDot,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from 'recharts';
import type { OutlookLane } from '../presentation/outlook-lanes';

interface BillOutlookLaneChartProps {
    lane: OutlookLane;
    cycleStartMs: number;
    cycleEndMs: number;
    nowMs: number;
    selectedDateMs: number | null;
    selectedDotY: number | null;
    onSelectDate: (isoDate: string) => void;
}

export function BillOutlookLaneChart({
    lane,
    cycleStartMs,
    cycleEndMs,
    nowMs,
    selectedDateMs,
    selectedDotY,
    onSelectDate,
}: BillOutlookLaneChartProps) {
    const handlePointEvent = (state: { activeTooltipIndex?: unknown } | null | undefined) => {
        const activeIndex = typeof state?.activeTooltipIndex === 'number'
            ? state.activeTooltipIndex
            : -1;
        const point = activeIndex >= 0 ? lane.data[activeIndex] : undefined;
        if (point) {
            onSelectDate(point.isoDate);
        }
    };

    return (
        <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
                data={lane.data}
                syncId="bill-outlook"
                margin={{ top: 6, right: 6, bottom: 6, left: 6 }}
                onMouseMove={handlePointEvent}
                onClick={handlePointEvent}
            >
                <XAxis
                    dataKey="timeMs"
                    type="number"
                    domain={[cycleStartMs, cycleEndMs]}
                    hide
                />
                <YAxis domain={lane.yDomain} hide />
                <Tooltip content={() => null} />
                <ReferenceArea
                    y1={0}
                    y2={lane.yDomain[1]}
                    fill="#f97316"
                    fillOpacity={0.14}
                    ifOverflow="extendDomain"
                />
                <ReferenceArea
                    y1={lane.yDomain[0]}
                    y2={0}
                    fill="#22c55e"
                    fillOpacity={0.12}
                    ifOverflow="extendDomain"
                />
                <ReferenceLine
                    y={0}
                    stroke="#64748b"
                    strokeOpacity={0.6}
                    strokeWidth={1}
                />
                <Line
                    type="monotone"
                    dataKey="recordedKwh"
                    stroke="currentColor"
                    strokeWidth={2.5}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                />
                <Line
                    type="monotone"
                    dataKey="projectedKwh"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeDasharray="4 3"
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                />
                {Number.isFinite(nowMs) && nowMs >= cycleStartMs && nowMs < cycleEndMs ? (
                    <ReferenceLine
                        x={nowMs}
                        stroke="#64748b"
                        strokeDasharray="2 3"
                        label={{ value: 'Now', position: 'insideTopLeft', fontSize: 11, fill: '#64748b' }}
                    />
                ) : null}
                <ReferenceLine x={cycleEndMs} stroke="#64748b" strokeOpacity={0.6} />
                {selectedDateMs !== null && selectedDotY !== null ? (
                    <ReferenceLine
                        x={selectedDateMs}
                        stroke="currentColor"
                        strokeOpacity={0.5}
                    />
                ) : null}
                {selectedDateMs !== null && selectedDotY !== null ? (
                    <ReferenceDot
                        x={selectedDateMs}
                        y={selectedDotY}
                        r={4}
                        fill="currentColor"
                        stroke="none"
                    />
                ) : null}
            </ComposedChart>
        </ResponsiveContainer>
    );
}
