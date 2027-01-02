import Foundation
import PWUsageCore

/// The status may deliberately suppress a stored layout during a new search.
struct SolarSystemDisplay {
    let layout: SolarLayout?
    let hasStoredSystem: Bool
    let latitude: Double
    let longitude: Double
    private let hasStatus: Bool
    private let location: SiteHistoryStatus.LocationState

    init(status: SiteHistoryStatus?, response: MobileSolarLayoutResponse?) {
        hasStatus = status != nil
        let point: SolarHomeLocation?
        if case let .enabled(home, stored, _)? = response {
            hasStoredSystem = true
            point = home
            layout = status != nil ? status?.layout : stored
        } else {
            hasStoredSystem = false
            point = nil
            layout = status?.layout
        }
        latitude = point?.latitude ?? status?.latitude ?? 40
        longitude = point?.longitude ?? 0
        if let source = point?.source {
            location = source.isExact ? .exact : .estimated
        } else {
            location = status?.location ?? .none
        }
    }

    var showsLocation: Bool { hasStoredSystem || hasStatus }

    func summary(_ presentation: SiteHistoryPresentation) -> String {
        if !hasStatus, let layout { return SiteHistoryPresentation.describe(layout) }
        return presentation.accessibilitySummary
    }

    var locationValue: String {
        switch location {
        case .none: "Not set"
        case .estimated: "Estimated"
        case .exact: "Provided"
        }
    }

    var locationButtonTitle: String {
        switch location {
        case .none: "Add Location"
        case .estimated: "Set Home Location"
        case .exact: "Update Home Location"
        }
    }
}
