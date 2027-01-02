import CryptoKit

import Foundation
import PWUsageCore

extension BatteryHoldActivityCoordinator {
    func tokenReceived(_ token: Data, activityID: String) {
        guard sessionActive, let item = tracked[activityID] else { return }
        let generation = generation
        item.registrations.enqueue(token, sleep: sleep, exhausted: { [logger] in
            logger.error("Live Activity registration failed after retries; next foreground reconcile retries")
        }, attempt: { [weak self, weak item] in
            guard let self, let item, self.generation == generation, tracked[activityID] === item else {
                return .finished
            }
            return await register(token, for: item)
        })
    }

    private func register(_ token: Data, for item: Tracked) async -> BatteryHoldRegistrationQueue.Outcome {
        guard let apnsEnvironment else { return .finished }
        let activityID = item.handle.id
        let attributes = item.handle.attributes
        let digest = SHA256.hash(data: token).map { String(format: "%02x", $0) }.joined()
        if store.entry(attributes.registrationID)?.tokenDigest == digest { return .finished }
        let registration = BatteryHoldActivityRegistration(
            holdId: attributes.holdID,
            registrationId: attributes.registrationID.uuidString.lowercased(),
            pushToken: token.map { String(format: "%02x", $0) }.joined(),
            apnsEnvironment: apnsEnvironment
        )
        let expectedGeneration = generation
        do {
            try await api.registerBatteryHoldActivity(siteID: attributes.siteID, registration: registration)
            guard expectedGeneration == generation else { return .finished }
            store.record(.init(registrationID: attributes.registrationID, siteID: attributes.siteID,
                               holdID: attributes.holdID, tokenDigest: digest))
            // Ended while the request was in flight: don't leave it registered.
            if tracked[activityID] == nil { await unregister(attributes) }
            return .finished
        } catch let error as PWUsageAPIError {
            return await rejectionOutcome(
                for: error, attributes: attributes, activityID: activityID,
                expectedGeneration: expectedGeneration
            )
        } catch {
            return expectedGeneration == generation ? .retry : .finished
        }
    }

    private func rejectionOutcome(
        for error: PWUsageAPIError,
        attributes: BatteryHoldActivityAttributes,
        activityID: String,
        expectedGeneration: Int
    ) async -> BatteryHoldRegistrationQueue.Outcome {
        guard expectedGeneration == generation else { return .finished }
        switch error {
        case .signInRequired, .updateRequired:
            return .finished
        case .requestRejected(403, _):
            // Access to this site is gone: clear its private presentation.
            if let item = tracked[activityID] { await end(item, as: nil, immediately: true) }
            return .finished
        case .requestRejected(404, _), .requestRejected(410, _):
            // The hold ended or this registration was retired; the site's status says which.
            await refreshSite(attributes.siteID)
            return .finished
        case .requestRejected(let status, let message):
            logger.error("""
            Live Activity registration rejected: \(status, privacy: .public) \
            \(message ?? "", privacy: .public)
            """)
            return .finished
        case .recoverableServerError, .invalidResponse:
            return .retry
        }
    }

    func unregister(_ attributes: BatteryHoldActivityAttributes) async {
        await unregister(siteID: attributes.siteID, registrationID: attributes.registrationID)
    }

    func unregister(siteID: String, registrationID: UUID) async {
        let generation = generation
        guard sessionActive else { return }
        do {
            try await api.unregisterBatteryHoldActivity(siteID: siteID, registrationID: registrationID)
            guard generation == self.generation else { return }
            store.remove(registrationID)
        } catch PWUsageAPIError.requestRejected {
            guard generation == self.generation else { return }
            store.remove(registrationID)
        } catch {
            // Kept for the next reconcile; expiry and invalid-token cleanup cover the rest.
        }
    }
}
