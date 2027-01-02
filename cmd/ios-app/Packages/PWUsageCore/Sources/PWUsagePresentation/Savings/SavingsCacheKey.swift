import Foundation
import PWUsageCore

/// Local savings depend on where each sample falls in the rate schedule.
/// The same calendar label can represent a different instant after a zone correction.
struct SavingsCacheKey: Equatable, Sendable {
    private let scope: SolarForecastSiteScope
    private let timelineFingerprint: String
    private let flowsSignature: FlowsSignature
    private let billingDay: Int
    private let timeZone: TimeZone
    private let siteLocalDate: DateComponents

    init(scope: SolarForecastSiteScope, timeline: SiteTariffsTimelineResponse,
         days: [EnergyFlowDay], billingDay: Int, now: Date) {
        self.scope = scope
        timelineFingerprint = BillPricing.timelineFingerprint(timeline)
        flowsSignature = FlowsSignature(days: days)
        self.billingDay = billingDay
        timeZone = TimeZone(identifier: timeline.timezone) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        siteLocalDate = calendar.dateComponents([.year, .month, .day], from: now)
    }

    private struct FlowsSignature: Equatable, Sendable {
        let dayCount: Int
        let contentHash: UInt64

        init(days: [EnergyFlowDay]) {
            self.dayCount = days.count
            var hash: UInt64 = 14_695_981_039_346_656_037
            for day in days {
                hash = Self.fnvMix(hash, day.dayStart.timeIntervalSinceReferenceDate.bitPattern)
                for byte in day.day.utf8 {
                    hash = Self.fnvMix(hash, UInt64(byte))
                }
                hash = Self.mixSamples(hash, day.gridWh)
                hash = Self.mixSamples(hash, day.solarWh)
                hash = Self.mixSamples(hash, day.loadWh)
                hash = Self.mixSamples(hash, day.batteryWh)
            }
            self.contentHash = hash
        }

        private static func mixSamples(_ hash: UInt64, _ samples: [Float?]) -> UInt64 {
            var current = fnvMix(hash, UInt64(samples.count))
            for sample in samples {
                current = fnvMix(current, sample.map { UInt64($0.bitPattern) } ?? 0xFFFF_FFFF_0000_0000)
            }
            return current
        }

        private static func fnvMix(_ hash: UInt64, _ value: UInt64) -> UInt64 {
            (hash ^ value) &* 1_099_511_628_211
        }
    }
}
