import Foundation
import PWUsageCore

extension PWUsageAppModel {
    /// The site to ask about now, or nil. Re-evaluated whenever the site list, the selection or a
    /// sheet changes, so confirming a day (here or on the web) clears the prompt by itself.
    var billingDayPromptSite: MobileSite? {
        let site = sites.first { $0.id == selectedSiteID }
        let otherSheetPresented = isSitePickerPresented || isDemoSheetPresented
            || coordinator?.presentedSheet != nil || coordinator?.requiresTeslaReconnect == true
        let shouldPresent = billingDayPrompt.shouldPresent(
            site: site, isDemo: isDemo, sessionVerified: sessionVerified, otherSheetPresented: otherSheetPresented)
        return shouldPresent ? site : nil
    }

    /// Whether the selected site's billing day is still the unconfirmed default.
    var selectedSiteNeedsBillingDay: Bool {
        sites.first { $0.id == selectedSiteID }?.billingDayConfirmed == false
    }

    func dismissBillingDayPrompt() {
        guard let siteID = selectedSiteID else { return }
        billingDayPrompt.dismiss(siteID: siteID)
    }

    /// Saves the site's billing day, then refreshes the bill, whose cycle just moved.
    /// Throws when the server rejects the day or cannot be reached, leaving the site as it was.
    func saveBillingDay(_ day: Int, siteID: String) async throws {
        let saved = try await api.setBillingDay(siteID: siteID, day: day)
        guard let index = sites.firstIndex(where: { $0.id == siteID }) else { return }
        sites[index] = sites[index].settingBillingDay(saved.billingDay)
        siteStore?.storeSites(sites)
        if siteID == selectedSiteID {
            coordinator?.billingDay = saved.billingDay
            await coordinator?.refreshBillDiscardingRunning()
        }
    }

    /// Picks up a billing day chosen elsewhere (the web app, another phone) while this one still
    /// asks. Only the billing fields of sites already installed change, and a failure changes nothing.
    func refreshBillingDays() async {
        guard sessionVerified, !isDemo else { return }
        let generation = siteInstallGeneration
        let refresh = BillingDayRefresh(sites: sites)
        guard let fetched = try? await api.fetchSites(),
              generation == siteInstallGeneration, sessionVerified else { return }
        let updated = refresh.merging(fetched, into: sites)
        guard updated != sites else { return }
        let previous = sites.first { $0.id == selectedSiteID }
        sites = updated
        siteStore?.storeSites(sites)
        if let previous, let match = updated.first(where: { $0.id == previous.id }), match != previous {
            coordinator?.billingDay = match.billingDay
            await coordinator?.refreshBill(trigger: .automaticRecovery)
        }
    }
}
