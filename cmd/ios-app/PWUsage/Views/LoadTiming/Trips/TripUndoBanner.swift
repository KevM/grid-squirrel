import SwiftUI

struct TripUndoBanner: View {
    let model: EvTripsModel

    var body: some View {
        if let message = model.undoMessage, let deadline = model.undoDeadline {
            HStack(spacing: 16) {
                Text(message)
                Button("Undo") {
                    guard model.undoDeadline == deadline else { return }
                    model.undoChange()
                }
                .buttonStyle(.borderless)
                .fontWeight(.semibold)
                .frame(minWidth: 44, minHeight: 44)
            }
            .font(.callout)
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .background(.thickMaterial, in: RoundedRectangle(cornerRadius: 20))
            .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
            .padding(8)
            .task(id: deadline) {
                AccessibilityNotification.Announcement(message + ". Undo available.").post()
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
                model.expireUndo(at: .now)
            }
        }
    }
}
