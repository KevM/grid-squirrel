import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Refreshes the bill estimate, subject to the trigger's cadence.
    func refreshBill(trigger: RefreshTrigger) async {
        guard canRequestAccountData else { return }
        if trigger == .scheduled {
            guard isForeground else { return }
        }
        let generation = siteGeneration
        if trigger == .screenAppearance, scheduler[.bill] == nil {
            await scheduler.waitForPendingToday()
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
        }
        let requestTime = now()

        launchBillTaskIfNeeded(trigger: trigger, requestTime: requestTime, generation: generation)

        _ = await scheduler.wait(for: .bill)
    }

    /// Refreshes the bill after its billing day or tariff inputs changed. A request
    /// already running was computed from the old inputs, so it is dropped and a fresh one runs.
    func refreshBillDiscardingRunning() async {
        let generation = siteGeneration
        if let running = scheduler[.bill] {
            running.cancel()
            await running.value
        }
        guard generation == siteGeneration, !Task.isCancelled else { return }
        await refreshBill(trigger: .userGesture)
    }

    func launchBillTaskIfNeeded(trigger: RefreshTrigger, requestTime: Date, generation: Int) {
        guard scheduler[.bill] == nil else { return }
        guard billRefreshPolicy.isDue(trigger: trigger, at: cadenceNow(), requestTime: requestTime) else { return }
        let siteID = selectedSiteID
        scheduler.start(.bill) { [self] in await performBill(siteID: siteID, generation: generation) }
    }

    /// Whether the bill response on hand was fetched inside the appearance floor.
    func billIsFresh(at date: Date) -> Bool {
        guard let lastSuccess = bill.lastSuccess else { return false }
        let age = date.timeIntervalSince(lastSuccess)
        return age >= 0 && age < BillRefreshPolicy.minimumInterval
    }

    var billRefreshPolicy: BillRefreshPolicy {
        BillRefreshPolicy(
            cadence: bill.cadence, awaitsFetch: billAwaitsFetch,
            forecastEnergyThrough: solar.consumerConnection == .ready ? bill.response?.sources.energyDataThrough : nil
        )
    }

    private func performBill(siteID: String, generation: Int) async {
        do {
            let response: MobileBillResponse
            if let conditionalAPI = api as? any MobileConditionalDashboardDataAPI {
                response = try await conditionalAPI.fetchBill(siteID: siteID, reusing: bill.response)
            } else {
                response = try await api.fetchBill(siteID: siteID)
            }
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            publishBillResponse(response)
            if api is any MobileTariffDataAPI {
                _ = try? await revalidateTariffTimeline()
            }
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            await refreshFlowConsumers(for: response, generation: generation)
        } catch {
            guard !isAbandonedRequest() else { return }
            guard generation == siteGeneration else { return }
            recordAttempt(.bill)
            handle(error, generation: generation, endpoint: .bill)
        }
    }

    private func publishBillResponse(_ response: MobileBillResponse) {
        recordAttempt(.bill)
        bill.response = response
        billSuccessGeneration += 1
        let successTime = now()
        bill.lastSuccess = successTime
        bill.isRestored = false
        siteStore?.storeBill(response, at: successTime)
        bill.isUnavailable = false
        bill.freshReadingWait = nil
    }
}
