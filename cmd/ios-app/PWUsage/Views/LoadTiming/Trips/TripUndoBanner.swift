import SwiftUI

struct TripUndoBanner: View {
    let model: EvTripsModel

    var body: some View {
        if let message = model.undoMessage, let deadline = model.undoDeadline {
            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(message)
                    if let detail = model.undoDetail {
                        Text(detail).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                Button("Undo") {
                    guard model.undoDeadline == deadline else { return }
                    model.undoChange()
                }
                .buttonStyle(.borderless)
                .fontWeight(.semibold)
                .frame(minWidth: 44, minHeight: 44)
                .fixedSize()
            }
            .font(.callout)
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .background(.thickMaterial, in: RoundedRectangle(cornerRadius: 20))
            .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
            .padding(8)
            .onChange(of: message, initial: true) {
                let detail = model.undoDetail.map { " " + $0 } ?? ""
                AccessibilityNotification.Announcement(message + "." + detail + " Undo available.").post()
            }
            .task(id: deadline) {
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
                model.expireUndo(at: .now)
            }
        }
    }
}
