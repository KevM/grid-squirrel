import PWUsageCore
import SwiftUI

extension View {
    /// Shows the store's last failed write, and clears it on OK. A view that presents a sheet can't present
    /// an alert too, so it passes `isSuppressed` while that sheet is up and the sheet shows the alert itself.
    func jobsErrorAlert(_ store: LoadProfileStore, isSuppressed: Bool = false) -> some View {
        alert("Couldn’t update jobs", isPresented: Binding(
            get: { store.lastError != nil && !isSuppressed },
            set: { if !$0 { store.lastError = nil } }
        )) {
            Button("OK", role: .cancel) { store.lastError = nil }
        } message: {
            Text(store.lastError ?? "")
        }
    }
}

/// The saved-copy note under the Job selector.
struct SmartShiftJobsOfflineNote: View {
    @ObservedObject var store: LoadProfileStore

    var body: some View {
        if SmartShiftJobsNotice.from(store.loadState) == .offline {
            Text(SmartShiftJobsNotice.offlineMessage)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
