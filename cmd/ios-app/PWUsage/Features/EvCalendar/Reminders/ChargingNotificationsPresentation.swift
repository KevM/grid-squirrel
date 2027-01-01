import Foundation
import UserNotifications

/// The words and symbols of the Smart Shift toolbar bell, the one control for EV charging notifications.
enum ChargingNotificationsPresentation {
    enum State: Equatable {
        case offer
        case enabled
        case disabled
    }

    static func state(for status: UNAuthorizationStatus) -> State {
        switch status {
        case .authorized, .provisional, .ephemeral: .enabled
        case .denied: .disabled
        case .notDetermined: .offer
        @unknown default: .offer
        }
    }

    static func symbol(for state: State) -> String {
        switch state {
        case .offer: "bell"
        case .enabled: "bell.fill"
        case .disabled: "bell.slash"
        }
    }

    static func label(for state: State) -> String {
        switch state {
        case .offer: "Notify me when to plug in"
        case .enabled: "Charging notifications on"
        case .disabled: "Charging notifications off"
        }
    }
}
