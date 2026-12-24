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

/// A one-shot UI hint scoped to this installation and server. Never identifies an account.
struct PasskeyPreference {
    let defaults: UserDefaults
    let origin: String
    private var key: String { "passkeyPreferred.\(origin)" }

    var isPreferred: Bool {
        get { defaults.bool(forKey: key) }
        nonmutating set { defaults.set(newValue, forKey: key) }
    }
}

/// Passkey sign-in, registration, and the email sign-in offer to save a passkey.
@MainActor
final class PasskeyService: ObservableObject {
    /// A passkey sign-in or registration failure the owner should read; `nil` after a cancel.
    @Published private(set) var message: String?
    @Published private(set) var isWorking = false
    @Published private(set) var isOffering = false
    /// Saving the passkey failed; the offer stays open with the message and a Continue button.
    @Published private(set) var registrationFailed = false

    private let api: any AccountsAPI
    private let authorizer: any PasskeyAuthorizing
    private let preference: PasskeyPreference?
    private let passkeysAvailable: @MainActor () -> Bool
    /// Re-reads the gate; true when it still asks to sign in or could not be read.
    private let refreshGate: @MainActor () async -> Bool
    private var offerContinuation: CheckedContinuation<Void, Never>?
    /// Ignore late ceremony results after sign-out or the end of a registration offer.
    private var ceremonyGeneration = 0

    init(
        api: any AccountsAPI,
        authorizer: any PasskeyAuthorizing,
        preference: PasskeyPreference? = nil,
        passkeysAvailable: @escaping @MainActor () -> Bool,
        refreshGate: @escaping @MainActor () async -> Bool
    ) {
        self.api = api
        self.preference = preference
        self.authorizer = authorizer
        self.passkeysAvailable = passkeysAvailable
        self.refreshGate = refreshGate
    }

    func signInIfPreferred() async {
        guard !Task.isCancelled, !isWorking, !isOffering,
              passkeysAvailable(), preference?.isPreferred == true else { return }
        // Consume before presenting so cancellation and view recreation cannot prompt again.
        preference?.isPreferred = false
        await signInTapped()
    }

    /// Options, then the system sheet, then the server's verify, then a gate read with the new session.
    /// A gate that still asks to sign in (or cannot be read) means the sign-in did not take.
    func signIn() async throws {
        message = nil
        let generation = ceremonyGeneration
        let options = try decode(WebAuthnJSON.AssertionOptions.self, from: await api.passkeySignInOptions())
        try Task.checkCancellation()
        guard generation == ceremonyGeneration else { throw PasskeyError.cancelled }
        let response = try await authorizer.assert(options)
        try Task.checkCancellation()
        guard generation == ceremonyGeneration else { throw PasskeyError.cancelled }
        try await api.verifyPasskeySignIn(response)
        guard generation == ceremonyGeneration else { throw PasskeyError.cancelled }
        // Completing the gate can remove the sign-in view. Let the dashboard load finish.
        let stillSignedOut = await Task { await refreshGate() }.value
        if stillSignedOut { throw PasskeyError.notSignedIn }
        if generation == ceremonyGeneration { preference?.isPreferred = true }
    }

    func register() async throws {
        let generation = ceremonyGeneration
        let options = try decode(WebAuthnJSON.RegistrationOptions.self, from: await api.passkeyRegistrationOptions())
        try Task.checkCancellation()
        guard generation == ceremonyGeneration else { throw PasskeyError.cancelled }
        let response = try await authorizer.register(options)
        try Task.checkCancellation()
        guard generation == ceremonyGeneration else { throw PasskeyError.cancelled }
        try await api.registerPasskey(response)
        if generation == ceremonyGeneration { preference?.isPreferred = true }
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
        } catch is CancellationError {
            return
        } catch PasskeyError.notSignedIn {
            message = "Something went wrong. Try again."
        } catch {
            message = "Couldn't sign in with a passkey. Try again or continue with email."
        }
    }

    // MARK: Offer

    /// Email verification decides eligibility on each sign-in. A previously saved
    /// passkey may have been removed, and this device may now have a different owner.
    func offerIfNeeded() async {
        guard passkeysAvailable(), offerContinuation == nil else { return }
        message = nil
        isOffering = true
        await withCheckedContinuation { offerContinuation = $0 }
    }

    func acceptOffer() async {
        guard isOffering, !registrationFailed, !isWorking else { return }
        isWorking = true
        message = nil
        defer { isWorking = false }
        let generation = ceremonyGeneration
        do {
            try await register()
            if generation == ceremonyGeneration { finishOffer() }
        } catch PasskeyError.cancelled {
            return // Back to the offer, no message.
        } catch {
            guard generation == ceremonyGeneration else { return } // The offer ended while the sheet was up.
            registrationFailed = true
            message = "Could not save the passkey. You can add one later from your account."
        }
    }

    func declineOffer() {
        finishOffer()
    }

    /// The screen went away while the offer was open (the gate moved on): end it, ask again next time.
    func abandonOffer() {
        finishOffer()
    }

    /// The session ended: nothing from it (an open offer, a message) may show on the next sign-in.
    func reset() {
        finishOffer()
    }

    private func finishOffer() {
        ceremonyGeneration += 1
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
