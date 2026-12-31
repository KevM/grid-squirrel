#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// Remember the user's intent, never an expiring token, gap ID, trip, or projection.
/// A missing start means skip. A deadline identifies the departure a charge is for.
public struct EvSavedChargePlan: Codable, Equatable, Sendable {
    public struct Choice: Codable, Equatable, Sendable {
        public let deadline: String
        public let start: String?

        public func option(in response: EvChargePreview, key: String) -> EvChargeOption? {
            response.options.first { option in
                guard option.edit.sessionKey == key, option.timeline != nil else { return false }
                if let start { return option.edit.kind == "move" && option.charge?.startAt == start }
                return option.edit.kind == "skip"
            }
        }
    }

    public let availabilityRevision: String?
    public let choices: [Choice]
    public let sessions: [EvPlannedChargeSession]
    private let job: String
    private let zone: String
    private let anchor: String
    private let capacity: Double
    private let target: Double
    private let floor: Double
    private let deadlines: [String]

    public init?(plan: EvVehicleChargePlan, baseline: EvTimeline, adjusted: EvTimeline, edits: [EvChargeEdit]) {
        guard !edits.isEmpty, baseline.vehicleJobId == plan.id, adjusted.vehicleJobId == plan.id,
              baseline.asOf == adjusted.asOf, baseline.revision == adjusted.revision else { return nil }
        var result: [Choice] = []
        for session in baseline.sessions {
            guard let edit = edits.first(where: { $0.sessionKey == session.key }) else { continue }
            let deadline = session.charge.deadlineAt
            guard baseline.sessions.count(where: { $0.charge.deadlineAt == deadline }) == 1 else { return nil }
            let moved = adjusted.sessions.first { $0.key == session.key }?.charge
            guard edit.kind == "skip" ? moved == nil : moved?.deadlineAt == deadline else { return nil }
            result.append(Choice(deadline: deadline, start: moved?.startAt))
        }
        guard result.count == edits.count else { return nil }
        availabilityRevision = plan.availabilityRevision
        choices = result
        sessions = adjusted.sessions.map(\.charge)
        job = plan.id
        zone = baseline.timeZone
        anchor = plan.estimatedSoc.recordedAt
        capacity = plan.capacityKwh
        target = plan.targetStateOfCharge
        floor = plan.comfortFloorPct
        deadlines = plan.sessions.map(\.deadlineAt)
    }

    public func applies(to plan: EvVehicleChargePlan, timeZone: String, now: Date) -> Bool {
        guard plan.id == job, let savedZone = TimeZone(identifier: zone),
              savedZone == TimeZone(identifier: timeZone), plan.estimatedSoc.recordedAt == anchor,
              capacity == plan.capacityKwh, target == plan.targetStateOfCharge, floor == plan.comfortFloorPct,
              !choices.isEmpty, deadlines == plan.sessions.map(\.deadlineAt) else { return false }
        return choices.allSatisfy { choice in
            guard (EvTimeline.instant(choice.deadline) ?? .distantPast) > now else { return false }
            guard let start = choice.start else { return true }
            return (EvTimeline.instant(start) ?? .distantPast) > now
        }
    }
}
