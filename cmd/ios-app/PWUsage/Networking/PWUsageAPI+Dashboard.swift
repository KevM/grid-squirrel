import Foundation
import PWUsageCore

extension PWUsageAPI {
    func fetchSites() async throws -> [MobileSite] {
        let request = URLRequest(url: try makeURL(path: "/api/sites"), cachePolicy: .reloadIgnoringLocalCacheData)
        let (data, response) = try await transport.send(request)
        if response.statusCode == 403 { throw PWUsageAPIError.signInRequired }
        _ = try transport.check(response, data: data)
        do {
            return try MobileContractDecoder.make().decode([MobileSite].self, from: data)
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "power")
        let data = try await transport.get(url)
        do {
            return try MobileContractDecoder.make().decode(MobileLivePowerResponse.self, from: data)
                .validating(siteID: siteID)
        } catch let error as MobileLivePowerResponse.ContractError { throw error } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func refreshToday(
        siteID: String,
        request: SiteTodayRefreshRequest
    ) async throws -> SiteTodayRefreshResponse {
        var outgoing = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "days/today/refresh"))
        outgoing.httpMethod = "POST"
        outgoing.setValue("application/json", forHTTPHeaderField: "Content-Type")
        outgoing.httpBody = try JSONEncoder().encode(request)
        let data = try await transport.perform(outgoing)
        do {
            return try MobileContractDecoder.make().decode(SiteTodayRefreshResponse.self, from: data)
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        try await fetchBill(siteID: siteID, reusing: nil)
    }

    func fetchBill(siteID: String, reusing cached: MobileBillResponse?) async throws -> MobileBillResponse {
        let revision = cached?.site.id == siteID ? cached?.revision : nil
        let extra = [URLQueryItem(name: "outlook", value: "1"),
                     URLQueryItem(name: "knownRevision", value: revision ?? "")]
        let url = try makeSiteURL(siteID: siteID, suffix: "bill-summary", queryItems: extra)
        let (body, http) = try await transport.send(URLRequest(url: url))
        if http.statusCode == 304, revision != nil, let cached {
            return try cached.validating(siteID: siteID)
        }
        let data = try transport.check(http, data: body)
        do {
            return try MobileContractDecoder.make().decode(MobileBillResponse.self, from: data)
                .validating(siteID: siteID)
        } catch let error as MobileBillResponse.ContractError {
            throw error
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func setBillingDay(siteID: String, day: Int) async throws -> MobileBillingDay {
        guard MobileBillingDay.validDays.contains(day) else { throw PWUsageAPIError.invalidResponse }
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "billing-day"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(BillingDayRequest(billingDay: day))
        let data = try await transport.perform(request)
        do {
            return try JSONDecoder().decode(MobileBillingDay.self, from: data)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "load-planning-context")
        let data = try await transport.get(url)
        do {
            return try MobileContractDecoder.make().decode(MobileLoadPlanningContextResponse.self, from: data)
        } catch let error as MobileLoadPlanningContextResponse.ContractError {
            throw error
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchSiteDays(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> SiteDaysResponse {
        var items = [URLQueryItem(name: "from", value: from)]
        if let changedSince {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            items.append(URLQueryItem(name: "changedSince", value: formatter.string(from: changedSince)))
        }
        let url = try makeSiteURL(siteID: siteID, suffix: "days", queryItems: items)
        let data = try await transport.get(url)
        do { return try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: data) } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    private struct BillingDayRequest: Encodable { let billingDay: Int }
}
