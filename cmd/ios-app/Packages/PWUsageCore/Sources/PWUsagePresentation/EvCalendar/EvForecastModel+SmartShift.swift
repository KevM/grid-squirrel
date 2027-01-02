import PWUsageCore

extension EvForecastModel {
    enum CarPrompt: Equatable {
        case invite
        case efficiency(ProfileDraft)
    }

    func prompt(for job: LoadProfile) -> CarPrompt? {
        guard job.kind == .car, let forecast = state.forecast else { return nil }
        guard forecast.hasCalendars else { return .invite }
        return job.efficiencyPromptDraft.map(CarPrompt.efficiency)
    }

    /// The open car's own plan, for its battery level: the one behind the answer, or a loaded forecast's.
    /// Never another car's, and never one made before the owner set the level.
    func batteryPlan(for pass: SmartShiftPass, beforeEdit: String?) -> EvVehicleChargePlan? {
        if let plan = pass.priced.plan {
            let predatesEdit = beforeEdit != nil && beforeEdit == state.forecast?.generatedAt
            return predatesEdit ? nil : plan
        }
        return SmartShiftBatteryLevel.serverPlan(
            in: live, jobID: pass.job.id, now: pass.now, predatingEdit: beforeEdit)
    }

    // MARK: - Notices

    func notice(for pass: SmartShiftPass) -> SmartShiftNotice? {
        let isCar = pass.job.kind == .car
        return SmartShiftNotice.first(
            isOutOfDate: isCar && SmartShiftNotice.isOutOfDate(
                state: state, refreshFailed: refreshFailed),
            forecast: isCar ? state.forecast : nil,
            detected: live?.detectedCharge)
    }
}
