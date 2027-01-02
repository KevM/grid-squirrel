import PWUsageCore
import SwiftUI

struct TodayEnergySingleMetricContent: View {
    let snapshot: TodayEnergySnapshot?
    let date: Date
    let metric: TodayEnergyMetric

    var body: some View {
        let availability = snapshot?.availability(at: date) ?? .missing
        VStack(spacing: 5) {
            HStack(spacing: 4) {
                Text("Today").font(.footnote.weight(.bold)).lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let snapshot, availability != .missing,
                   let source = snapshot.energy.energyDataThrough {
                    let stale = availability == .stale
                    let time = TodayEnergyPresentation.updatedTime(source, timezone: snapshot.timezone)
                    Label(time,
                          systemImage: stale ? "clock.badge.exclamationmark" : "clock")
                        .font(.system(size: 9)).foregroundStyle(.white.opacity(stale ? 1 : secondaryOpacity))
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .accessibilityLabel(
                            "\(stale ? "Stale. " : "")Updated \(time)"
                        )
                }
            }
            if let tile = selectedTile(availability: availability) {
                tile
            } else {
                let identity = TodayEnergyPresentation.tiles(homeKwh: 0, solarKwh: 0, gridNetKwh: 0, batteryNetKwh: 0,
                                                             compact: true, showsStateOfCharge: true)[metric.index]
                MetricTile(title: identity.title, value: "—", symbol: identity.symbol, tint: identity.metric.tint,
                           compact: true, prominentValue: true,
                           spokenRole: "Energy unavailable. Open \(Brand.name) to refresh.", surface: .onFill)
            }
            if availability == .missing {
                Text("Open \(Brand.name)").font(.caption2).foregroundStyle(.white.opacity(secondaryOpacity))
            } else if let snapshot {
                HStack(spacing: 4) {
                    Text(snapshot.siteName).lineLimit(1).truncationMode(.tail)
                    if !snapshot.energy.todayComplete {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .accessibilityLabel("Some energy intervals are missing")
                    }
                }.font(.caption2).foregroundStyle(.white.opacity(secondaryOpacity))
            }
        }
        .foregroundStyle(.white)
        .dynamicTypeSize(.xSmall ... .xLarge)
    }

    /// Secondary text on the metric fill: white, slightly receded, still readable on the deep end.
    private let secondaryOpacity = 0.8

    private func selectedTile(availability: TodayEnergySnapshot.Availability) -> MetricTile? {
        guard let content = TodayEnergyPresentation.tile(for: metric, snapshot: snapshot, at: date,
                                                         availability: availability) else { return nil }
        var tile = MetricTile(energy: content)
        tile.prominentValue = true
        tile.surface = .onFill
        return tile
    }
}
