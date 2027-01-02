import Foundation
import PWUsageCore

extension ServerSolarLayoutRecords.Environment {
    static let live = ServerSolarLayoutRecords.Environment(
        activeAccountScopeID: { UserDefaults.standard.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) },
        calendar: .current,
        now: Date.init
    )
}

extension ServerSolarLayoutRecords {
    /// Has no API until `PWUsageApp` calls `configure(api:)`: no shared API instance exists to reach.
    static let shared = ServerSolarLayoutRecords(api: nil, cache: ServerSolarSystemCache(), environment: .live)
}
