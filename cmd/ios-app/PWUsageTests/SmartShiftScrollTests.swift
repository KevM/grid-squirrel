import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

struct SmartShiftScrollTests {
    @MainActor @Test func scrollFollowsEditedTripWhenChargeAppearsAndDisappears() async throws {
        let model = TripScrollFixture.Model()
        let host = UIHostingController(rootView: TripScrollFixture(model: model))
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()
        try await eventually { model.pin != nil }
        model.pin?("stop")
        model.updating = true
        model.inserted = 120
        try await eventually { abs(model.offset - 120) < 1 }
        model.inserted = 20
        model.updating = false
        try await eventually { abs(model.offset - 20) < 1 }
        // The final hero can lay out after the forecast has already reported completion.
        model.inserted = 75
        try await eventually(timeout: .seconds(2)) { abs(model.offset - 75) < 1 }
    }
}

@MainActor
private struct TripScrollFixture: View {
    @Observable final class Model {
        var inserted: CGFloat = 0
        var updating = false
        @ObservationIgnored var pin: ((String) -> Void)?
        @ObservationIgnored var offset: CGFloat = 0
        func scrolled(_ value: Double) { offset = value }
    }

    let model: Model

    private struct Row: View {
        @Environment(\.pinTimelineTrip) private var pin
        let model: Model

        var body: some View {
            Color.blue.frame(height: 44)
                .onAppear { model.pin = pin }
                .timelineTripTop("stop")
        }
    }

    var body: some View {
        SmartShiftTimelinePage(onScrollOffsetChange: model.scrolled, updatingTrips: model.updating) {
            Color.clear.frame(height: 40)
        } battery: {
            EmptyView()
        } outlook: {
            Color.clear.frame(height: model.inserted)
            Row(model: model)
            Color.clear.frame(height: 1600)
        } footer: {
            EmptyView()
        }
    }
}
