import Foundation
import PWUsageCore

/// The last charging plan and trip list for an account's home, available before any network request.
/// A separate empty marker survives a move even when there is no saved plan.
struct EvPlanStore {
    static let shared = EvPlanStore()
    private let directory: URL

    // Unlike background energy history, charging plans are only available while unlocked.
    #if os(macOS)
        static let writeOptions: Data.WritingOptions = [.atomic]
    #else
        static let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtection]
    #endif

    init(directory: URL = URL.applicationSupportDirectory.appendingPathComponent("EvPlans", isDirectory: true)) {
        self.directory = directory
    }

    func snapshot(for scope: SolarForecastSiteScope) -> EvPlanSnapshot? {
        guard let data = try? Data(contentsOf: file(for: scope)) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try? decoder.decode(EvPlanSnapshot.self, from: data)
    }

    func needsLocationForecast(for scope: SolarForecastSiteScope) -> Bool {
        FileManager.default.fileExists(atPath: marker(for: scope).path)
    }

    func markLocationPending(for scope: SolarForecastSiteScope) throws {
        try prepareDirectory()
        try Data().write(to: marker(for: scope), options: Self.writeOptions)
        try clearChoices(for: scope)
    }

    func save(_ snapshot: EvPlanSnapshot, for scope: SolarForecastSiteScope) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        try prepareDirectory()
        let url = file(for: scope)
        try encoder.encode(snapshot).write(to: url, options: Self.writeOptions)
        try excludeFromBackup(url)
        try clearLocationMarker(for: scope)
    }

    func remove(for scope: SolarForecastSiteScope) throws {
        try clearLocationMarker(for: scope)
        try clearChoices(for: scope)
        let url = file(for: scope)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }

    func removeAll() throws {
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    private func prepareDirectory() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try excludeFromBackup(directory)
    }

    private func marker(for scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent(scope.storageHash).appendingPathExtension("pending")
    }

    private func clearLocationMarker(for scope: SolarForecastSiteScope) throws {
        if needsLocationForecast(for: scope) { try FileManager.default.removeItem(at: marker(for: scope)) }
    }

    private func excludeFromBackup(_ url: URL) throws {
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var protectedURL = url
        try protectedURL.setResourceValues(values)
    }

    private func file(for scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent(scope.storageHash).appendingPathExtension("json")
    }

    private func choicesFile(_ scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent(scope.storageHash).appendingPathExtension("choices")
    }

    private func clearChoices(for scope: SolarForecastSiteScope) throws {
        let url = choicesFile(scope)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }

    func choices(for scope: SolarForecastSiteScope) throws -> [String: EvSavedChargePlan] {
        let url = choicesFile(scope)
        guard FileManager.default.fileExists(atPath: url.path) else { return [:] }
        return try JSONDecoder().decode([String: EvSavedChargePlan].self, from: Data(contentsOf: url))
    }

    func saveChoice(_ choice: EvSavedChargePlan?, job: String, for scope: SolarForecastSiteScope) throws {
        var values = try choices(for: scope)
        values[job] = choice
        if values.isEmpty { return try clearChoices(for: scope) }
        try prepareDirectory()
        try JSONEncoder().encode(values).write(to: choicesFile(scope), options: Self.writeOptions)
    }

    func reminderSessions(for scope: SolarForecastSiteScope, forecast: EvCalendarForecast,
                          now: Date) throws -> [String: [EvPlannedChargeSession]] {
        guard forecast.siteId == scope.siteID, !needsLocationForecast(for: scope) else { return [:] }
        let saved = try choices(for: scope)
        var result: [String: [EvPlannedChargeSession]] = [:]
        for plan in forecast.vehicles {
            if let choice = saved[plan.id], choice.availabilityRevision == plan.availabilityRevision,
               choice.applies(to: plan, timeZone: forecast.timeZone, now: now) {
                result[plan.id] = choice.sessions
            }
        }
        return result
    }
}
