import Foundation
import PWUsageCore

struct EnergyCostContent {
    let net: String
    let detail: String
    let spokenDetail: String
    var spokenNet: String { "Estimated net cost " + net }

    init?(_ cost: TodayEnergyCost?, locale: Locale = .current) {
        guard let cost, cost.isValid else { return nil }
        func amount(_ value: Double) -> String {
            TodayEnergyPresentation.money(value, currency: cost.currency, locale: locale)
        }
        net = amount(cost.netCost)
        detail = TodayEnergyPresentation.todayCostDetail(cost, locale: locale)
        spokenDetail = "Import charges \(amount(cost.importCharges)). Export credits \(amount(cost.exportCredits)). "
            + "Netted by rate period."
    }
}
