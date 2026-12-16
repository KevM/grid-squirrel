import AuthenticationServices
import Foundation
import PWUsageCore

enum PasskeyError: Error, Equatable {
    case cancelled
    case failed
    /// The server accepted the passkey but the gate still asks to sign in.
    case notSignedIn
}

/// Shows the system passkey sheet and returns the response JSON the server verifies.
protocol PasskeyAuthorizing: Sendable {
    @MainActor func assert(_ options: WebAuthnJSON.AssertionOptions) async throws -> Data
    @MainActor func register(_ options: WebAuthnJSON.RegistrationOptions) async throws -> Data
}

/// Passkey sign-in, registration, and the one-time "Use Face ID next time?" offer.
@MainActor
final class PasskeyService: ObservableObject {
    static let offerSeenKey = "accounts.passkeyOfferSeen"

    /// A passkey sign-in or registration failure the owner should read; `nil` after a cancel.
    @Published private(set) var message: String?
    @Published private(set) var isWorking = false
    @Published private(set) var isOffering = false
    /// Saving the passkey failed; the offer stays open with the message and a Continue button.
    @Published private(set) var registrationFailed = false

    private let api: any AccountsAPI
    private let authorizer: any PasskeyAuthorizing
    private let defaults: UserDefaults
    private let passkeysAvailable: @MainActor () -> Bool
    /// Re-reads the gate; true when it still asks to sign in or could not be read.
    private let refreshGate: @MainActor () async -> Bool
    private var offerContinuation: CheckedContinuation<Void, Never>?
    /// Counts finished offers, so a registration that outlives its offer cannot touch what follows.
    private var offerGeneration = 0

    init(
        api: any AccountsAPI,
        authorizer: any PasskeyAuthorizing,
        defaults: UserDefaults,
        passkeysAvailable: @escaping @MainActor () -> Bool,
        refreshGate: @escaping @MainActor () async -> Bool
    ) {
        self.api = api
        self.authorizer = authorizer
        self.defaults = defaults
        self.passkeysAvailable = passkeysAvailable
        self.refreshGate = refreshGate
    }

    /// Options, then the system sheet, then the server's verify, then a gate read with the new session.
    /// A gate that still asks to sign in (or cannot be read) means the sign-in did not take.
    func signIn() async throws {
        message = nil
        let options = try decode(WebAuthnJSON.AssertionOptions.self, from: await api.passkeySignInOptions())
        let response = try await authorizer.assert(options)
        try await api.verifyPasskeySignIn(response)
        if await refreshGate() { throw PasskeyError.notSignedIn }
    }

    func register() async throws {
        let options = try decode(WebAuthnJSON.RegistrationOptions.self, from: await api.passkeyRegistrationOptions())
        let response = try await authorizer.register(options)
        try await api.registerPasskey(response)
    }

    /// The sign-in button: a cancelled sheet is silent, anything else gets the message.
    func signInTapped() async {
        guard !isWorking else { return }
        isWorking = true
        message = nil
        defer { isWorking = false }
        do {
            try await signIn()
        } catch PasskeyError.cancelled {
            return
        } catch PasskeyError.notSignedIn {
            message = "Something went wrong. Try again."
        } catch {
            message = "Couldn't sign in with a passkey. Try again or continue with email."
        }
    }

    // MARK: Offer

    /// Presents the offer and returns when it is answered, unless passkeys are unavailable or the owner
    /// already answered once on this device.
    func offerIfNeeded() async {
        guard passkeysAvailable(), !defaults.bool(forKey: Self.offerSeenKey), offerContinuation == nil else { return }
        message = nil
        isOffering = true
        await withCheckedContinuation { offerContinuation = $0 }
    }

    func acceptOffer() async {
        guard isOffering, !registrationFailed, !isWorking else { return }
        isWorking = true
        message = nil
        defer { isWorking = false }
        let generation = offerGeneration
        do {
            try await register()
            if generation == offerGeneration {
                finishOffer(markSeen: true)
            } else {
                defaults.set(true, forKey: Self.offerSeenKey) // The passkey was saved even though the offer ended.
            }
        } catch PasskeyError.cancelled {
            return // Back to the offer, no message.
        } catch {
            guard generation == offerGeneration else { return } // The offer ended while the sheet was up.
            registrationFailed = true
            message = "Could not save the passkey. You can add one later from your account."
        }
    }

    func declineOffer() {
        finishOffer(markSeen: true)
    }

    /// The screen went away while the offer was open (the gate moved on): end it, ask again next time.
    func abandonOffer() {
        finishOffer(markSeen: false)
    }

    /// The session ended: nothing from it (an open offer, a message) may show on the next sign-in.
    func reset() {
        finishOffer(markSeen: false)
    }

    private func finishOffer(markSeen: Bool) {
        if markSeen { defaults.set(true, forKey: Self.offerSeenKey) }
        offerGeneration += 1
        isOffering = false
        registrationFailed = false
        message = nil
        offerContinuation?.resume()
        offerContinuation = nil
    }

    private func decode<Options: Decodable>(_: Options.Type, from data: Data) throws -> Options {
        do { return try JSONDecoder().decode(Options.self, from: data) } catch { throw PasskeyError.failed }
    }
}

// MARK: - System implementation

/// The platform passkey sheet. The relying party is the options' `rpId` (the API host, shared with the
/// website through the `webcredentials:` associated domain).
struct SystemPasskeyAuthorizer: PasskeyAuthorizing {
    @MainActor
    func assert(_ options: WebAuthnJSON.AssertionOptions) async throws -> Data {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.rpId)
        let request = provider.createCredentialAssertionRequest(challenge: options.challenge)
        request.userVerificationPreference = .required
        if !options.allowCredentialIDs.isEmpty {
            request.allowedCredentials = options.allowCredentialIDs.map {
                ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
            }
        }
        let authorization = try await PasskeySheet().perform(request)
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
            throw PasskeyError.failed
        }
        return WebAuthnJSON.assertionResponse(
            credentialID: credential.credentialID,
            clientDataJSON: credential.rawClientDataJSON,
            authenticatorData: credential.rawAuthenticatorData,
            signature: credential.signature,
            userHandle: credential.userID
        )
    }

    @MainActor
    func register(_ options: WebAuthnJSON.RegistrationOptions) async throws -> Data {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.rpId)
        let request = provider.createCredentialRegistrationRequest(
            challenge: options.challenge,
            name: options.userName,
            userID: options.userID
        )
        request.userVerificationPreference = .required
        if !options.excludeCredentialIDs.isEmpty {
            request.excludedCredentials = options.excludeCredentialIDs.map {
                ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
            }
        }
        let authorization = try await PasskeySheet().perform(request)
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let attestation = credential.rawAttestationObject
        else { throw PasskeyError.failed }
        return WebAuthnJSON.registrationResponse(
            credentialID: credential.credentialID,
            clientDataJSON: credential.rawClientDataJSON,
            attestationObject: attestation
        )
    }
}

/// One passkey request: keeps the controller and its delegate alive until the sheet answers, and
/// resumes exactly once.
private typealias PasskeySheetDelegate = ASAuthorizationControllerDelegate
    & ASAuthorizationControllerPresentationContextProviding

@MainActor
private final class PasskeySheet: NSObject, PasskeySheetDelegate {
    private var continuation: CheckedContinuation<ASAuthorization, any Error>?
    private var controller: ASAuthorizationController?

    func perform(_ request: ASAuthorizationRequest) async throws -> ASAuthorization {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.controller = controller
            controller.performRequests()
        }
    }

    private func finish(_ result: Result<ASAuthorization, any Error>) {
        guard let continuation else { return }
        self.continuation = nil
        controller = nil
        continuation.resume(with: result)
    }

    nonisolated func authorizationController(
        controller _: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        Task { @MainActor in finish(.success(authorization)) }
    }

    nonisolated func authorizationController(
        controller _: ASAuthorizationController,
        didCompleteWithError error: any Error
    ) {
        let cancelled = (error as? ASAuthorizationError)?.code == .canceled
        Task { @MainActor in finish(.failure(cancelled ? PasskeyError.cancelled : PasskeyError.failed)) }
    }

    nonisolated func presentationAnchor(for _: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated { PresentationAnchor.current() }
    }
}
