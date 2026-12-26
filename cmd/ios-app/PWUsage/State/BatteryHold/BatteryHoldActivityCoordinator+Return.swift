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
    private static let accountKey = "pwusage.batteryHoldActivityAccount"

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
        api.activityAccount.map { siteKey(siteID, account: digest($0)) }
    }

    private func siteKey(_ siteID: String, account: String) -> String {
        digest("\(account):\(siteID)")
    }

    /// Kept while signed in, because an expired session's cookie can be gone before its activities are cleared.
    func rememberAccount() {
        store.defaults.set(api.activityAccount.map(digest), forKey: Self.accountKey)
    }

    // Only remember activities that signing out or losing the session is about to
    // remove. No token, home name, raw identifier or reserve reading survives in the marker.
    func rememberShownActivities() {
        guard let account = store.defaults.string(forKey: Self.accountKey) else { return }
        var markers: [String: ReturnMarker] = [:]
        for handle in host.activities() where handle.lifecycle == .active || handle.lifecycle == .stale {
            let attributes = handle.attributes
            let limit = attributes.activityStartedAt.addingTimeInterval(BatteryHoldActivityAttributes.displayLimit)
            let expires = min(handle.state.safetyExpiresAt, limit)
            // No homes are known yet when a relaunch finds the session expired. Returning checks the home again.
            guard expires > now(), handle.state.status == .active,
                  siteNames.isEmpty || siteNames[attributes.siteID] != nil else { continue }
            let key = siteKey(attributes.siteID, account: account)
            markers[key] = ReturnMarker(
                hold: digest("\(key):\(attributes.holdID)"), expires: expires,
                timeZone: attributes.timeZoneIdentifier
            )
        }
        // Cleanup can run again once the activities are gone; that must not forget them.
        if !markers.isEmpty { pendingReturns = markers }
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
