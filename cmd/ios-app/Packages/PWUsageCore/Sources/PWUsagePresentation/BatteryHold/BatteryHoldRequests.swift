import PWUsageCore

@MainActor
protocol MobileBatteryHoldDataAPI: Sendable {
    func fetchBatteryHold(siteID: String) async throws -> BatteryHoldResponse
    func sendBatteryHoldCommand(siteID: String, command: BatteryHoldCommand) async throws -> BatteryHoldCommandResult
}

protocol BatteryReserveReadingAPI: Sendable {
    func fetchBatteryReserve(siteID: String) async throws -> BatteryReserveReading
}
