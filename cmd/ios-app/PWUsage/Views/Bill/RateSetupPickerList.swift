import SwiftUI

/// Prevent a save from outliving its sheet. Keep the row and its progress mark
/// at full contrast while blocking further taps and interactive dismissal.
struct RateSetupPickerList<Outcome, Content: View>: View {
    let submission: PickerSubmission<Outcome>
    @ViewBuilder let content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            if let message = submission.errorMessage {
                Section {
                    Text(message).font(.footnote).foregroundStyle(.red)
                }
            }
            content()
        }
        .allowsHitTesting(!submission.isSaving && !submission.isDone)
        .interactiveDismissDisabled(submission.isSaving)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel") { dismiss() }
                    .disabled(submission.isSaving)
            }
        }
    }
}

struct RateSetupChoiceRow<Label: View>: View {
    let id: String
    let choice: PickerChoice?
    let select: @MainActor () async -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button {
            Task { await select() }
        } label: {
            HStack {
                label()
                Spacer(minLength: 8)
                PickerChoiceMark(choice: choice, id: id)
            }
        }
        .accessibilityAddTraits(choice?.id == id ? .isSelected : [])
    }
}
