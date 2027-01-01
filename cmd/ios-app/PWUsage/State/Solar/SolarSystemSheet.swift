import PWUsageCore

enum SolarSystemSheet: Identifiable {
    case ratePlans(startsAdding: Bool, scrollTo: RatePlansScrollTarget?)
    case rateEstimates(RateEstimatesPrompt)
    case systemCosts(SolarSystemSession.Scope)
    case panels(SolarSystemSession.Scope)
    case location
    case findings

    var id: String {
        switch self {
        case .location: "location"
        case .panels: "panels"
        case .findings: "findings"
        case .ratePlans: "ratePlans"
        case .systemCosts: "systemCosts"
        case .rateEstimates(let prompt): "rateEstimates-\(prompt)"
        }
    }
}
