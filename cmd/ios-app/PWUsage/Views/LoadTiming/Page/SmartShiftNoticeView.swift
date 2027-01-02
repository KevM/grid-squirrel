import PWUsageCore
import SwiftUI

struct SmartShiftNoticeView: View {
    let notice: SmartShiftNotice
    var onOpenCalendarSettings: () -> Void = {}
    var onConfirmCharge: (EvDetectedChargeCandidate, EvDetectedChargePrompt) -> Void = { _, _ in }
    var onDismissCharge: (EvDetectedChargePrompt) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch notice {
            case .outOfDate:
                Label(SmartShiftNotice.outOfDateText, systemImage: "clock.badge.exclamationmark")
                    .font(.subheadline)
            case let .calendarProblem(text):
                // The words sit beside the button only when they fit on a line with it; a longer sentence, at
                // any text size, puts the button under it instead of squeezing the words into a sliver.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) {
                        Label(text, systemImage: "exclamationmark.triangle.fill").font(.subheadline)
                        Spacer(minLength: 4)
                        settingsButton
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Label(text, systemImage: "exclamationmark.triangle.fill").font(.subheadline)
                        settingsButton
                    }
                }
            case let .detectedCharge(prompt):
                detectedCharge(prompt)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))
    }

    private var settingsButton: some View {
        Button(SmartShiftNotice.settingsTitle, action: onOpenCalendarSettings)
            .font(.subheadline.weight(.semibold))
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }

    private func detectedCharge(_ prompt: EvDetectedChargePrompt) -> some View {
        let copy = SmartShiftNotice.detectedChargeCopy(prompt)
        return VStack(alignment: .leading, spacing: 10) {
            Label(copy.title, systemImage: "bolt.car.fill").font(.subheadline.weight(.semibold))
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { detectedButtons(copy, prompt) }
                VStack(alignment: .leading, spacing: 8) { detectedButtons(copy, prompt) }
            }
        }
    }

    @ViewBuilder private func detectedButtons(
        _ copy: SmartShiftDetectedChargeCopy, _ prompt: EvDetectedChargePrompt
    ) -> some View {
        ForEach(copy.choices, id: \.candidate.vehicleJobId) { choice in
            Button(choice.label) { onConfirmCharge(choice.candidate, prompt) }
                .emphasisProminentButton()
                .frame(minHeight: 44)
        }
        Button(copy.dismissLabel) { onDismissCharge(prompt) }
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }
}
