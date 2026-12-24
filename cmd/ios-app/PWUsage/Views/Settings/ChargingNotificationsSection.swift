import PWUsageCore
import SwiftUI
import UIKit
import UserNotifications

/// Settings › EV Calendars: turn charging notifications on, see that they're on, or reach iOS Settings
/// when they're off. Same words and symbols as the Smart Shift toolbar bell.
struct ChargingNotificationsSection: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.locale) private var locale
    let status: UNAuthorizationStatus
    let hasSubscriptions: Bool
    let siteID: String
    let forecast: EvCalendarForecast?
    let scheduler: EvChargeNotificationScheduler?
    let onEnable: () -> Void

    #if DEBUG
        @EnvironmentObject private var model: PWUsageAppModel
        @State private var scheduling = false
        @State private var scheduled = false
        @State private var failed = false

        private var allowsTest: Bool {
            guard scheduler != nil, !model.isDemo else { return false }
            return EvChargeNotificationScheduler.canTestReminder(apiOrigin: model.apiOrigin)
        }
    #else
        private var allowsTest: Bool { false }
    #endif

    var body: some View {
        if hasSubscriptions || allowsTest { section }
    }

    private var section: some View {
        let state = ChargingNotificationsPresentation.state(for: status)
        let symbol = ChargingNotificationsPresentation.symbol(for: state)
        return Section {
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
                #if DEBUG
                    if let scheduler, allowsTest {
                        testButton(scheduler)
                    }
                #endif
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

    #if DEBUG
        private func testButton(_ scheduler: EvChargeNotificationScheduler) -> some View {
            Button {
                scheduling = true
                Task {
                    scheduled = await scheduler.scheduleTestReminder(
                        siteID: siteID, apiOrigin: model.apiOrigin, forecast: forecast
                    )
                    scheduling = false
                    failed = !scheduled
                }
            } label: {
                if scheduled {
                    Label("Test in 10 seconds. Lock your device.", systemImage: "checkmark")
                        .task {
                            try? await Task.sleep(for: .seconds(10))
                            scheduled = false
                        }
                } else {
                    Label("Send Test Notification", systemImage: "bell.badge")
                }
            }
            .disabled(scheduling || scheduled)
            .alert("Couldn’t schedule the test", isPresented: $failed) {
                Button("OK") {}
            } message: {
                Text("Check your notification settings and try again.")
            }
        }
    #endif
}
