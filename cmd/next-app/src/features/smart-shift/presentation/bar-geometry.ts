import { type SmartShiftChoiceID, type SmartShiftBar, type SmartShiftSlot } from './presentation-model';

export interface SmartShiftBarGeometryResult {
    height: number;
    zeroY: number;
    pointsPerKwh: number;
    tornKeys: Set<string>;
    bars: Record<
        string,
        {
            isTorn: boolean;
            baseRange: [number, number];
            stumpRange: [number, number] | null;
            blockRange: [number, number];
            slotRange: [number, number] | null;
            totalLabelY: number;
            nameTop: number;
        }
    >;
}

const GEOMETRY_CONSTANTS = {
    minimumSlotHeight: 22,
    minimumBlockHeight: 3,
    maximumPointsPerKwh: 8,
    tearThreshold: 1.5,
    stumpHeight: 20,
    cutSlant: 12,
    cutGap: 6,
    tornLift: 46,
    headroom: 42,
    totalLabelRoom: 20,
    bottomInset: 2,
    nameGap: 5,
} as const;

function barSpan(bar: SmartShiftBar, slot: SmartShiftSlot | null): number {
    const slotTop = slot?.periodKey === bar.periodKey ? bar.now.runKwh + slot.extraKwh : 0;
    return Math.max(bar.now.runKwh, bar.recommended.runKwh, slotTop);
}

export function computeSmartShiftBarGeometry(
    bars: SmartShiftBar[],
    slot: SmartShiftSlot | null,
    plotHeight = 220,
    activeChoice: SmartShiftChoiceID = 'recommended',
): SmartShiftBarGeometryResult {
    const spans = new Map<string, number>();
    let maxSpan = 0;
    for (const bar of bars) {
        const s = barSpan(bar, slot);
        spans.set(bar.periodKey, s);
        if (s > maxSpan) maxSpan = s;
    }

    const tornKeys = new Set<string>();
    for (const bar of bars) {
        if (maxSpan > 0 && Math.abs(bar.baselinePosition) > maxSpan * GEOMETRY_CONSTANTS.tearThreshold) {
            tornKeys.add(bar.periodKey);
        }
    }

    const above: Array<{ kwh: number; points: number }> = [{ kwh: 0, points: 0 }];
    const below: Array<{ kwh: number; points: number }> = [{ kwh: 0, points: 0 }];
    for (const bar of bars) {
        const span = spans.get(bar.periodKey) ?? 0;
        if (!tornKeys.has(bar.periodKey)) {
            above.push({ kwh: Math.max(0, bar.baselinePosition + span), points: 0 });
            below.push({ kwh: Math.max(0, -bar.baselinePosition), points: 0 });
        } else if (bar.baselinePosition > 0) {
            above.push({ kwh: span, points: GEOMETRY_CONSTANTS.tornLift });
        } else {
            below.push({ kwh: span, points: GEOMETRY_CONSTANTS.tornLift });
        }
    }

    const available = Math.max(plotHeight - GEOMETRY_CONSTANTS.headroom - GEOMETRY_CONSTANTS.bottomInset, 1);
    let scale: number = GEOMETRY_CONSTANTS.maximumPointsPerKwh;
    for (const top of above) {
        for (const bottom of below) {
            if (top.kwh + bottom.kwh > 0) {
                scale = Math.min(scale, Math.max(available - top.points - bottom.points, 1) / (top.kwh + bottom.kwh));
            }
        }
    }

    const upward = Math.max(...above.map(r => r.kwh * scale + r.points));
    const downward = Math.max(...below.map(r => r.kwh * scale + r.points));
    const zeroY = GEOMETRY_CONSTANTS.headroom + upward;
    const height = GEOMETRY_CONSTANTS.headroom + upward + downward + GEOMETRY_CONSTANTS.bottomInset;

    const yFor = (position: number, bar: SmartShiftBar): number => {
        if (!tornKeys.has(bar.periodKey)) {
            return zeroY - position * scale;
        }
        const baseline = bar.baselinePosition;
        if (baseline > 0) {
            return zeroY - GEOMETRY_CONSTANTS.tornLift - (position - baseline) * scale;
        }
        const top = baseline + (spans.get(bar.periodKey) ?? 0);
        return zeroY + GEOMETRY_CONSTANTS.tornLift + (top - position) * scale;
    };

    const barGeometries: SmartShiftBarGeometryResult['bars'] = {};
    for (const bar of bars) {
        const isTorn = tornKeys.has(bar.periodKey);
        const end = yFor(bar.baselinePosition, bar);
        const tear = GEOMETRY_CONSTANTS.stumpHeight - GEOMETRY_CONSTANTS.cutSlant + GEOMETRY_CONSTANTS.cutGap;
        const baseRange: [number, number] = !isTorn
            ? [Math.min(zeroY, end), Math.max(zeroY, end)]
            : bar.baselinePosition > 0
              ? [end, zeroY - tear]
              : [zeroY + tear, end];

        const stumpRange: [number, number] | null = !isTorn
            ? null
            : bar.baselinePosition > 0
              ? [zeroY - GEOMETRY_CONSTANTS.stumpHeight, zeroY]
              : [zeroY, zeroY + GEOMETRY_CONSTANTS.stumpHeight];

        const state = activeChoice === 'now' ? bar.now : bar.recommended;
        const blockBottom = yFor(bar.baselinePosition, bar);
        const blockTopRaw = yFor(state.totalPosition, bar);
        const blockTop = state.runKwh > 0 ? Math.min(blockTopRaw, blockBottom - GEOMETRY_CONSTANTS.minimumBlockHeight) : blockBottom;
        const blockRange: [number, number] = [blockTop, blockBottom];

        let slotRange: [number, number] | null = null;
        if (slot && slot.periodKey === bar.periodKey) {
            const slotBottom = yFor(bar.now.totalPosition, bar);
            const slotTop = Math.min(
                yFor(bar.now.totalPosition + slot.extraKwh, bar),
                slotBottom - GEOMETRY_CONSTANTS.minimumSlotHeight,
            );
            slotRange = [Math.max(0, slotTop), slotBottom];
        }

        const showSlot = activeChoice === 'now' && slotRange !== null;
        const totalLabelY =
            Math.min(zeroY, blockRange[0], showSlot && slotRange ? slotRange[0] : Infinity) -
            GEOMETRY_CONSTANTS.totalLabelRoom / 2;
        const nameTop = Math.max(zeroY, baseRange[1], end) + GEOMETRY_CONSTANTS.nameGap;

        barGeometries[bar.periodKey] = {
            isTorn,
            baseRange,
            stumpRange,
            blockRange,
            slotRange,
            totalLabelY,
            nameTop,
        };
    }

    return {
        height,
        zeroY,
        pointsPerKwh: scale,
        tornKeys,
        bars: barGeometries,
    };
}
