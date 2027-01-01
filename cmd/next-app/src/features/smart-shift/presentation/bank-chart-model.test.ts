import { describe, expect, it } from 'vitest';
import { bankChartModel } from './bank-chart-model';
import { SMART_SHIFT_COPY, type SmartShiftBar } from './presentation-model';

function bar(periodKey: string, baselinePosition: number, runKwh: number): SmartShiftBar {
    function state(amount: number) {
        const totalPosition = baselinePosition + amount;
        return {
            runKwh: amount, runLabel: null, totalPosition, total: String(totalPosition),
            explanation: `${periodKey} uses ${amount}`,
        };
    }
    return {
        periodKey, baselinePosition, name: periodKey, rate: '10¢', buyRate: 0.1,
        now: state(runKwh), recommended: state(0),
    };
}

const verdict = {
    rateBars: [bar('peak', 40, 1), bar('off', -20, 3)],
    slot: { periodKey: 'off', extraKwh: 0.1, label: 'Save', accessibilityLabel: 'Save now' },
    isNow: false, choices: [],
};

describe('bank chart model', () => {
    it('shows the savings target only on the matching Now column', () => {
        const now = bankChartModel(verdict, 'now', null);
        expect(now.columns[0].slot).toBeNull();
        expect(now.columns[1].slot).toMatchObject({ label: 'Save', height: 22 });
        expect(now.tappedExplanation).toBe(SMART_SHIFT_COPY.barHint);
        const recommended = bankChartModel(verdict, 'recommended', 'off');
        expect(recommended.columns[1]).toMatchObject({ isTapped: true, slot: null, blockHeight: 0 });
        expect(recommended.tappedExplanation).toBe('off uses 0');
    });

    it('defaults to the largest current run without marking it selected and honors a tap', () => {
        const only = { ...verdict, isNow: true, slot: null };
        const stale = bankChartModel(only, 'now', 'removed');
        expect(stale.tappedExplanation).toBe('off uses 3');
        expect(stale.columns.some(column => column.isTapped)).toBe(false);
        expect(bankChartModel(only, 'now', 'peak').tappedExplanation).toBe('peak uses 1');
        expect(bankChartModel({ ...only, rateBars: [] }, 'now', null).tappedExplanation).toBeNull();
    });

    it('anchors torn banks on opposite sides of zero and keeps names below both', () => {
        const { columns, zeroY, nameLabelY, svgHeight } = bankChartModel(verdict, 'now', null);
        for (const column of columns) {
            expect(column.torn?.stump).toMatch(`M ${column.barX} ${zeroY} `);
            expect(nameLabelY).toBeGreaterThan(column.baseTop + column.baseHeight);
        }
        expect(columns[0].baseTop + columns[0].baseHeight).toBeLessThan(zeroY);
        expect(columns[1].baseTop).toBeGreaterThan(zeroY);
        expect(svgHeight).toBeGreaterThan(nameLabelY + 14);
    });
});
