import PWUsageCore
import SwiftUI

struct BatteryHoldSetupPreview {
    let charge: BatteryHoldCharge
    let target: Int
    let reserveChoice: Int?
    var showsChoice: Bool { reserveChoice != nil }

    init?(charge: BatteryHoldCharge, requiresChoice: Bool, selection: Int) {
        guard let plan = BatteryHoldReservePlan.make(stateOfCharge: charge.percent) else { return nil }
        self.charge = charge
        reserveChoice = requiresChoice || plan.requiresChoice ? selection : nil
        target = reserveChoice ?? plan.target
    }
}

struct BatteryHoldReserveSummary: View {
    let preview: BatteryHoldSetupPreview?

    let currentReserve: Int?
    let checkingReserve: Bool

    private var reserveText: String {
        if let currentReserve { return BatteryHoldPresentation.reserveText(currentReserve) }
        return checkingReserve ? "Checking…" : "Unavailable"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let preview {
                BatteryGaugeView(style: .bar, charge: preview.charge.percent, holdLevel: preview.target)
                    .frame(height: 32)
                    .accessibilityHidden(true)
                Text("The fill shows charge. The dashed line shows the proposed reserve.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                reading("Battery charge", value: (preview.charge.percent / 100).formatted(
                    .percent.precision(.fractionLength(0 ... 1))))
                Text(preview.charge.takenAt, format: .dateTime.month().day().hour().minute())
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.top, -8)
            } else {
                reading("Battery charge", value: "Unavailable")
            }
            reading("Current backup reserve", value: reserveText)
            if let preview {
                reading("Proposed temporary reserve", value: BatteryHoldPresentation.reserveText(preview.target))
                    .foregroundStyle(Color.emphasis)
            }
            if currentReserve != nil {
                reading("Expected reserve after Battery Saver", value: reserveText)
            }
            explanation
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var explanation: Text {
        var text = "Battery Saver checks your reserve with Tesla when it starts and restores that setting when it ends."
        if currentReserve == nil && !checkingReserve {
            text += " Pull down to check your reserve again."
        }
        return Text(text)
    }

    private func reading(_ title: String, value: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack {
                Text(title).fixedSize()
                Spacer()
                Text(value).bold().fixedSize()
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(value).bold()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(value)
    }
}
