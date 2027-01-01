import Foundation
import PWUsageCore

extension PWUsageAPI {
    func fetchBatteryHold(siteID: String) async throws -> BatteryHoldResponse {
        let data = try await transport.get(makeSiteURL(siteID: siteID, suffix: "battery-hold"))
        do {
            return try MobileContractDecoder.make().decode(BatteryHoldResponse.self, from: data)
                .validating(siteID: siteID)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func sendBatteryHoldCommand(siteID: String, command: BatteryHoldCommand) async throws -> BatteryHoldCommandResult {
        if case .park(let choice) = command, !choice.isValid { throw PWUsageAPIError.invalidResponse }
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "battery-hold"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(command)
        let (body, http) = try await transport.send(request)
        // The start guard rejects before dispatch. Other 5xx responses leave the command outcome uncertain.
        if case .park = command, http.statusCode == 503,
           let failure = try? JSONDecoder().decode(APITransport.ErrorResponse.self, from: body),
           failure.error == "battery_saver_starts_paused" {
            throw PWUsageAPIError.requestRejected(statusCode: http.statusCode, message: failure.error)
        }
        let data = try transport.check(http, data: body)
        do {
            return try MobileContractDecoder.make().decode(BatteryHoldCommandResult.self, from: data)
                .validating(siteID: siteID, command: command)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func registerBatteryHoldActivity(siteID: String, registration: BatteryHoldActivityRegistration) async throws {
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "battery-hold/activities"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(registration)
        _ = try await transport.perform(request)
    }

    func unregisterBatteryHoldActivity(siteID: String, registrationID: UUID) async throws {
        let query = [URLQueryItem(name: "registrationId", value: registrationID.uuidString.lowercased())]
        let url = try makeSiteURL(siteID: siteID, suffix: "battery-hold/activities", queryItems: query)
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        _ = try await transport.perform(request)
    }
}
