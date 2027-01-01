import { embeddedRules } from './embedded-rules';
import artifact from './marginal-cost.generated.json';
import type { UsageData } from './energy-repo';
import { wattsToKilowatts } from './energy-utils';

export type MarginalCostBasis = 'sell' | 'buy' | 'neutral';

export interface MarginalCostResult {
    cycleNetExportKwh: number;
    marginalCost: number | null;
    basis: MarginalCostBasis;
}

const pricing = embeddedRules<{
    neutralKwh(): number;
    basis(balance: number, epsilon: number): 0 | 1 | 2;
    rate(basis: number, buy: number, sell: number): number;
}>(artifact);
const bases = ['neutral', 'buy', 'sell'] as const;
const DEFAULT_EPSILON_KWH = pricing.neutralKwh();

export function computeMarginalCost(
    usage: UsageData,
    epsilonKwh: number = DEFAULT_EPSILON_KWH
): MarginalCostResult {
    // UsageData.gridUsage is positive when importing, negative when exporting
    // (see EnergyRepo cost calc). Negate to get an export-positive value.
    const cycleNetExportKwh = -wattsToKilowatts(usage.gridUsage);
    const buyRate = usage.buyRate ?? 0;
    const sellRate = usage.sellRate ?? 0;

    const code = pricing.basis(cycleNetExportKwh, epsilonKwh);
    return { cycleNetExportKwh, marginalCost: pricing.rate(code, buyRate, sellRate), basis: bases[code] };
}
