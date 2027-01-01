import { buildSiteTimeZone, callPWUsageCoreJson } from '@/lib/pwusage-core-wasm';
import type {
    SmartShiftEvaluateInput, SmartShiftEvaluateOutput,
    SmartShiftCarEstimateInput, SmartShiftCarEstimateOutput,
} from '../contracts';

export async function evaluateSmartShiftWasm(
    input: SmartShiftEvaluateInput,
): Promise<SmartShiftEvaluateOutput> {
    const startSec = Math.min(input.nowSec, input.balanceSourceTimeSec ?? input.nowSec);
    let endSec = Math.max(input.nowSec, input.billingCycleEndSec);
    for (const interval of input.intervals ?? []) {
        if (interval.periodEnd > endSec) endSec = interval.periodEnd;
    }
    const siteTimeZone = buildSiteTimeZone(input.timeZone, startSec, endSec);
    return callPWUsageCoreJson<unknown, SmartShiftEvaluateOutput>(
        'smart_shift_evaluate',
        {
            now: input.nowSec,
            timing: input.timing,
            forecastAvailable: input.forecastAvailable,
            intervals: input.intervals ?? null,
            context: input.context ?? null,
            balanceSourceTime: input.balanceSourceTimeSec ?? null,
            billingCycleEnd: input.billingCycleEndSec,
            currencyCode: input.currencyCode,
            siteTimeZone,
            profiles: input.profiles,
        },
    );
}


export async function estimateCarChargeWasm(
    input: SmartShiftCarEstimateInput,
): Promise<SmartShiftCarEstimateOutput> {
    return callPWUsageCoreJson('smart_shift_car_estimate', {
        capacityKwh: input.capacityKwh,
        initialStateOfCharge: input.initialStateOfCharge,
        targetStateOfCharge: input.targetStateOfCharge,
        chargingLevel: input.chargingLevel,
        snapStatesOfCharge: input.snapStatesOfCharge ?? false,
    });
}
