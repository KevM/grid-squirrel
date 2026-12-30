#if DEBUG
    import PWUsageCore
    import SwiftUI

    /// Debug builds on Dev, Beta or a local server: sends a sample charging reminder, once notifications are on.
    struct ChargingReminderTestSection: View {
        @EnvironmentObject private var model: PWUsageAppModel
        @ObservedObject var coordinator: DashboardCoordinator
        let siteID: String

        @State private var scheduling = false
        @State private var scheduled = false
        @State private var failed = false

        var body: some View {
            if let scheduler = coordinator.evChargeNotificationScheduler, allowsTest {
                Section { button(scheduler) }
            }
        }

        private var allowsTest: Bool {
            !model.isDemo && EvChargeNotificationScheduler.canTestReminder(apiOrigin: model.apiOrigin)
                && ChargingNotificationsPresentation.state(for: coordinator.evNotificationStatus) == .enabled
        }

        private func button(_ scheduler: EvChargeNotificationScheduler) -> some View {
            Button {
                scheduling = true
                Task {
                    scheduled = await scheduler.scheduleTestReminder(
                        siteID: siteID, apiOrigin: model.apiOrigin,
                        forecast: coordinator.evForecastRefreshFailed ? nil : coordinator.loadedEvForecast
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
    }
#endif
