import SwiftUI

struct AccountSettingsView: View {
    let page: AccountSettingsModel.Page
    let accountURL: URL?
    let passkeys: PasskeyService?
    let onSignOut: () -> Void
    @State private var isConfirmingSignOut = false
    @EnvironmentObject private var app: PWUsageAppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = AccountSettingsModel()
    @State private var sheetTask: Task<Void, Never>?
    @State private var confirmation: AccountSettingsModel.Action?
    @State private var refresh = 0
    @State private var editingEmail = false

    private var api: (any AccountSettingsAPI)? {
        accountURL == nil ? nil : app.accountsAPI as? any AccountSettingsAPI
    }

    private var nativeAvailable: Bool { api != nil && passkeys != nil }

    var body: some View {
        List {
            if nativeAvailable {
                nativeSections
                    .disabled(model.loading || app.isSigningIn)
            }
            if let accountURL, model.showsSafariFallback(nativeAvailable: nativeAvailable) {
                Section {
                    Link(destination: accountURL) {
                        Label(page == .tesla ? "Manage Tesla in Safari" : "Manage Account in Safari",
                              systemImage: "arrow.up.right.square")
                    }
                }
            }
            if page == .account {
                signOutSection
                    .disabled(app.isSigningIn || app.isSigningOut)
                AccountDangerZone(onSignOutEverywhere: nativeAvailable ? { confirmation = .signOut } : nil)
                    .disabled(app.isSigningIn)
            }
        }
        .disabled(model.pending != nil)
        .safeAreaInset(edge: .bottom) { feedback }
        .navigationTitle(page == .tesla ? "Tesla Powerwall" : "Account")
        .inlineNavigationTitle()
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, model.pending == nil { refresh += 1 }
        }
        .task(id: refresh) { if let api { await model.load(api, page: page) } }
        .refreshable { if let api { await model.load(api, page: page) } }
        .sheet(isPresented: $editingEmail, onDismiss: { refresh += 1 }, content: {
            if let accounts = app.accountsAPI {
                AccountEmailEditor(api: accounts)
            }
        })
        .onDisappear { sheetTask?.cancel() }
        .alert(confirmation?.title ?? "", isPresented: Binding(
            get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }
        ), presenting: confirmation) { choice in
            Button(choice.title, role: .destructive) { run(choice) }
            Button("Cancel", role: .cancel) {}
        } message: { choice in Text(choice.warning) }
    }

    @ViewBuilder
    private var nativeSections: some View {
        if model.loading, model.details == nil {
            ProgressView(page == .tesla ? "Loading Tesla connection…" : "Loading account…")
        }
        switch page {
        case .account:
            if let account = model.details { identity(account) }
            if let keys = model.keys { passkeySection(keys) }
        case .tesla:
            if let account = model.details { tesla(account) }
        }
    }

    private var signOutSection: some View {
        Section {
            Button { isConfirmingSignOut = true } label: {
                Label("Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("account.sign-out")
            .confirmationDialog("Sign out of \(Brand.name) on this device?", isPresented: $isConfirmingSignOut,
                                titleVisibility: .visible) {
                Button("Sign Out", role: .destructive, action: onSignOut)
                Button("Cancel", role: .cancel) {}
            }
        }
    }

    private func identity(_ account: AccountDetails) -> some View {
        Section("Sign-In Email") {
            DisclosureGroup {
                if let date = account.membershipDate {
                    LabeledContent {
                        Text(date, format: .dateTime.month(.wide).year())
                    } label: {
                        Label("Member since", systemImage: "calendar")
                    }
                }
                Button { editingEmail = true } label: {
                    Label(account.verified ? "Change Email" : "Add Email", systemImage: "pencil")
                }
            } label: {
                if let email = account.email, account.verified {
                    Label {
                        Text(verbatim: email).foregroundStyle(.primary)
                    } icon: {
                        connectionIcon("envelope.fill", badge: "checkmark.circle.fill", color: .green)
                    }
                    .accessibilityValue("Verified")
                } else {
                    Label("Email not verified", systemImage: "envelope.badge")
                }
            }
        }
    }

    private func connectionIcon(_ symbol: String, badge: String, color: Color) -> some View {
        Image(systemName: symbol)
            .font(.title2)
            .overlay(alignment: .bottomTrailing) {
                Image(systemName: badge)
                    .font(.caption2.bold())
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(.white, color)
                    .background(.background, in: Circle())
                    .offset(x: 3, y: 2)
            }
            .accessibilityHidden(true)
    }

    private func tesla(_ account: AccountDetails) -> some View {
        Section {
            LabeledContent {
                Text(account.tesla.label)
            } label: {
                Label {
                    Text("Tesla")
                } icon: {
                    connectionIcon("bolt.circle.fill", badge: account.tesla.statusSymbol,
                                   color: account.tesla == .connected ? .green : .orange)
                }
            }
            .accessibilityIdentifier("account.tesla")
            teslaDetails(account)
        }
    }

    @ViewBuilder
    private func teslaDetails(_ account: AccountDetails) -> some View {
        let status = account.tesla
        if status == .connected {
            ForEach(app.sites) { site in
                Label {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(site.name)
                        if let equipment = account.powerwalls?[site.id] {
                            PowerwallSummary(equipment: equipment)
                        }
                    }
                } icon: {
                    Image(systemName: "house").foregroundStyle(.secondary)
                }
            }
        } else {
            Text("Reconnect Tesla to resume energy updates.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        if status.showsReconnect {
            Button {
                sheetTask = Task { await app.reconnectTesla(); refresh += 1 }
            } label: {
                Label("Reconnect Tesla", systemImage: "arrow.triangle.2.circlepath")
            }
            if let message = app.signInMessage { Text(message).font(.footnote) }
        }
        if status != .disconnected {
            Button(role: .destructive) { confirmation = .disconnect } label: {
                Label("Disconnect Tesla", systemImage: "minus.circle")
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("account.disconnect-tesla")
        }
    }

    private func passkeySection(_ keys: [AccountPasskey]) -> some View {
        Section("Passkeys") {
            ForEach(keys) { key in
                HStack {
                    Image(systemName: "key.fill")
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Added \(key.createdAt.formatted(date: .abbreviated, time: .shortened))")
                        Text(key.lastUsedAt.map { "Last used \($0.formatted(date: .abbreviated, time: .shortened))" }
                            ?? "Never used")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(role: .destructive) { confirmation = .remove(key) } label: {
                        Label("Remove Passkey", systemImage: "minus.circle")
                            .labelStyle(.iconOnly)
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityHint("Added \(key.createdAt.formatted(date: .abbreviated, time: .shortened))")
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
                if model.needsRetry {
                    Button { refresh += 1 } label: { Label("Try Again", systemImage: "arrow.clockwise") }
                }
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
            case .disconnect: await app.teslaDisconnected(scope: scope)
            case .signOut: await app.signOut()
            case .add, .remove: break
            }
        }
        if choice == .add { sheetTask = task }
    }
}

private struct AccountDangerZone: View {
    var onSignOutEverywhere: (() -> Void)?

    var body: some View {
        Section("Danger Zone") {
            if let onSignOutEverywhere {
                Button(role: .destructive, action: onSignOutEverywhere) {
                    Label("Sign Out Everywhere", systemImage: "desktopcomputer.and.iphone")
                        .frame(minHeight: 44)
                }
            }
            DeleteAccountButton()
        }
    }
}

extension AccountDetails.TeslaStatus {
    var showsReconnect: Bool { self != .connected }

    var statusSymbol: String {
        switch self {
        case .connected: "checkmark.circle.fill"
        case .disconnected: "xmark.circle.fill"
        case .reconnect: "exclamationmark.triangle.fill"
        }
    }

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
            "Homes that rely on this connection will stop updating. You can still browse homes you keep access to."
        case .signOut:
            "This signs you out on every device, including this one, disconnects all connected apps "
                + "and revokes all integration tokens."
        }
    }
}

struct PowerwallSummary: View {
    let equipment: AccountDetails.Powerwall
    @Environment(\.locale) private var locale

    var body: some View {
        let name = equipment.equipmentLabel
        Group {
            if let installation = equipment.installationLabel(locale: locale) {
                ViewThatFits(in: .horizontal) {
                    Text("\(name) · \(installation)").fixedSize()
                    Text("\(name)\n\(installation)").fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text(name)
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
}

private struct AccountEmailEditor: View {
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model: EmailCodeModel

    init(api: any AccountsAPI) {
        _model = StateObject(wrappedValue: EmailCodeModel(purpose: .confirmEmail, api: api, onSignedIn: { false }))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                EmailCodeView(model: model, emailButtonTitle: "Send Code")
                    .frame(maxWidth: 420)
                    .padding()
            }
            .navigationTitle("New Sign-In Email")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(model.isWorking)
                }
            }
        }
        .interactiveDismissDisabled(model.isWorking)
        .onChange(of: model.step) { _, step in
            if step == .done { dismiss() }
        }
    }
}
