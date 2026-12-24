import Combine
import Network
import PWUsageCore
import SwiftUI

struct PWUsageRootView: View {
    @StateObject private var navigationInbox = BatteryHoldNavigationInbox.shared
    @State private var confirmingLockedSignOut = false
    @EnvironmentObject private var model: PWUsageAppModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.demoMode) private var demoMode

    var body: some View {
        Group {
            if let requirement = model.requiredUpdate {
                AppUpdateRequiredView(requirement: requirement) {
                    await model.retryAfterUpdateRequired()
                }
            } else {
                screenContent
            }
        }
        .safeAreaInset(edge: .top) {
            PausedHomeNotice(auth: model.authService)
        }
        .task {
            configureWindowSizeRestrictions()
            model.scenePhaseChanged(isActive: scenePhase == .active)
            await model.bootstrap()
        }
        .task {
            guard !model.isDemo else { return }
            let monitor = NWPathMonitor()
            defer { monitor.cancel() }
            for await path in monitor {
                guard !Task.isCancelled else { return }
                model.networkPathChanged(available: path.status == .satisfied)
            }
        }
        .task(id: scenePhase == .active ? model.needsMembershipRetry : nil) {
            if scenePhase == .active { await model.watchMembership() }
        }
        .task(id: model.offlineAccess?.id) { await model.watchAccess() }
        .task(id: navigationInbox.request?.id) {
            if let url = navigationInbox.take() { await model.openNavigationURL(url) }
        }
        .onOpenURL { navigationInbox.send($0) }
        .overlay(alignment: .top) {
            if model.isBatteryHoldNavigationLoading {
                ProgressView("Loading this control’s site…")
                    .padding().background(.regularMaterial, in: Capsule())
                    .padding()
            }
        }
        .alert("Battery Saver", isPresented: Binding(
            get: { model.batteryHoldNavigationMessage != nil },
            // Only the buttons dismiss this alert; "OK" is what abandons the
            // request, so the binding must not cancel out from under "Try Again".
            set: { if !$0 { model.batteryHoldNavigationMessage = nil } }
        )) {
            if model.pendingBatteryHoldSiteID != nil {
                Button("Try Again") { Task { await model.reloadSitesAfterSignIn() } }
            }
            Button("OK", role: .cancel) { model.cancelBatteryHoldNavigation() }
        } message: {
            Text(model.batteryHoldNavigationMessage ?? "")
        }
        .onChange(of: scenePhase) { _, phase in
            model.scenePhaseChanged(isActive: phase == .active)
        }
        .onAppear {
            configureWindowSizeRestrictions()
            model.scenePhaseChanged(isActive: scenePhase == .active)
        }
    }

    @ViewBuilder
    private var screenContent: some View {
        switch model.screenState {
        case .bootstrapping:
            connectingScreen
        case .signedOut:
            signedOutScreen
        case .signedIn:
            if let coordinator = model.coordinator,
               let site = model.sites.first(where: { $0.id == model.selectedSiteID }) {
                if coordinator.requiresSignIn {
                    connectingScreen
                } else {
                    AppTabView(model: model, coordinator: coordinator, site: site)
                        .environment(\.verifyHomeRefresh, { [weak model, weak coordinator] in
                            guard let model, let coordinator, model.coordinator === coordinator,
                                  model.selectedSiteID == site.id else { return false }
                            return await model.verifyRefreshAccess()
                        })
                        .alert("Home access changed", isPresented: Binding(
                            get: { model.removedHomesMessage != nil },
                            set: { if !$0 { model.removedHomesMessage = nil } }
                        )) {
                            Button("OK") { model.removedHomesMessage = nil }
                        } message: {
                            Text(model.removedHomesMessage ?? "")
                        }
                        .environment(\.reconnectTesla,
                                     TeslaReconnectAction(owner: model) { await model.reconnectTesla() })
                }
            } else {
                errorState
            }
        case .noSites:
            EmptyStateScreen(
                symbol: "house.badge.exclamationmark",
                title: "No Powerwall access",
                message: "You’re still signed in, but this account has no Powerwall access. "
                    + "If someone removed your access in Tesla, ask them to add you again.",
                actionTitle: "Sign out",
                action: { Task { await model.signOut() } }
            )
            .safeAreaInset(edge: .bottom) {
                if !model.isDemo { DeleteAccountButton() }
            }
        case .unavailable:
            errorState
        case let .accountGate(gate):
            accountGateScreen(gate)
        }
    }

    private var connectingScreen: some View {
        VStack(spacing: 14) {
            ProgressView()
            Text("Connecting to \(Brand.name)…").foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SectionTheme.groupedBackground)
    }

    @ViewBuilder
    private func accountGateScreen(_ gate: AuthGate) -> some View {
        // A gate is only ever set from an accounts client, so the fallback is unreachable.
        if let api = model.accountsAPI {
            accountGateScreen(gate, api: api)
        } else {
            signedOutScreen
        }
    }

    @ViewBuilder
    private func accountGateScreen(_ gate: AuthGate, api: any AccountsAPI) -> some View {
        switch gate {
        case let .signIn(passkeysAvailable):
            AccountSignInView(
                model: makeEmailCodeModel(.signIn, api: api),
                passkeys: model.passkeyService(api: api),
                passkeysAvailable: passkeysAvailable,
                canAutoPrompt: model.gate == .signIn(passkeysAvailable: true),
                message: model.signInMessage
            )
        case .confirmEmail:
            ConfirmEmailView(
                model: makeEmailCodeModel(.confirmEmail, api: api),
                isSigningOut: model.isSigningOut,
                onSignOut: { Task { await model.signOut() } }
            )
        case .connectTesla, .reconnectTesla:
            ConnectTeslaView(
                isReconnect: gate == .reconnectTesla,
                isWorking: model.isSigningIn || model.isSigningOut,
                message: model.signInMessage,
                onConnect: { Task { await model.connectTesla() } },
                onSignOut: { Task { await model.signOut() } }
            )
        case .ready, .teslaSignIn:
            // Never routed to an account gate screen; today's Tesla sign-in owns them.
            signedOutScreen
        }
    }

    private func makeEmailCodeModel(_ purpose: EmailCodeModel.Purpose, api: any AccountsAPI) -> EmailCodeModel {
        EmailCodeModel(purpose: purpose, api: api, onSignedIn: {
            await model.refreshGate()
            // Still on this screen's gate: the sign-in did not clear it.
            switch (purpose, model.gate) {
            case (.signIn, .signIn), (.confirmEmail, .confirmEmail): return true
            default: return false
            }
        }, beforeGateRefresh: {
            await model.passkeyService(api: api).offerIfNeeded()
        })
    }

    @ViewBuilder
    private var signedOutScreen: some View {
        if model.allowsTeslaSignIn {
            SignInView(
                isWorking: model.isSigningIn || model.isSigningOut,
                workingTitle: model.isSigningOut ? "Signing out…" : "Connecting…",
                message: model.signInMessage,
                onSignIn: { Task { await model.signIn() } },
                onTryDemo: model.isDemo ? nil : demoMode?.start
            )
        } else if model.isSigningOut {
            connectingScreen
        } else {
            EmptyStateScreen(
                symbol: "wifi.exclamationmark",
                title: "Can’t load sign-in options",
                message: "Check your connection and try again.",
                actionTitle: "Try Again",
                action: { Task { await model.retrySignInOptions() } }
            )
        }
    }

    private func configureWindowSizeRestrictions() {
        #if canImport(UIKit)
            for scene in UIApplication.shared.connectedScenes {
                if let windowScene = scene as? UIWindowScene {
                    windowScene.sizeRestrictions?.minimumSize = CGSize(width: 380, height: 520)
                }
            }
        #endif
    }

    private var errorState: some View {
        EmptyStateScreen(
            symbol: "wifi.exclamationmark",
            title: "Can’t connect right now",
            message: model.expiredAccess?.siteIDs.isEmpty != false
                ? "Check your connection and try loading your sites again."
                : "Your saved readings are hidden. Connect to the internet so we can verify access to your homes.",
            actionTitle: "Try again",
            action: { Task { await model.reloadSitesAfterSignIn() } }
        )
        .safeAreaInset(edge: .bottom) {
            if model.expiredAccess != nil {
                Button("Sign Out", role: .destructive) { confirmingLockedSignOut = true }
                    .confirmationDialog("Sign out and clear saved home data?", isPresented: $confirmingLockedSignOut,
                                        titleVisibility: .visible) {
                        Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
                        Button("Cancel", role: .cancel) {}
                    }
            }
        }
    }
}

private struct PausedHomeNotice: View {
    @ObservedObject var auth: MobileAuthService

    var body: some View {
        if auth.hasPausedHome {
            HStack {
                Text("We’re deleting old energy history for a home. Try connecting it again later.")
                    .font(.callout)
                Button("Dismiss") { auth.hasPausedHome = false }
            }
            .padding()
            .background(.regularMaterial)
        }
    }
}
