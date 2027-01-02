import Foundation
import PWUsageCore

extension DashboardEndpointState {
    var cardStatus: HomeEndpointStatus {
        HomeEndpointStatus(hasResponse: response != nil, wait: freshReadingWait)
    }

    func cardPhase(at now: Date) -> HomeCardPhase {
        HomeLoadingPresentation.phase(cardStatus, now: now)
    }
}

extension HomeLoadingPresentation {
    static func smartShiftPhase(
        today: HomeEndpointStatus, tariffs: HomeEndpointStatus, canFetch: Bool, hasTimeline: Bool, now: Date
    ) -> HomeCardPhase {
        guard canFetch, !hasTimeline else { return phase(today, now: now) }
        return combinedPhase(today, tariffs, now: now)
    }

    static func smartShiftDetail(
        bands: [DayChartRateBand], zone: TimeZone?, holdTitle: String?, now: Date
    ) -> String? {
        var details: [String] = []
        if let next = bands.first(where: { $0.start > now }),
           let zone {
            let time = next.start.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone))
            let remaining = (now ..< next.start).formatted(.components(style: .abbreviated, fields: [.hour, .minute]))
            details.append("\(next.period.displayName) at \(time) · in \(remaining)")
        }
        if let holdTitle { details.append(holdTitle) }
        return details.isEmpty ? nil : details.joined(separator: "\n")
    }
}
