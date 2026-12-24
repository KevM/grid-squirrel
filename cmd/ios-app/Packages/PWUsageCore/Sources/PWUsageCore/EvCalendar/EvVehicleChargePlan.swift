public struct EvPlannedChargeSession: Codable, Equatable, Sendable {
    public let startAt: String
    public let endAt: String
    public let deadlineAt: String
    public let wallKwh: Double
    public let fromSocPct: Double
    public let toSocPct: Double
    public let periodName: String
    public let estimatedCost: Double
    public let baselineCost: Double
    public let estimatedSavings: Double
    public let usesExportCushion: Bool
    public let exportCushionKwh: Double
    public let gridKwh: Double
    public let coveredThroughDate: String
    public let needsChargingStop: Bool?

    public init(
        startAt: String, endAt: String, deadlineAt: String, wallKwh: Double,
        fromSocPct: Double, toSocPct: Double, periodName: String,
        estimatedCost: Double, baselineCost: Double, estimatedSavings: Double,
        usesExportCushion: Bool, exportCushionKwh: Double, gridKwh: Double,
        coveredThroughDate: String, needsChargingStop: Bool? = nil
    ) {
        self.startAt = startAt
        self.endAt = endAt
        self.deadlineAt = deadlineAt
        self.wallKwh = wallKwh
        self.fromSocPct = fromSocPct
        self.toSocPct = toSocPct
        self.periodName = periodName
        self.estimatedCost = estimatedCost
        self.baselineCost = baselineCost
        self.estimatedSavings = estimatedSavings
        self.usesExportCushion = usesExportCushion
        self.exportCushionKwh = exportCushionKwh
        self.gridKwh = gridKwh
        self.coveredThroughDate = coveredThroughDate
        self.needsChargingStop = needsChargingStop
    }
}

public struct EvVehicleChargePlan: Codable, Equatable, Identifiable, Sendable {
    public let vehicleJobId: String
    public let vehicleName: String
    public let capacityKwh: Double
    public let targetStateOfCharge: Double
    public let comfortFloorPct: Double
    public let estimatedSoc: EvVehicleCurrentSoc
    public let status: String
    public let mode: String?
    public let avoidedChargeNote: String?
    public let total10DayWallKwh: Double
    public let coveredDays: Int
    public let dailyTotals: [EvDailyDrivingTotal]
    // The server leaves charge1 empty for older clients that can't warn alongside a session.
    private let regularCharge: EvPlannedChargeSession?
    private let stopCharge: EvPlannedChargeSession?
    public var charge1: EvPlannedChargeSession? { regularCharge ?? stopCharge }

    private enum CodingKeys: String, CodingKey {
        case vehicleJobId, vehicleName, capacityKwh, targetStateOfCharge, comfortFloorPct
        case estimatedSoc, status, mode, avoidedChargeNote, total10DayWallKwh, coveredDays, dailyTotals
        case regularCharge = "charge1"
        case regularSecond = "charge2"
        case stopCharge, additionalCharges, needsChargingStop
    }

    private let regularSecond: EvPlannedChargeSession?
    public var charge2: EvPlannedChargeSession? { sessions.dropFirst().first }
    public let additionalCharges: [EvPlannedChargeSession]?
    public let needsChargingStop: Bool?

    public var sessions: [EvPlannedChargeSession] {
        [charge1, regularSecond].compactMap(\.self) + (additionalCharges ?? [])
    }

    public var id: String { vehicleJobId }

    public init(
        vehicleJobId: String, vehicleName: String, capacityKwh: Double,
        targetStateOfCharge: Double, comfortFloorPct: Double,
        estimatedSoc: EvVehicleCurrentSoc, status: String,
        mode: String? = nil, avoidedChargeNote: String? = nil,
        total10DayWallKwh: Double, coveredDays: Int,
        dailyTotals: [EvDailyDrivingTotal],
        charge1: EvPlannedChargeSession? = nil,
        charge2: EvPlannedChargeSession? = nil,
        additionalCharges: [EvPlannedChargeSession]? = nil, needsChargingStop: Bool? = nil
    ) {
        self.vehicleJobId = vehicleJobId
        self.vehicleName = vehicleName
        self.capacityKwh = capacityKwh
        self.targetStateOfCharge = targetStateOfCharge
        self.comfortFloorPct = comfortFloorPct
        self.estimatedSoc = estimatedSoc
        self.status = status
        self.mode = mode
        self.avoidedChargeNote = avoidedChargeNote
        self.total10DayWallKwh = total10DayWallKwh
        self.coveredDays = coveredDays
        self.dailyTotals = dailyTotals
        regularCharge = charge1
        stopCharge = nil
        regularSecond = charge2
        self.additionalCharges = additionalCharges
        self.needsChargingStop = needsChargingStop
    }
}
