import Foundation
import PWUsageCore

enum JobSummary {
    static func profileSummary(_ profile: LoadProfile) -> String {
        guard profile.kind == .car, let car = profile.carSettings else {
            let energy = profile.energyKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
            let duration = profile.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
            return "\(energy) kWh · \(duration) hr"
        }
        guard let estimate = LoadTimingEstimator.carChargeEstimate(settings: car) else {
            return "Car estimate unavailable"
        }
        let batteryKwh = estimate.batteryKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let durationHours = estimate.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
        return "\(batteryKwh) kWh to add · about \(durationHours) hr"
    }

    static func profileAccessibilitySummary(_ profile: LoadProfile) -> String {
        if profile.kind == .car, let car = profile.carSettings,
           let estimate = LoadTimingEstimator.carChargeEstimate(settings: car) {
            let batteryKwh = estimate.batteryKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
            let durationHours = estimate.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
            return "\(profile.name), \(batteryKwh) kilowatt-hours to add, about \(durationHours) hours at Level "
                + "\(car.chargingLevel == .level1 ? "1" : "2")"
        }
        let energyKwh = profile.energyKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let durationHours = profile.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
        return "\(profile.name), \(energyKwh) kilowatt-hours, \(durationHours) hours"
    }

    static func carEstimate(_ settings: CarLoadSettings?) -> String {
        guard let settings else { return "Enter car settings to calculate the estimate." }
        guard let estimate = LoadTimingEstimator.carChargeEstimate(settings: settings) else {
            return "Check the car settings to calculate the estimate."
        }
        guard estimate.batteryKwh > 0 else { return "No energy will be added at this charge target." }
        return "About \(estimate.batteryKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh to add, "
            + "with charging losses excluded from that amount. Estimated charging time is "
            + "\(estimate.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))) hours at Level "
            + "\(settings.chargingLevel == .level1 ? "1" : "2")."
    }
}
