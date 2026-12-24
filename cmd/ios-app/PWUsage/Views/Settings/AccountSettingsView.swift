import SwiftUI

struct AccountSettingsView: View {
    let accountURL: URL
    let passkeys: PasskeyService?
    @EnvironmentObject private var app: PWUsageAppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = AccountSettingsModel()
    @State private var sheetTask: Task<Void, Never>?
    @State private var confirmation: AccountSettingsModel.Action?
    @State private var refresh = 0

    private var api: (any AccountSettingsAPI)? { app.accountsAPI as? any AccountSettingsAPI }

    var body: some View {
        List {
            Group {
                if api != nil, passkeys != nil {
                    if model.loading, model.details == nil { ProgressView("Loading account…") }
                    if let account = model.details {
                        identity(account)
                        tesla(account)
                    }
                    if let keys = model.keys { passkeySection(keys) }
                    Section("Security") {
                        Button("Sign Out Everywhere", role: .destructive) { confirmation = .signOut }
                    }
                }
            }
            .disabled(model.loading || app.isSigningIn)
            Section {
                Link(destination: accountURL) {
                    Label("Manage Account in Safari", systemImage: "arrow.up.right.square")
                }
            }
            AccountDangerZone()
        }
        .disabled(model.pending != nil)
        .safeAreaInset(edge: .bottom) { feedback }
        .navigationTitle("Account")
        .inlineNavigationTitle()
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, model.pending == nil { refresh += 1 }
        }
        .task(id: refresh) { if let api { await model.load(api) } }
        .refreshable { if let api { await model.load(api) } }
        .onDisappear { sheetTask?.cancel() }
        .alert(confirmation?.title ?? "", isPresented: Binding(
            get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }
        ), presenting: confirmation) { choice in
            Button(choice.title, role: .destructive) { run(choice) }
            Button("Cancel", role: .cancel) {}
        } message: { choice in Text(choice.warning) }
    }

    private func identity(_ account: AccountDetails) -> some View {
        Section("Sign-In Email") {
            if let email = account.email, account.verified {
                VStack(alignment: .leading, spacing: 4) {
                    Text(email).textSelection(.enabled)
                    Label("Verified", systemImage: "checkmark.seal.fill")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } else {
                Text("Email not verified")
            }
        }
    }

    private func tesla(_ account: AccountDetails) -> some View {
        Section("Tesla") {
            LabeledContent("Connection", value: account.tesla.label)
            Button("Reconnect Tesla") {
                sheetTask = Task { await app.reconnectTesla(); refresh += 1 }
            }
            .disabled(app.isSigningIn)
            if account.tesla != .disconnected {
                Button("Disconnect Tesla", role: .destructive) { confirmation = .disconnect }
            }
            if let message = app.signInMessage { Text(message).font(.footnote) }
        }
    }

    private func passkeySection(_ keys: [AccountPasskey]) -> some View {
        Section("Passkeys (\(keys.count))") {
            ForEach(keys) { key in
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Added \(key.createdAt.formatted(date: .abbreviated, time: .shortened))")
                        Text(key.lastUsedAt.map { "Last used \($0.formatted(date: .abbreviated, time: .shortened))" }
                            ?? "Never used")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Remove", role: .destructive) { confirmation = .remove(key) }
                        .buttonStyle(.borderless)
                        .frame(minHeight: 44)
                }
            }
            Button { run(.add) } label: {
                Label("Add Passkey", systemImage: "person.badge.key")
            }
            .accessibilityIdentifier("account.add-passkey")
        }
    }

    @ViewBuilder
    private var feedback: some View {
        if model.pending != nil {
            ProgressView().padding()
        } else if let message = model.message {
            VStack {
                Text(message).font(.footnote)
                if model.needsRetry { Button("Try Again") { refresh += 1 } }
            }
            .frame(maxWidth: .infinity)
            .padding()
            .background(.regularMaterial)
        }
    }

    private func run(_ choice: AccountSettingsModel.Action) {
        guard let api, let passkeys else { return }
        let scope = app.accountScopeID
        // Only presentation belongs to the view. Confirmed server changes must
        // finish local cleanup even when signing out removes this screen.
        let task = Task { [app, model] in
            guard app.accountScopeID == scope, app.screenState == .signedIn, !app.isSigningOut,
                  await model.perform(choice, api: api, service: passkeys), app.accountScopeID == scope else { return }
            switch choice {
            case .disconnect: app.teslaDisconnected(scope: scope)
            case .signOut: await app.signOut()
            case .add, .remove: break
            }
        }
        if choice == .add { sheetTask = task }
    }
}

struct AccountDangerZone: View {
    var body: some View {
        Section("Danger Zone") {
            DeleteAccountButton()
                .buttonStyle(.bordered)
                .tint(.red)
        }
    }
}

extension AccountDetails.TeslaStatus {
    var label: String {
        switch self {
        case .connected: "Connected"
        case .disconnected: "Disconnected"
        case .reconnect: "Reconnect required"
        }
    }
}

extension AccountSettingsModel.Action {
    var title: String {
        switch self {
        case .add: "Add Passkey"
        case .remove: "Remove Passkey"
        case .disconnect: "Disconnect Tesla"
        case .signOut: "Sign Out Everywhere"
        }
    }

    var warning: String {
        switch self {
        case .add: ""
        case .remove(let key):
            "The passkey added \(key.createdAt.formatted(date: .abbreviated, time: .shortened)) will stop working. "
                + "You can still sign in with email. Your password manager may keep a copy."
        case .disconnect:
            "Grid Squirrel will stop updating your homes until you reconnect Tesla. Your saved history stays."
        case .signOut:
            "This signs you out on every device, including this one, disconnects all connected apps "
                + "and revokes all integration tokens."
        }
    }
}
