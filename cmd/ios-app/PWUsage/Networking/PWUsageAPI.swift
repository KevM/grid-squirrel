import Foundation
import PWUsageCore

final class PWUsageAPI: MobileAuthAPI, Sendable {
    let origin: URL
    let transport: APITransport
    let fileSession: URLSession

    init(
        configuration: AppConfiguration,
        session: URLSession? = nil,
        fileSession: URLSession? = nil,
        appVersion: String? = SharedWebSession.appVersionHeaderValue(),
        onUpdateRequired: (@Sendable (AppUpdateRequirement) -> Void)? = nil
    ) {
        origin = configuration.apiOrigin
        self.fileSession = fileSession ?? URLSession(configuration: Self.makeFileSessionConfiguration())
        transport = APITransport(
            session: session ?? Self.sharedSession(for: configuration.apiOrigin),
            appVersion: appVersion, onUpdateRequired: onUpdateRequired
        )
    }

    private static func sharedSession(for origin: URL) -> URLSession {
        let storage = SharedWebSession.cookieStorage()
        SharedWebSession.migrateSession(for: origin, from: .shared, to: storage)
        return SharedWebSession.makeSession(cookieStorage: storage)
    }

    func setUpdateRequiredHandler(_ handler: (@Sendable (AppUpdateRequirement) -> Void)?) {
        transport.setUpdateRequiredHandler(handler)
    }

    func makeSiteURL(siteID: String, suffix: String, queryItems: [URLQueryItem] = []) throws -> URL {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%?#"))
        guard !siteID.isEmpty, let encodedID = siteID.addingPercentEncoding(withAllowedCharacters: allowed),
              var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw PWUsageAPIError.invalidResponse
        }
        components.percentEncodedPath = "/api/site/\(encodedID)/\(suffix)"
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        components.fragment = nil
        guard let url = components.url else { throw PWUsageAPIError.invalidResponse }
        return url
    }

    func makeURL(path: String, siteID: String? = nil, extra: [URLQueryItem] = []) throws -> URL {
        guard var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw PWUsageAPIError.invalidResponse
        }
        components.path = path
        var items = extra
        if let siteID { items.append(URLQueryItem(name: "siteId", value: siteID)) }
        components.queryItems = items.isEmpty ? nil : items
        guard let url = components.url else { throw PWUsageAPIError.invalidResponse }
        return url
    }
}
