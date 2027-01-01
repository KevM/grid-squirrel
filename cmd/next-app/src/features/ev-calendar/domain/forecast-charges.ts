import type { EvCalendarBillSummaryDTO, PlannedChargeSessionDTO, VehicleChargePlanDTO } from '../contracts/forecast';

// Only planner output has this layout. The client adapter moves stop-dependent
// sessions out of the legacy charge slots after billing and timeline projection.
export function plannedSessions(plan: VehicleChargePlanDTO): PlannedChargeSessionDTO[] {
    return [plan.charge1, plan.charge2, ...plan.additionalCharges ?? []]
        .filter((charge): charge is PlannedChargeSessionDTO => charge !== null);
}

const roundOne = (n: number) => Math.round(n * 10) / 10;
const roundTwo = (n: number) => Math.round(n * 100) / 100;

// Legacy iOS treats charge1 as sufficient and independently lists charge2 in details.
// Expose only the ordinary prefix there. Stop-dependent windows must stay together
// for modern clients, ordered after any ordinary sessions. Bill the original plan.
function forForecastClients(plan: VehicleChargePlanDTO): VehicleChargePlanDTO {
    const firstStop = plan.charge1?.needsChargingStop ? plan.charge1 : null;
    const secondStop = plan.charge2?.needsChargingStop ? plan.charge2 : null;
    if (!firstStop && !secondStop) return plan;
    return {
        ...plan,
        ...(firstStop ? { status: 'exceeds_capacity' as const, stopCharge: firstStop, charge1: null } : {}),
        mode: firstStop ? null : 'single_big_charge',
        charge2: null,
        additionalCharges: [...(plan.charge2 ? [plan.charge2] : []), ...plan.additionalCharges ?? []],
    };
}

function summarizeBillImpact(vehicles: readonly VehicleChargePlanDTO[], currencyCode: string): EvCalendarBillSummaryDTO {
    let totalPlannedWallKwh = 0;
    let totalEstimatedCost = 0;
    let totalExportCushionKwh = 0;
    let totalGridKwh = 0;
    let hasPlannedCharges = false;

    for (const vehicle of vehicles) {
        for (const charge of plannedSessions(vehicle)) {
            hasPlannedCharges = true;
            totalPlannedWallKwh += charge.wallKwh;
            totalEstimatedCost += charge.estimatedCost;
            totalExportCushionKwh += charge.exportCushionKwh;
            totalGridKwh += charge.gridKwh;
        }
    }

    return {
        hasPlannedCharges,
        totalPlannedWallKwh: roundOne(totalPlannedWallKwh),
        totalEstimatedCost: roundTwo(totalEstimatedCost),
        totalExportCushionKwh: roundOne(totalExportCushionKwh),
        totalGridKwh: roundOne(totalGridKwh),
        currencyCode,
    };
}

export function forecastCharges(plans: readonly VehicleChargePlanDTO[], currencyCode: string) {
    return {
        billSummary: summarizeBillImpact(plans, currencyCode),
        vehicles: plans.map(forForecastClients),
    };
}
