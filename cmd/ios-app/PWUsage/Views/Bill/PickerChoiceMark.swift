import SwiftUI

/// The trailing mark on a picker row: a spinner while it saves, a check once saved.
struct PickerChoiceMark: View {
    let choice: PickerChoice?
    let id: String

    var body: some View {
        switch choice {
        case .saving(id):
            ProgressView()
        case .saved(id):
            Image(systemName: "checkmark")
                .fontWeight(.semibold)
                .foregroundStyle(Color.emphasis)
                .accessibilityHidden(true)
        default:
            EmptyView()
        }
    }
}
