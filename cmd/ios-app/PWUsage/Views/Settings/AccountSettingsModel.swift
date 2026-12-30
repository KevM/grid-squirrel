import Foundation
import Observation

@MainActor
@Observable
final class AccountSettingsModel {
    enum Page {
        case account, tesla
    }

    enum Action: Equatable {
        case add, remove(AccountPasskey), disconnect, signOut
    }

    private(set) var details: AccountDetails?
    private(set) var keys: [AccountPasskey]?
    private(set) var loading = true
    private(set) var pending: Action?
    private(set) var message: String?
    private(set) var needsRetry = false
    private var revision = 0

    func showsSafariFallback(nativeAvailable: Bool) -> Bool {
        !nativeAvailable || (!loading && needsRetry)
    }

    func load(_ api: any AccountSettingsAPI, page: Page = .account) async {
        guard pending == nil else { return }
        revision += 1
        let request = revision
        loading = true
        needsRetry = false
        message = nil
        do {
            let account = try await api.accountDetails()
            guard request == revision, !Task.isCancelled else { return }
            details = account
        } catch {
            guard request == revision, !Task.isCancelled else { return }
            details = nil
            needsRetry = true
        }
        // Tesla uses the account endpoint, but has no dependency on the passkey list.
        if page == .tesla {
            loading = false
            if needsRetry { message = "Couldn’t load the Tesla connection." }
            return
        }
        do {
            let list = try await api.passkeySummaries()
            guard request == revision, !Task.isCancelled else { return }
            keys = list
        } catch {
            guard request == revision, !Task.isCancelled else { return }
            keys = nil
            needsRetry = true
        }
        loading = false
        if needsRetry { message = "Couldn't load all account details." }
    }

    private func prepare(_ action: Action) -> Bool {
        guard pending == nil, !Task.isCancelled else { return false }
        if loading {
            // Revocation needs no account metadata. Ignore late reads, including stale passkeys.
            guard action == .signOut else {
                message = "Account refreshing. Try again when it finishes."
                return false
            }
            revision += 1
            loading = false
            needsRetry = true
        }
        return true
    }

    /// Only a confirmed action may change the app's sign-in gate.
    func perform(_ action: Action, api: any AccountSettingsAPI, service: PasskeyService) async -> Bool {
        guard prepare(action) else { return false }
        pending = action
        defer { pending = nil }
        message = nil
        do {
            switch action {
            case .add:
                guard keys != nil else { return false }
                try await service.register()
                await refreshAfterRegistration(api)
            case .remove(let key):
                guard keys?.contains(key) == true else {
                    message = "Passkey list changed. Check your passkeys and try again."
                    return false
                }
                try await api.removePasskey(id: key.id)
                keys?.removeAll { $0.id == key.id }
                message = "Passkey removed from Grid Squirrel."
            case .disconnect:
                guard let details, details.tesla != .disconnected else {
                    message = "Check your Tesla connection and try again."
                    return false
                }
                try await api.disconnectTesla()
            case .signOut:
                try await api.signOutEverywhere()
            }
            return true
        } catch {
            guard !Task.isCancelled, error as? PasskeyError != .cancelled else { return false }
            message = Self.failure(action, error: error)
            return false
        }
    }

    private func refreshAfterRegistration(_ api: any AccountSettingsAPI) async {
        do {
            keys = try await api.passkeySummaries()
            message = "Passkey saved."
        } catch {
            keys = nil
            needsRetry = true
            message = "Passkey saved. Refresh to see your passkeys."
        }
    }

    private static func failure(_ action: Action, error: any Error) -> String {
        let reason = error as? AccountsAPIError
        switch action {
        case .add:
            return reason == .rejected(statusCode: 409)
                ? "You've reached the passkey limit. Remove one first." : "Couldn't save the passkey. Try again."
        case .remove:
            return "Couldn't remove the passkey. Refresh and try again."
        case .disconnect:
            return reason == .rejected(statusCode: 423)
                ? "Wait for Battery Saver to restore your backup reserve before disconnecting Tesla."
                : "Couldn't disconnect Tesla. Try again."
        case .signOut:
            return "Couldn't sign out everywhere. Try again."
        }
    }
}
