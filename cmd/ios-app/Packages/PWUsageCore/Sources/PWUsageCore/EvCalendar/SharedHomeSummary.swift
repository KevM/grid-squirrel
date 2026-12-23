/// Settings only needs member and integration labels. Ignore individual departures in the response.
public struct SharedHomeSummary: Codable, Equatable, Sendable {
    public let members: [String]
    public let integrations: [String]
}
