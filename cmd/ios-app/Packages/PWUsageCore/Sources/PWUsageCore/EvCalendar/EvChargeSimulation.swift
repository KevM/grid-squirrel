public struct EvChargeEdit: Codable, Equatable, Sendable {
    public let sessionKey: String
    public let gapKey: String?
    public let kind: String

    public init(sessionKey: String, gapKey: String? = nil) {
        self.sessionKey = sessionKey
        self.gapKey = gapKey
        kind = gapKey == nil ? "skip" : "move"
    }
}

public struct EvChargeSimulation: Equatable, Sendable {
    private var history: [String: [EvChargeEdit]] = [:]
    public init() {}

    public var edits: [EvChargeEdit] { history.keys.sorted().compactMap { history[$0]?.last } }

    public mutating func apply(_ edit: EvChargeEdit) {
        guard history[edit.sessionKey]?.last != edit else { return }
        history[edit.sessionKey, default: []].append(edit)
    }

    public mutating func undo(_ key: String) {
        _ = history[key]?.popLast()
        if history[key]?.isEmpty == true { history[key] = nil }
    }
}

public struct EvChargeOption: Decodable, Sendable, Identifiable {
    public let edit: EvChargeEdit
    public let timeline: EvTimeline?
    public let partial: Bool?
    public var id: String { edit.gapKey ?? "skip" }
    public var charge: EvPlannedChargeSession? {
        timeline?.sessions.first { $0.key == edit.sessionKey }?.charge
    }
}

public struct EvChargePreview: Decodable, Sendable {
    public let timeline: EvTimeline
    public let options: [EvChargeOption]

    private enum CodingKeys: CodingKey { case timeline, options }

    private struct OptionalOption: Decodable {
        let value: EvChargeOption?
        init(from decoder: Decoder) throws {
            value = try? EvChargeOption(from: decoder)
        }
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        timeline = try values.decode(EvTimeline.self, forKey: .timeline)
        options = try values.decode([OptionalOption].self, forKey: .options).compactMap(\.value)
    }

    #if DEBUG
        public init(sample: EvTimeline, alternatives: [(EvChargeEdit, EvTimeline)]) {
            timeline = sample
            options = alternatives.map { EvChargeOption(edit: $0.0, timeline: $0.1, partial: false) }
        }
    #endif
}
