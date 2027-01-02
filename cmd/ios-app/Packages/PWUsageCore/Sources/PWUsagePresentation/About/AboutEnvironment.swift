import Foundation

/// Uses the resolved endpoint, including a fallback or a device-specific override.
struct AboutEnvironment {
    let name: String
    let server: String?

    init(apiOrigin: URL?) {
        guard let apiOrigin, let host = apiOrigin.host?.lowercased() else {
            name = "Demo"
            server = nil
            return
        }
        switch AppConfiguration.environment(for: apiOrigin) {
        case .production:
            name = "Production"
            server = nil
        case .beta:
            name = "Beta"
            server = Self.serverName(host, port: apiOrigin.port)
        case .development:
            name = "Dev"
            server = Self.serverName(host, port: apiOrigin.port)
        }
    }

    private static func serverName(_ host: String, port: Int?) -> String {
        host + (port.map { ":\($0)" } ?? "")
    }

    static let support = AppConfiguration.defaultAPIOrigin.appendingPathComponent("support")
    static let privacy = AppConfiguration.defaultAPIOrigin.appendingPathComponent("privacy")
}
