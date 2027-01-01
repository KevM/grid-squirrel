import { computeSmartShiftBarGeometry, GEOMETRY_CONSTANTS } from './bar-geometry';
import { SMART_SHIFT_COPY, type SmartShiftChoiceID, type SmartShiftVerdict } from './presentation-model';

const { cutSlant: CUT_SLANT, cutGap: CUT_GAP, stumpHeight: STUMP_HEIGHT } = GEOMETRY_CONSTANTS;
const LABEL_BAND_HEIGHT = 40;
export const SVG_WIDTH = 560;
export const PLOT_LEFT = 62;
export const PLOT_RIGHT = SVG_WIDTH - 12;
const PLOT_HEIGHT = 220;

function tornStumpPath(x: number, width: number, zeroY: number, isAboveZero: boolean): string {
    if (isAboveZero) {
        // Sits flush ON zeroY, rising upward; diagonal cut rises left-to-right.
        const leftTop = zeroY - STUMP_HEIGHT + CUT_SLANT;
        const rightTop = zeroY - STUMP_HEIGHT;
        return `M ${x} ${zeroY} L ${x} ${leftTop} L ${x + width} ${rightTop} L ${x + width} ${zeroY} Z`;
    }
    // Hangs flush FROM zeroY, extending downward; diagonal cut rises left-to-right.
    const leftBottom = zeroY + STUMP_HEIGHT;
    const rightBottom = zeroY + STUMP_HEIGHT - CUT_SLANT;
    return `M ${x} ${zeroY} L ${x + width} ${zeroY} L ${x + width} ${rightBottom} L ${x} ${leftBottom} Z`;
}

function tornBaseStubPath(
    x: number,
    width: number,
    zeroY: number,
    baseRange: [number, number],
    isAboveZero: boolean,
): string {
    const [baseTop, baseBottom] = baseRange;
    if (isAboveZero) {
        // Parallel diagonal bottom edge separated from stump by CUT_GAP; flat top at baseTop.
        const leftBottom = zeroY - STUMP_HEIGHT + CUT_SLANT - CUT_GAP;
        const rightBottom = zeroY - STUMP_HEIGHT - CUT_GAP;
        return `M ${x} ${baseTop} L ${x + width} ${baseTop} L ${x + width} ${rightBottom} L ${x} ${leftBottom} Z`;
    }
    // Parallel diagonal top edge separated from stump by CUT_GAP; flat bottom at baseBottom.
    const leftTop = zeroY + STUMP_HEIGHT + CUT_GAP;
    const rightTop = zeroY + STUMP_HEIGHT - CUT_SLANT + CUT_GAP;
    return `M ${x} ${leftTop} L ${x + width} ${rightTop} L ${x + width} ${baseBottom} L ${x} ${baseBottom} Z`;
}

function barColumnLayout(count: number, left: number, right: number): {
    barWidth: number;
    centerOf: (index: number) => number;
} {
    const safeCount = Math.max(1, count);
    const spanWidth = Math.max(1, right - left);
    const columnWidth = spanWidth / safeCount;
    const barWidth = Math.max(44, Math.min(104, columnWidth * 0.56));
    return {
        barWidth,
        centerOf: (index: number) => left + columnWidth * index + columnWidth / 2,
    };
}

export function bankChartModel(
    verdict: Pick<SmartShiftVerdict, 'rateBars' | 'slot' | 'isNow' | 'choices'>,
    selectedChoice: SmartShiftChoiceID,
    tappedPeriodKey: string | null,
) {
    const geometry = computeSmartShiftBarGeometry(
        verdict.rateBars,
        verdict.slot,
        PLOT_HEIGHT,
        selectedChoice,
    );

    const bars = verdict.rateBars;
    const { barWidth, centerOf } = barColumnLayout(bars.length, PLOT_LEFT, PLOT_RIGHT);

    const isOnlyNow = verdict.isNow && verdict.choices.length <= 1;
    let lowestPlotY = geometry.zeroY;
    const columns = bars.map((bar, index) => {
        const geom = geometry.bars[bar.periodKey];
        const state = bar[selectedChoice];
        const isTapped = tappedPeriodKey === bar.periodKey;
        const cx = centerOf(index);
        const barX = cx - barWidth / 2;
        const above = bar.baselinePosition > 0;
        const [baseTop, baseBottom] = geom.baseRange;
        const [blockTop, blockBottom] = geom.blockRange;
        lowestPlotY = Math.max(lowestPlotY, baseBottom, blockBottom, geom.stumpRange?.[1] ?? geometry.zeroY);
        const slot = selectedChoice === 'now' && verdict.slot?.periodKey === bar.periodKey && geom.slotRange
            ? {
                label: verdict.slot.label,
                top: geom.slotRange[0],
                height: Math.max(GEOMETRY_CONSTANTS.minimumSlotHeight, geom.slotRange[1] - geom.slotRange[0]),
                labelY: (geom.slotRange[0] + geom.slotRange[1]) / 2 + 4,
            } : null;
        return {
            bar, state, isTapped, cx, barX, baseTop, blockTop, slot,
            baseHeight: Math.max(0, baseBottom - baseTop),
            blockHeight: state.runKwh > 0 ? Math.max(GEOMETRY_CONSTANTS.minimumBlockHeight, blockBottom - blockTop) : 0,
            totalLabelY: Math.max(14, geom.totalLabelY),
            torn: geom.isTorn ? {
                stump: tornStumpPath(barX, barWidth, geometry.zeroY, above),
                stub: tornBaseStubPath(barX, barWidth, geometry.zeroY, geom.baseRange, above),
            } : null,
        };
    });
    const nameLabelY = lowestPlotY + 20;
    const svgHeight = Math.ceil(Math.max(geometry.height, lowestPlotY) + LABEL_BAND_HEIGHT);

    let active = tappedPeriodKey ? columns.find(column => column.isTapped) : undefined;
    if (!active && isOnlyNow && columns.length) {
        active = columns.reduce((best, column) => column.bar.now.runKwh > best.bar.now.runKwh ? column : best);
    }
    const tappedExplanation = active?.state.explanation ?? (isOnlyNow ? null : SMART_SHIFT_COPY.barHint);
    return { columns, barWidth, zeroY: geometry.zeroY, nameLabelY, svgHeight, tappedExplanation };
}

export type BankChartModel = ReturnType<typeof bankChartModel>;
