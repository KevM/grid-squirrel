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
    public let reason: String?

    public var unavailableReason: String? {
        guard timeline == nil, reason == "unavailable" else { return nil }
        return edit.kind == "skip" ? "Skipping conflicts with another planned charge." :
            "Some home windows can’t fit this charge alongside the other planned drives and charges."
    }

    public var warning: String? {
        Self.warning(partial: partial == true,
                     shortfall: timeline?.needsChargingStop == true || timeline?.firstShortfallAt != nil)
    }

    public static func warning(partial: Bool, shortfall: Bool) -> String? {
        if shortfall {
            return partial ? "Partial charge · A later drive may need a charging stop." :
                "A later drive may need a charging stop."
        }
        return partial ? "Partial charge" : nil
    }

    public var id: String { edit.gapKey ?? "skip" }
    public var charge: EvPlannedChargeSession? {
        timeline?.sessions.first { $0.key == edit.sessionKey }?.charge
    }
}

public struct EvChargePreview: Decodable, Sendable {
    public let timeline: EvTimeline
    public let options: [EvChargeOption]
    public let blockedReason: String?

    private enum CodingKeys: CodingKey { case timeline, options, blockedReason }

    private struct OptionalOption: Decodable {
        let value: EvChargeOption?
        init(from decoder: Decoder) throws {
            value = try? EvChargeOption(from: decoder)
        }
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        blockedReason = try values.decodeIfPresent(String.self, forKey: .blockedReason)
        timeline = try values.decode(EvTimeline.self, forKey: .timeline)
        options = try values.decode([OptionalOption].self, forKey: .options).compactMap(\.value)
    }

    package init(fixture: EvTimeline, alternatives: [(EvChargeEdit, EvTimeline)], blocked: [EvChargeOption] = []) {
        blockedReason = nil
        timeline = fixture
        options = alternatives.map {
            EvChargeOption(edit: $0.0, timeline: $0.1, partial: false, reason: nil)
        } + blocked
    }

    #if DEBUG
        public init(sample: EvTimeline, alternatives: [(EvChargeEdit, EvTimeline)], blocked: [EvChargeOption] = []) {
            self.init(fixture: sample, alternatives: alternatives, blocked: blocked)
        }
    #endif
}

extension EvTimeline {
    /// Skip this window without losing the planned charge. The planner supplies feasible home windows.
    public func nextCharge(for key: String, among options: [EvChargeOption]) -> EvChargeOption? {
        guard let current = sessions.first(where: { $0.key == key })?.charge,
              let end = Self.instant(current.endAt), let deadline = Self.instant(current.deadlineAt) else { return nil }
        let candidates = options.filter { option in
            guard option.edit.sessionKey == key, option.edit.kind == "move", option.partial != true,
                  let charge = option.charge, charge.toSocPct >= current.toSocPct,
                  let start = Self.instant(charge.startAt), start >= end,
                  let finish = Self.instant(charge.endAt), finish > start, finish <= deadline,
                  let result = option.timeline, !result.needsChargingStop, result.firstShortfallAt == nil
            else { return false }
            return result.points.allSatisfy { point in
                guard point.kind != .charge, let time = Self.instant(point.startAt), time < finish else { return true }
                return point.afterPct.map { $0 >= floorPct } ?? false
            }
        }
        return candidates.min { first, second in
            guard let left = first.charge, let right = second.charge else { return false }
            if left.estimatedCost != right.estimatedCost { return left.estimatedCost < right.estimatedCost }
            guard let lhs = Self.instant(left.startAt), let rhs = Self.instant(right.startAt) else { return false }
            return lhs < rhs
        }
    }
}
