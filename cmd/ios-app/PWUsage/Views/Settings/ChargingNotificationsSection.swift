import SwiftUI
import UIKit
import UserNotifications

/// Settings › EV Calendars: turn charging notifications on, see that they're on, or reach iOS Settings
/// when they're off. Same words and symbols as the Smart Shift toolbar bell.
struct ChargingNotificationsSection: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.locale) private var locale
    let status: UNAuthorizationStatus
    let onEnable: () -> Void

    var body: some View {
        let state = ChargingNotificationsPresentation.state(for: status)
        let symbol = ChargingNotificationsPresentation.symbol(for: state)
        Section {
            switch state {
            case .offer:
                Button(action: onEnable) {
                    Label(ChargingNotificationsPresentation.offerButtonTitle, systemImage: symbol)
                }
            case .enabled:
                Label {
                    Text(ChargingNotificationsPresentation.label(for: state))
                } icon: {
                    Image(systemName: symbol).foregroundStyle(Color.emphasis)
                }
            case .disabled:
                Label(ChargingNotificationsPresentation.label(for: state), systemImage: symbol)
                Button(ChargingNotificationsPresentation.openSettingsTitle) {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                }
            }
        } header: {
            Text("Charging Notifications")
        } footer: {
            Text(ChargingNotificationsPresentation.footer(locale: locale))
        }
    }
}
