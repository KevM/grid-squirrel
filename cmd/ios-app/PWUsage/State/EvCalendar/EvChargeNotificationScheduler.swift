import Foundation
import PWUsageCore
import UserNotifications

@MainActor
protocol EvChargeNotificationCenter: AnyObject {
    func authorizationStatus() async -> UNAuthorizationStatus
    func requestAuthorization() async throws -> Bool
    func pendingNotificationIdentifiers() async -> [String]
    func deliveredNotificationIdentifiers() async -> [String]
    func removeDeliveredNotifications(withIdentifiers identifiers: [String])
    func addNotificationRequest(_ request: UNNotificationRequest) async throws
    func removePendingNotificationRequests(withIdentifiers identifiers: [String])
}

@MainActor
final class SystemEvChargeNotificationCenter: EvChargeNotificationCenter {
    static let shared = SystemEvChargeNotificationCenter()
    private var center: UNUserNotificationCenter { .current() }

    func authorizationStatus() async -> UNAuthorizationStatus {
        let settings = await center.notificationSettings()
        return settings.authorizationStatus
    }

    func requestAuthorization() async throws -> Bool {
        try await center.requestAuthorization(options: [.alert, .sound])
    }

    func pendingNotificationIdentifiers() async -> [String] {
        let requests = await center.pendingNotificationRequests()
        return requests.map(\.identifier)
    }

    func deliveredNotificationIdentifiers() async -> [String] {
        await center.deliveredNotifications().map(\.request.identifier)
    }

    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) {
        center.removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    func addNotificationRequest(_ request: UNNotificationRequest) async throws {
        try await center.add(request)
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        center.removePendingNotificationRequests(withIdentifiers: identifiers)
    }
}

@MainActor
final class EvChargeNotificationScheduler {
    static let shared = EvChargeNotificationScheduler()
    private var generation = 0
    private var pendingWork: Task<Void, Never>?
    private struct PendingCycle: Equatable {
        let cycleKey: String
        let signature: String
    }

    private static let deliveredKeysDefaultsKey = "pwusage.evChargeNudges.delivered.v3"
    private static let pendingCyclesDefaultsKey = "pwusage.evChargeNudges.pending.v3"
    private static let soundFileName = "ChargeTap.wav"
    private static let maximumStoredKeys = 48

    private let center: any EvChargeNotificationCenter
    private let userDefaults: UserDefaults

    init(
        center: any EvChargeNotificationCenter = SystemEvChargeNotificationCenter.shared,
        userDefaults: UserDefaults = .standard
    ) {
        self.center = center
        self.userDefaults = userDefaults
    }

    func authorizationStatus() async -> UNAuthorizationStatus {
        await center.authorizationStatus()
    }

    func requestAuthorization() async -> UNAuthorizationStatus {
        _ = try? await center.requestAuthorization()
        return await center.authorizationStatus()
    }

    func sync(siteID: String, forecast: EvCalendarForecast, now: Date,
              savedSessions: [String: [EvPlannedChargeSession]] = [:]) async -> UNAuthorizationStatus {
        let currentGeneration = generation
        return await enqueue {
            await self.reconcile(siteID: siteID, forecast: forecast, now: now, generation: currentGeneration,
                                 savedSessions: savedSessions)
        }.value
    }

    private func reconcile(
        siteID: String, forecast: EvCalendarForecast, now: Date, generation currentGeneration: Int,
        savedSessions: [String: [EvPlannedChargeSession]]
    ) async -> UNAuthorizationStatus {
        let status = await center.authorizationStatus()
        guard currentGeneration == generation else { return status }
        guard Self.isAuthorized(status), forecast.hasCalendars else {
            await removePending(for: siteID)
            return status
        }

        let prefix = "ev-charge-\(siteID)-"
        let pendingIDs = Set(await center.pendingNotificationIdentifiers())
        guard currentGeneration == generation else { return status }
        var deliveredCycles = storedDeliveredCycles()
        var pendingCycles = storedPendingCycles()
        promoteDeliveredCycles(
            prefix: prefix, pendingIDs: pendingIDs,
            pendingCycles: &pendingCycles, deliveredCycles: &deliveredCycles
        )

        let activePlans = EvChargeNotificationPlanner.planNotifications(
            siteID: siteID,
            forecast: forecast,
            now: now,
            deliveredCycleKeys: deliveredCycles, savedSessions: savedSessions
        )
        removeStale(pendingIDs, prefix: prefix, plans: activePlans, cycles: &pendingCycles)

        let timeZone = TimeZone(identifier: forecast.timeZone) ?? .gmt
        for plan in activePlans {
            let signature = Self.planSignature(plan)
            if pendingIDs.contains(plan.identifier),
               pendingCycles[plan.identifier] == PendingCycle(cycleKey: plan.cycleKey, signature: signature) {
                continue
            }
            guard let request = Self.makeNotificationRequest(for: plan, timeZone: timeZone) else { continue }
            do {
                try await center.addNotificationRequest(request)
                guard currentGeneration == generation else { return status }
                pendingCycles[plan.identifier] = PendingCycle(cycleKey: plan.cycleKey, signature: signature)
            } catch {
                continue
            }
        }

        saveDeliveredCycles(deliveredCycles)
        savePendingCycles(pendingCycles)
        return status
    }

    private func removeStale(
        _ pendingIDs: Set<String>, prefix: String, plans: [EvChargeNotificationRequest],
        cycles: inout [String: PendingCycle]
    ) {
        let wanted = Set(plans.map(\.identifier))
        let stale = pendingIDs.filter { $0.hasPrefix(prefix) && !wanted.contains($0) }
        center.removePendingNotificationRequests(withIdentifiers: Array(stale))
        for id in stale { cycles.removeValue(forKey: id) }
    }

    func clearPendingNotifications(for siteID: String) async {
        await beginClearingPendingNotifications(for: siteID).value
    }

    /// Queue immediately so a launch refresh cannot schedule a replacement ahead of cleanup.
    func beginClearingPendingNotifications(for siteID: String) -> Task<Void, Never> {
        enqueue { await self.removePending(for: siteID) }
    }

    private func removePending(for siteID: String) async {
        let prefix = "ev-charge-\(siteID)-"
        let pendingIDs = Set(await center.pendingNotificationIdentifiers())
        var deliveredCycles = storedDeliveredCycles()
        var pendingCycles = storedPendingCycles()
        promoteDeliveredCycles(
            prefix: prefix, pendingIDs: pendingIDs,
            pendingCycles: &pendingCycles, deliveredCycles: &deliveredCycles
        )
        let matching = pendingIDs.filter { $0.hasPrefix(prefix) }
        if !matching.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: Array(matching))
            for id in matching {
                pendingCycles.removeValue(forKey: id)
            }
        }
        saveDeliveredCycles(deliveredCycles)
        savePendingCycles(pendingCycles)
    }

    func beginClearingNotifications() -> Task<Void, Never> {
        generation += 1
        let currentGeneration = generation
        return enqueue { await self.clearAllNotifications(generation: currentGeneration) }
    }

    /// Keep additions, per-home invalidation and sign-out in request order. A
    /// pending add must finish before we ask the system which reminders to remove.
    private func enqueue<Result: Sendable>(
        _ action: @escaping @MainActor () async -> Result
    ) -> Task<Result, Never> {
        let previous = pendingWork
        let task = Task {
            await previous?.value
            return await action()
        }
        pendingWork = Task { _ = await task.value }
        return task
    }

    func clearAllNotifications() async {
        await beginClearingNotifications().value
    }

    private func clearAllNotifications(generation currentGeneration: Int) async {
        let pendingIDs = await center.pendingNotificationIdentifiers()
        guard currentGeneration == generation else { return }
        let matching = pendingIDs.filter { $0.hasPrefix("ev-charge-") }
        if !matching.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: matching)
        }
        let delivered = await center.deliveredNotificationIdentifiers().filter { $0.hasPrefix("ev-charge-") }
        guard currentGeneration == generation else { return }
        if !delivered.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: delivered)
        }
        savePendingCycles([:])
        saveDeliveredCycles([])
    }

    private func promoteDeliveredCycles(
        prefix: String,
        pendingIDs: Set<String>,
        pendingCycles: inout [String: PendingCycle],
        deliveredCycles: inout Set<String>
    ) {
        let deliveredIDs = pendingCycles.keys.filter { $0.hasPrefix(prefix) && !pendingIDs.contains($0) }
        for id in deliveredIDs {
            if let record = pendingCycles.removeValue(forKey: id) {
                deliveredCycles.insert(record.cycleKey)
            }
        }
    }

    private func storedDeliveredCycles() -> Set<String> {
        Set(userDefaults.stringArray(forKey: Self.deliveredKeysDefaultsKey) ?? [])
    }

    private func saveDeliveredCycles(_ keys: Set<String>) {
        let trimmed = Array(keys.sorted().suffix(Self.maximumStoredKeys))
        userDefaults.set(trimmed, forKey: Self.deliveredKeysDefaultsKey)
    }

    private func storedPendingCycles() -> [String: PendingCycle] {
        guard let raw = userDefaults.dictionary(forKey: Self.pendingCyclesDefaultsKey) as? [String: [String: String]]
        else { return [:] }
        var result: [String: PendingCycle] = [:]
        for (id, entry) in raw {
            if let cycleKey = entry["cycleKey"], let signature = entry["signature"] {
                result[id] = PendingCycle(cycleKey: cycleKey, signature: signature)
            }
        }
        return result
    }

    private func savePendingCycles(_ cycles: [String: PendingCycle]) {
        let encoded = cycles.mapValues { ["cycleKey": $0.cycleKey, "signature": $0.signature] }
        userDefaults.set(encoded, forKey: Self.pendingCyclesDefaultsKey)
    }

    private static func planSignature(_ plan: EvChargeNotificationRequest) -> String {
        "\(Int(plan.fireDate.timeIntervalSince1970))|\(plan.body)|\(soundFileName)"
    }

    private static func isAuthorized(_ status: UNAuthorizationStatus) -> Bool {
        switch status {
        case .authorized, .provisional, .ephemeral: true
        case .notDetermined, .denied: false
        @unknown default: false
        }
    }

    private static func makeNotificationRequest(
        for plan: EvChargeNotificationRequest,
        timeZone: TimeZone
    ) -> UNNotificationRequest? {
        let content = notificationContent(title: plan.title, body: plan.body, link: plan.deepLinkURL)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        var components = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: plan.fireDate)
        components.calendar = calendar
        components.timeZone = timeZone
        let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
        return UNNotificationRequest(identifier: plan.identifier, content: content, trigger: trigger)
    }

    private static func notificationContent(title: String, body: String, link: URL) -> UNNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = UNNotificationSound(named: UNNotificationSoundName(soundFileName))
        content.userInfo = ["deepLink": link.absoluteString]
        return content
    }

    #if DEBUG
        static func canTestReminder(apiOrigin: URL?) -> Bool {
            guard let host = apiOrigin?.host?.lowercased() else { return false }
            return !AppConfiguration.releasedAPIOriginHosts.contains(host)
        }

        func scheduleTestReminder(
            siteID: String, apiOrigin: URL?, forecast: EvCalendarForecast? = nil, now: Date = .now
        ) async -> Bool {
            guard Self.canTestReminder(apiOrigin: apiOrigin),
                  let link = EvChargeNotificationPlanner.smartShiftDeepLink(siteID: siteID, vehicleJobID: "")
            else { return false }
            let currentGeneration = generation
            return await enqueue { [self] in
                guard Self.isAuthorized(await center.authorizationStatus()), generation == currentGeneration
                else { return false }
                let plan = forecast.flatMap { forecast -> EvChargeNotificationRequest? in
                    guard forecast.siteId == siteID else { return nil }
                    return EvChargeNotificationPlanner.planNotifications(
                        siteID: siteID, forecast: forecast, now: now, deliveredCycleKeys: []
                    ).min { $0.fireDate < $1.fireDate }
                }
                let content = Self.notificationContent(
                    title: plan.map { "Test · " + $0.title } ?? "Test · Example EV: good time to charge",
                    body: plan?.body ?? "Plug in at 8:00 PM to charge to 80% (Off-Peak).",
                    link: plan?.deepLinkURL ?? link
                )
                // Sign-out clears this prefix. No home or charging cycle owns the test.
                let request = UNNotificationRequest(
                    identifier: "ev-charge-test", content: content,
                    trigger: UNTimeIntervalNotificationTrigger(timeInterval: 10, repeats: false)
                )
                do {
                    try await center.addNotificationRequest(request)
                    return true
                } catch {
                    return false
                }
            }.value
        }
    #endif
}
