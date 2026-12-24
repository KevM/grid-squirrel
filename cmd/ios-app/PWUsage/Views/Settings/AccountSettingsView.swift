import SwiftUI

struct AccountSettingsView: View {
    let accountURL: URL
    let passkeys: PasskeyService?
    @State private var model = AccountPasskeysModel()
    @State private var action: Task<Void, Never>?
    @State private var refresh = 0
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        List {
            if let passkeys, model.state != .unsupported {
                Section {
                    passkeyControls(passkeys)
                } footer: {
                    if let message = model.message { Text(message) }
                }
            }
            Section {
                Link(destination: accountURL) {
                    Label("Manage Account in Safari", systemImage: "arrow.up.right.square")
                }
            }
        }
        .navigationTitle("Account")
        .inlineNavigationTitle()
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, !model.isAdding { refresh += 1 }
        }
        .task(id: refresh) {
            if let passkeys { await model.load(passkeys) }
        }
        .onDisappear { action?.cancel() }
    }

    @ViewBuilder
    private func passkeyControls(_ service: PasskeyService) -> some View {
        switch model.state {
        case .loading:
            ProgressView("Checking passkeys…")
        case .unsupported:
            EmptyView()
        case .failed:
            Button("Try Again") { refresh += 1 }
        case .ready(let count), .adding(let count):
            LabeledContent("Passkeys", value: count.formatted())
            Button {
                action = Task { await model.add(service) }
            } label: {
                HStack {
                    Label("Add Passkey", systemImage: "person.badge.key")
                    if model.isAdding {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(model.isAdding)
            .accessibilityIdentifier("account.add-passkey")
        }
    }
}

@MainActor
@Observable
final class AccountPasskeysModel {
    enum State: Equatable {
        case loading, unsupported, failed, ready(Int), adding(Int)
    }

    private(set) var state = State.loading
    private(set) var message: String?

    var isAdding: Bool {
        if case .adding = state { return true }
        return false
    }

    func load(_ service: PasskeyService) async {
        guard !isAdding else { return }
        state = .loading
        message = nil
        do {
            let count = try await service.passkeyCount()
            guard !Task.isCancelled else { return }
            state = count.map(State.ready) ?? .unsupported
        } catch {
            guard !Task.isCancelled else { return }
            state = .failed
            message = "Couldn't check your passkeys."
        }
    }

    func add(_ service: PasskeyService) async {
        guard case .ready(let count) = state, !Task.isCancelled else { return }
        state = .adding(count)
        message = nil
        do {
            try await service.register()
            state = .ready(count + 1)
            message = "Passkey saved."
        } catch {
            state = .ready(count)
            guard !Task.isCancelled, error as? PasskeyError != .cancelled else { return }
            if error as? AccountsAPIError == .rejected(statusCode: 409) {
                message = "You've reached the passkey limit. Remove one in Safari first."
            } else {
                message = "Couldn't save the passkey. Try again."
            }
        }
    }
}
