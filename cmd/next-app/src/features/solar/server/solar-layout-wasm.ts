import { buildSiteTimeZone, callPWUsageCoreJson } from '@/lib/pwusage-core-wasm';
import type {
    SolarLayoutSample, SolarLayoutDetectInput, SolarLayoutDetectOutput, SolarLayoutReadinessInput,
    SolarDayClassificationOutput, SiteHistoryCheckpointEvalInput, SiteHistoryCheckpointEvalOutput,
} from '../contracts/layout';

function sampleBounds(samples: SolarLayoutSample[]): { start: number; end: number } {
    if (samples.length === 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        return { start: nowSec, end: nowSec };
    }
    let start = samples[0].timestampSec;
    let end = samples[0].timestampSec;
    for (const sample of samples) {
        if (sample.timestampSec < start) start = sample.timestampSec;
        if (sample.timestampSec > end) end = sample.timestampSec;
    }
    return { start, end };
}

export async function detectSolarLayoutWasm(input: SolarLayoutDetectInput): Promise<SolarLayoutDetectOutput> {
    const { start, end } = sampleBounds(input.samples);
    const siteTimeZone = buildSiteTimeZone(input.timeZone, start, end);
    return callPWUsageCoreJson('solar_layout_detect', {
        timestamps: input.samples.map(sample => sample.timestampSec),
        solarWh: input.samples.map(sample => sample.solarWh),
        latitude: input.latitude,
        longitude: input.longitude,
        siteTimeZone,
        detectedAt: input.detectedAtSec ?? null,
    });
}

export async function classifySolarDaysWasm(
    input: SolarLayoutReadinessInput,
): Promise<SolarDayClassificationOutput> {
    const { start, end } = sampleBounds(input.samples);
    const siteTimeZone = buildSiteTimeZone(input.timeZone, start, end);
    return callPWUsageCoreJson('solar_layout_classify_days', {
        timestamps: input.samples.map(sample => sample.timestampSec),
        solarWh: input.samples.map(sample => sample.solarWh),
        latitude: input.latitude,
        longitude: input.longitude,
        siteTimeZone,
    });
}

export async function evaluateHistoryCheckpointWasm(
    input: SiteHistoryCheckpointEvalInput,
): Promise<SiteHistoryCheckpointEvalOutput> {
    const response = await callPWUsageCoreJson<unknown, SiteHistoryCheckpointEvalOutput>(
        'site_history_checkpoint_eval',
        {
            checkedDays: input.checkedDays,
            sortedCheckedDays: input.sortedCheckedDays ?? null,
            lastAssessedCheckedDays: input.lastAssessedCheckedDays,
            detectedTargets: input.detectedTargets ?? null,
            clearDays: input.clearDays,
            producingDays: input.producingDays,
            hasLocation: input.hasLocation,
            layoutConfidence: input.layoutConfidence ?? null,
            lastDetectionResult: input.lastDetectionResult ?? null,
            atBound: input.atBound,
            recentDays: input.recentDays,
            initialCheckpointDays: input.initialCheckpointDays,
        },
    );
    return {
        sortDue: response.sortDue,
        detectionDue: response.detectionDue,
        reachedTargets: response.reachedTargets,
        finishReason: response.finishReason ?? null,
    };
}
