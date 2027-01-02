enum BatteryHoldActivityAccessibility {
    static func summary(_ state: BatteryHoldActivityAttributes.ContentState) -> String {
        [BatteryHoldActivityPresentation.headline(state),
         BatteryHoldActivityPresentation.batteryText(state).map { "battery \($0)" }].compactMap(\.self)
            .joined(separator: ", ")
    }
}
