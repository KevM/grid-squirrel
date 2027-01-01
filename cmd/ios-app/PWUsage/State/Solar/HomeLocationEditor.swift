import Observation
import PWUsageCore

/// One presentation belongs to the site session that opened it, including after a trip to the map.
@MainActor
@Observable
final class HomeLocationEditor {
    struct MapStart: Hashable {
        let latitude: Double?
        let longitude: Double?
    }

    enum Work: Equatable {
        case currentLocation
        case suggestion(HomeLocationSuggestion.ID)
        case saving
    }

    private let current: () -> Bool
    private let locate: () async -> SolarLocationShareResult
    private let save: (SolarHomeLocation) async -> SolarLocationShareResult
    private(set) var outcome: SolarLocationShareResult?
    private(set) var work: Work?
    var mapStart: MapStart?
    var isWorking: Bool { work != nil }
    var isCurrent: Bool { current() }

    init(
        current: @escaping () -> Bool,
        locate: @escaping () async -> SolarLocationShareResult,
        save: @escaping (SolarHomeLocation) async -> SolarLocationShareResult
    ) {
        self.current = current
        self.locate = locate
        self.save = save
    }

    convenience init(coordinator: DashboardCoordinator) {
        let site = coordinator.selectedSiteID
        let generation = coordinator.siteGeneration
        self.init(
            current: { coordinator.isCurrentSession(siteID: site, generation: generation) },
            locate: {
                await coordinator.shareHomeLocation(confirmedSiteID: site, provider: DeviceHomeLocationProvider())
            },
            save: { await coordinator.saveHomeLocation($0, confirmedSiteID: site) })
    }

    func choose(_ suggestion: HomeLocationSuggestion,
                resolve: (HomeLocationSuggestion) async throws -> SolarHomeLocation) async {
        guard begin(.suggestion(suggestion.id)) else { return }
        defer { work = nil }
        do {
            let location = try await resolve(suggestion)
            guard isCurrent, !Task.isCancelled else { return }
            mapStart = MapStart(latitude: location.latitude, longitude: location.longitude)
        } catch {
            if isCurrent, !Task.isCancelled { outcome = .unavailable }
        }
    }

    /// A nil point means the user chose the one-time device fix.
    func submit(pin: SolarHomeLocation? = nil) async -> Bool {
        guard begin(pin == nil ? .currentLocation : .saving) else { return false }
        defer { work = nil }
        let result: SolarLocationShareResult
        if let pin {
            result = await save(pin)
        } else {
            result = await locate()
        }
        guard isCurrent, !Task.isCancelled else { return false }
        if result == .shared { return true }
        mapStart = nil
        outcome = result
        return false
    }

    private func begin(_ operation: Work) -> Bool {
        guard isCurrent, !isWorking, !Task.isCancelled else { return false }
        outcome = nil
        work = operation
        return true
    }
}
