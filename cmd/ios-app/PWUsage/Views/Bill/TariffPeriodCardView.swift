import PWUsageCore
import SwiftUI

struct TariffPeriodCardView: View {
    let details: TariffPeriodPresentation
    private var period: TariffPeriodDTO { details.period }
    let currency: String
    let onEditPlan: () -> Void
    let onCopyPlan: () -> Void
    let onEditDates: () -> Void
    let onDelete: () -> Void
    /// Set for an owner's override that can be put back to the Tesla plan it replaced.
    var onRestoreTesla: (() -> Void)?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// At accessibility text sizes, rows stack so labels and badges wrap at word boundaries.
    private var isStacked: Bool { dynamicTypeSize.isAccessibilitySize }

    /// Stack the card header earlier so long plan names don't clip beside badges at large Dynamic Type.
    private var stacksHeader: Bool { dynamicTypeSize >= .xxLarge }

    private func rowLayout(spacing: CGFloat) -> AnyLayout {
        isStacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing / 2))
            : AnyLayout(HStackLayout(alignment: .center, spacing: spacing))
    }

    private func headerLayout(spacing: CGFloat) -> AnyLayout {
        stacksHeader
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing / 2))
            : AnyLayout(HStackLayout(alignment: .center, spacing: spacing))
    }

    var body: some View {
        CardContainer(padding: 15, cornerRadius: 16, spacing: 10) {
            headerRow
            metadataRow
            provenanceRow
            startSourceRow
            estimateNotes
            Divider()
            ForEach(Array(period.seasons.enumerated()), id: \.offset) { _, season in
                seasonSummary(season)
            }
        }
    }

    private var headerRow: some View {
        headerLayout(spacing: 8).callAsFunction {
            Text(period.name)
                .font(.headline)
                .lineLimit(stacksHeader ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
            if !stacksHeader {
                Spacer(minLength: 8)
            }
            HStack(alignment: .top, spacing: 8) {
                badgeLayout.callAsFunction { badges }
                if stacksHeader {
                    Spacer(minLength: 8)
                }
                actionsMenu
            }
        }
    }

    /// Badges sit in a row, or in a column at accessibility sizes so each keeps its whole word.
    private var badgeLayout: AnyLayout {
        isStacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
    }

    @ViewBuilder private var badges: some View {
        if period.isCurrentToday {
            badge("Current", tint: .green)
        }
        switch period.source {
        case .manual: badge("Custom", tint: .blue)
        case .tesla: badge("Tesla", tint: .secondary)
        case .estimated: badge("Estimated", tint: .orange)
        }
    }

    private var actionsMenu: some View {
        Menu {
            if period.source == .manual {
                Button("Edit Plan", systemImage: "slider.horizontal.3", action: onEditPlan)
                Button("Edit Dates", systemImage: "calendar", action: onEditDates)
                Divider()
                Button("Delete", systemImage: "trash", role: .destructive, action: onDelete)
            } else {
                Button("Copy & Customize", systemImage: "doc.on.doc", action: onCopyPlan)
                Button("Edit Dates", systemImage: "calendar", action: onEditDates)
            }
            if let onRestoreTesla {
                Divider()
                Button(
                    RatePlanReviewPresentation.restoreActionTitle,
                    systemImage: "arrow.uturn.backward",
                    action: onRestoreTesla
                )
            }
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.title3)
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Actions for \(period.name)")
    }

    private var metadataRow: some View {
        Text(details.metadataLine)
            .font(.caption)
            .foregroundStyle(.secondary)
    }

    @ViewBuilder private var provenanceRow: some View {
        if let text = details.provenance {
            Text(text).font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var startSourceRow: some View {
        if let label = details.startSource {
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
    }

    private var estimateNotes: some View {
        ForEach(Array(details.notes.enumerated()), id: \.offset) { _, note in
            Text(note).font(.caption).foregroundStyle(.secondary)
        }
    }

    private func badge(_ title: String, tint: Color) -> some View {
        Text(title)
            .font(.caption2.weight(.semibold))
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .foregroundStyle(tint)
            .background(tint.opacity(0.14), in: Capsule())
    }

    private func seasonSummary(_ season: TariffSeasonInput) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            rowLayout(spacing: 8).callAsFunction {
                Text(season.name).font(.subheadline.weight(.semibold))
                if !isStacked {
                    Spacer()
                }
                Text(RatePlanTimelineFormatting.seasonMonthLabel(fromMonth: season.fromMonth, toMonth: season.toMonth))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            stripRow(label: "Weekdays", windows: season.weekdayPeriods)
            stripRow(label: "Weekends", windows: season.weekendPeriods)
            rateSummaryGrid(season: season)
        }
        .padding(.top, 2)
    }

    private func stripRow(label: String, windows: [TimePeriodWindowInput]) -> some View {
        rowLayout(spacing: 8).callAsFunction {
            Text(label)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .frame(width: isStacked ? nil : 60, alignment: .leading)
            DayStripBarView(windows: windows)
        }
    }

    private func rateSummaryGrid(season: TariffSeasonInput) -> some View {
        let distinctRates = season.legendRates
        return VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(distinctRates.enumerated()), id: \.offset) { _, item in
                rowLayout(spacing: 6).callAsFunction {
                    HStack(spacing: 6) {
                        Circle().fill(item.touName.tintColor).frame(width: 7, height: 7)
                        Text(item.touName.displayName).font(.caption)
                    }
                    if !isStacked {
                        Spacer()
                    }
                    let buy = RateFormatting.formatRate(item.buyRate, currency: currency)
                    let sell = RateFormatting.formatRate(item.sellRate, currency: currency)
                    Text("Buy \(buy) · Sell \(sell)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}
