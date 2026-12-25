import CryptoKit
import Foundation
import PWUsageCore

extension BatteryHoldActivityCoordinator {
    private struct ReturnMarker: Codable {
        let hold: String
        let expires: Date
        /// The home's zone. An activity's zone can't change after it starts.
        let timeZone: String
    }

    private static let returnKey = "pwusage.batteryHoldActivityReturn"

    private var pendingReturns: [String: ReturnMarker] {
        get {
            guard let data = store.defaults.data(forKey: Self.returnKey) else { return [:] }
            return (try? JSONDecoder().decode([String: ReturnMarker].self, from: data)) ?? [:]
        }
        set {
            if newValue.isEmpty {
                store.defaults.removeObject(forKey: Self.returnKey)
            } else {
                store.defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.returnKey)
            }
        }
    }

    private func digest(_ value: String) -> String {
        Data(SHA256.hash(data: Data(value.utf8))).base64EncodedString()
    }

    private func siteKey(_ siteID: String) -> String? {
        api.activityAccount.map { digest("\($0.utf8.count):\($0)\(siteID)") }
    }

    // Only remember activities this sign-out is about to remove. No token,
    // home name, raw identifier or reserve reading survives in the marker.
    func rememberShownActivities() {
        var markers: [String: ReturnMarker] = [:]
        for handle in host.activities() where handle.lifecycle == .active || handle.lifecycle == .stale {
            let attributes = handle.attributes
            let limit = attributes.activityStartedAt.addingTimeInterval(BatteryHoldActivityAttributes.displayLimit)
            let expires = min(handle.state.safetyExpiresAt, limit)
            guard expires > now(), handle.state.status == .active, siteNames[attributes.siteID] != nil,
                  let key = siteKey(attributes.siteID) else { continue }
            markers[key] = ReturnMarker(
                hold: digest("\(key):\(attributes.holdID)"), expires: expires,
                timeZone: attributes.timeZoneIdentifier
            )
        }
        pendingReturns = markers
    }

    func sitesToResume() -> Set<String> {
        let markers = pendingReturns
        guard !markers.isEmpty else { return [] }
        var eligible: [String: ReturnMarker] = [:]
        var sites = Set<String>()
        for siteID in siteNames.keys {
            guard let key = siteKey(siteID), let marker = markers[key], marker.expires > now() else { continue }
            eligible[key] = marker
            sites.insert(siteID)
        }
        if eligible.count != markers.count { pendingReturns = eligible }
        return sites
    }

    func forgetResume(_ siteID: String) {
        guard !pendingReturns.isEmpty, let key = siteKey(siteID) else { return }
        pendingReturns[key] = nil
    }

    func resumeIfNeeded(_ response: BatteryHoldResponse, siteID: String) {
        let markers = pendingReturns
        guard !markers.isEmpty, sessionActive, siteNames[siteID] != nil,
              let key = siteKey(siteID), let marker = markers[key] else { return }
        pendingReturns[key] = nil
        guard marker.expires > now(), let hold = response.hold, hold.siteID == siteID,
              hold.status == .active, hold.safetyExpiresAt > now(),
              digest("\(key):\(hold.id)") == marker.hold else { return }
        start(hold, siteID: siteID, timeZone: marker.timeZone)
    }
}
