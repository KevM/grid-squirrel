@_exported import PWUsageBatterySaver

extension BatteryHold {
    public func validating(siteID: String, status: Status) throws -> Self {
        guard isValid(siteID: siteID, status: status) else { throw PWUsageAPIError.invalidResponse }
        return self
    }
}

extension BatteryHoldResponse {
    public func validating(siteID: String) throws -> Self {
        guard isValid(siteID: siteID) else { throw PWUsageAPIError.invalidResponse }
        return self
    }
}

extension BatteryHoldCommandResult {
    public func validating(siteID: String, command: BatteryHoldCommand) throws -> Self {
        guard isValid(siteID: siteID, command: command) else { throw PWUsageAPIError.invalidResponse }
        return self
    }
}
