#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// The 5% stepping rules for a car's current and target charge. An estimate doesn't need more
/// precision, so every edit snaps to a multiple of 5 and the target never drops below current.
public enum CarChargeSteps {
    public static let step = JobRules.step

    public static func snapped(_ value: Double) -> Double {
        JobRules.snap(value)
    }

    public static func steppedUp(_ value: Double) -> Double { min(100, snapped(value) + step) }

    public static func steppedDown(_ value: Double) -> Double { max(0, snapped(value) - step) }

    public static func settings(_ settings: CarLoadSettings, settingCurrent value: Double) -> CarLoadSettings {
        var updated = settings
        updated.initialStateOfCharge = snapped(value)
        updated.targetStateOfCharge = JobRules.target(updated.initialStateOfCharge, settings.targetStateOfCharge)
        return updated
    }

    public static func settings(_ settings: CarLoadSettings, settingTarget value: Double) -> CarLoadSettings {
        var updated = settings
        updated.targetStateOfCharge = JobRules.target(settings.initialStateOfCharge, snapped(value))
        return updated
    }
}
