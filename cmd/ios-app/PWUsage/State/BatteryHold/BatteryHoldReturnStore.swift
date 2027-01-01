import CryptoKit
import Foundation
import PWUsageCore

/// Only digests, expiry and time zone survive sign-out. Never persist the APNs token or site name.
@MainActor
struct BatteryHoldReturnStore {
    let defaults: UserDefaults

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
            guard let data = defaults.data(forKey: Self.returnKey) else { return [:] }
            return (try? JSONDecoder().decode([String: ReturnMarker].self, from: data)) ?? [:]
        }
        nonmutating set {
            if newValue.isEmpty {
                defaults.removeObject(forKey: Self.returnKey)
            } else {
                defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.returnKey)
            }
        }
    }

    private func digest(_ value: String) -> String {
        Data(SHA256.hash(data: Data(value.utf8))).base64EncodedString()
    }

    private func siteKey(_ siteID: String, member: String?) -> String? {
        member.map { siteKey(siteID, account: digest($0)) }
    }

    private func siteKey(_ siteID: String, account: String) -> String {
        digest("\(account):\(siteID)")
    }

    /// Kept while signed in, because an expired session's cookie can be gone before its activities are cleared.
    func rememberAccount(_ member: String?) {
        defaults.set(member.map(digest), forKey: Self.accountKey)
    }

    // Only remember activities that signing out or losing the session is about to
    // remove. No token, home name, raw identifier or reserve reading survives in the marker.
    func remember(_ handles: [any BatteryHoldActivityHandle], authorized: Set<String>, now: Date) {
        guard let account = defaults.string(forKey: Self.accountKey) else { return }
        var markers: [String: ReturnMarker] = [:]
        for handle in handles where handle.lifecycle == .active || handle.lifecycle == .stale {
            let attributes = handle.attributes
            let limit = attributes.activityStartedAt.addingTimeInterval(BatteryHoldActivityAttributes.displayLimit)
            let expires = min(handle.state.safetyExpiresAt, limit)
            // No homes are known yet when a relaunch finds the session expired. Returning checks the home again.
            guard expires > now, handle.state.status == .active,
                  authorized.isEmpty || authorized.contains(attributes.siteID) else { continue }
            let key = siteKey(attributes.siteID, account: account)
            markers[key] = ReturnMarker(
                hold: digest("\(key):\(attributes.holdID)"), expires: expires,
                timeZone: attributes.timeZoneIdentifier
            )
        }
        // Cleanup can run again once the activities are gone; that must not forget them.
        if !markers.isEmpty { pendingReturns = markers }
    }

    func sitesToResume(authorized: Set<String>, member: String?, now: Date) -> Set<String> {
        let markers = pendingReturns
        guard !markers.isEmpty else { return [] }
        var eligible: [String: ReturnMarker] = [:]
        var sites = Set<String>()
        for siteID in authorized {
            guard let key = siteKey(siteID, member: member),
                  let marker = markers[key], marker.expires > now else { continue }
            eligible[key] = marker
            sites.insert(siteID)
        }
        if eligible.count != markers.count { pendingReturns = eligible }
        return sites
    }

    func forget(_ siteID: String, member: String?) {
        guard !pendingReturns.isEmpty, let key = siteKey(siteID, member: member) else { return }
        pendingReturns[key] = nil
    }

    /// Consume even a mismatch so a replaced hold cannot reappear from a later stale read.
    func consume(_ response: BatteryHoldResponse, siteID: String, member: String?, now: Date) -> String? {
        var markers = pendingReturns
        guard !markers.isEmpty, let key = siteKey(siteID, member: member),
              let marker = markers.removeValue(forKey: key) else { return nil }
        pendingReturns = markers
        guard marker.expires > now, let hold = response.hold, hold.siteID == siteID,
              hold.status == .active, hold.safetyExpiresAt > now,
              digest("\(key):\(hold.id)") == marker.hold else { return nil }
        return marker.timeZone
    }
}
