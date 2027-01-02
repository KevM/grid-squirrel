import Foundation
import PWUsageCore

enum EvCalendarColor: String, CaseIterable, Encodable {
    case gray, pink, brown, gold

    init(_ subscription: EvCalendarSubscription) {
        self = subscription.color.flatMap(Self.init(rawValue:)) ?? .gray
    }
}

/// The editable settings of one linked calendar. The link itself is write-only, so it is not here.
struct EvCalendarFields: Equatable, Encodable {
    var color = EvCalendarColor.gray
    var label: String
    var taggedOnly: Bool
    var maxRoundTripMiles: Double

    init(label: String = "", taggedOnly: Bool = false, maxRoundTripMiles: Double = 400) {
        self.label = label
        self.taggedOnly = taggedOnly
        self.maxRoundTripMiles = maxRoundTripMiles
    }

    init(_ subscription: EvCalendarSubscription) {
        self.init(
            label: subscription.label, taggedOnly: subscription.taggedOnly,
            maxRoundTripMiles: subscription.maxRoundTripMiles
        )
        color = EvCalendarColor(subscription)
    }

    var normalized: EvCalendarFields {
        var copy = self
        copy.label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return copy
    }
}
