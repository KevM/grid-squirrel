import PWUsageCore
import SwiftUI

extension MetricTile {
    init(energy: EnergyTileContent) {
        self.init(title: energy.title, value: energy.value, detail: energy.detail, symbol: energy.symbol,
                  tint: energy.metric.tint, compact: energy.compact, symbolPrefix: energy.symbolPrefix,
                  spokenRole: energy.spokenRole, sparkline: energy.sparkline)
    }
}

/// Widget layout over the same tiles the dashboard uses; kept renderable without WidgetKit storage.
struct TodayEnergyWidgetContent: View {
    let snapshot: TodayEnergySnapshot?
    let date: Date
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 6 : 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(compact ? "Today" : "Today so far").font((compact ? Font.footnote : .title3).weight(.bold))
                    .lineLimit(1).layoutPriority(1)
                    .accessibilityAddTraits(.isHeader)
                if compact, let snapshot, snapshot.availability(at: date) != .missing {
                    compactUpdate(snapshot)
                        .font(.caption2).lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
                    if !snapshot.energy.todayComplete {
                        Image(systemName: "exclamationmark.triangle")
                            .font(.caption2).foregroundStyle(.orange)
                            .accessibilityLabel("Some energy intervals are missing")
                    }
                }
                Spacer(minLength: 0)
                if let snapshot {
                    Text(snapshot.siteName).font(.caption2).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            if let snapshot, snapshot.availability(at: date) != .missing {
                let tiles = TodayEnergyPresentation.widgetTiles(snapshot: snapshot, at: date, compact: compact)
                    .map { original in
                        var tile = MetricTile(energy: original)
                        tile.reducedPadding = !compact
                        tile.showsDetail = compact
                        return tile
                    }
                if compact {
                    VStack(spacing: 6) {
                        HStack(spacing: 6) { tiles[0]; tiles[1] }
                            .frame(maxHeight: .infinity)
                        HStack(spacing: 6) { tiles[2]; tiles[3] }
                            .frame(maxHeight: .infinity)
                    }
                    .frame(maxHeight: .infinity)
                } else {
                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                              spacing: 10) {
                        ForEach(tiles.indices, id: \.self) { tiles[$0] }
                    }
                    todayCost(snapshot)
                    Spacer(minLength: 0)
                    HStack(spacing: 6) {
                        compactUpdate(snapshot)
                        Spacer(minLength: 0)
                        if !snapshot.energy.todayComplete {
                            Label("Partial data", systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.orange)
                                .accessibilityLabel("Some energy intervals are missing")
                        }
                    }
                    .font(.caption2).lineLimit(1).minimumScaleFactor(0.8)
                }
            } else {
                Spacer(minLength: 0)
                Label("No energy data yet", systemImage: "chart.bar").font(.subheadline.weight(.semibold))
                Text("Open \(Brand.name) to refresh your selected site.").font(.caption).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
        }
        // The medium widget has fixed height; bound text growth while preserving VoiceOver details.
        .dynamicTypeSize(.xSmall ... (compact ? .xLarge : .accessibility5))
    }

    private func todayCost(_ snapshot: TodayEnergySnapshot) -> some View {
        let cost = EnergyCostContent(snapshot.todayCost)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text("Today's Cost").font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let cost {
                    Text(cost.net)
                        .font(.title2.weight(.bold)).monospacedDigit()
                        .lineLimit(1).minimumScaleFactor(0.6)
                        .accessibilityLabel(cost.spokenNet)
                } else {
                    Text("—").font(.title2.weight(.bold))
                        .accessibilityLabel("Cost unavailable")
                }
            }
            if let cost {
                Text(cost.detail)
                    .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.65)
                    .accessibilityLabel(cost.spokenDetail)
            }
            Text("Estimated").font(.caption2).foregroundStyle(.secondary)
        }
        .padding(12)
        .background(Color(uiColor: .tertiarySystemGroupedBackground),
                    in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func compactUpdate(_ snapshot: TodayEnergySnapshot) -> some View {
        if let source = snapshot.energy.energyDataThrough {
            let stale = snapshot.availability(at: date) == .stale
            let time = TodayEnergyPresentation.updatedTime(source, timezone: snapshot.timezone)
            let spoken = TodayEnergyPresentation.updatedTime(
                source, timezone: snapshot.timezone, includesTimezone: true
            )
            Label(stale ? "Stale · \(time)" : time,
                  systemImage: stale ? "clock.badge.exclamationmark" : "clock")
                .foregroundStyle(stale ? .orange : .secondary)
                .accessibilityLabel(
                    "\(stale ? "Stale. " : "")Updated \(spoken)"
                )
        }
    }
}
