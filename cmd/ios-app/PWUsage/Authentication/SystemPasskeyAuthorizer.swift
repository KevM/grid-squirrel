import AuthenticationServices
import Foundation
import PWUsageCore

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
