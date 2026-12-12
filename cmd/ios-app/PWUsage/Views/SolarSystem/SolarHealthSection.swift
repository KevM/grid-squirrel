import PWUsageCore
import SwiftUI

/// Combined Panel Health section: score, stats, compact findings row, ratio trend, and history analyzed.
struct SolarHealthSection: View {
    let report: SolarHealthReport
    let isLoading: Bool
    var onShowFindings: () -> Void = {}
    var onEditLayout: () -> Void = {}
    var fullHistory: FullHistoryModel?
    /// The site's install day ("yyyy-MM-dd") for the Full History offer.
    var installed: String?
    var onFullHistoryAction: (FullHistoryPresentation.Action) -> Void = { _ in }
    var healthResult: SolarHealthInspection?
    var snapshot: SolarAnalysisSnapshot?

    var body: some View {
        Section {
            scoreBlock
            potentialRow
            shadingRow
            dirtRow
            changeRow
            findingsRow
            if !report.changeOverTime.months.isEmpty || !report.dailyRatios.isEmpty {
                NavigationLink("Capacity & Ratio Trend") {
                    SolarHealthTrendView(report: report)
                }
            }
            historyAnalyzedRow
        } header: {
            sectionHeader
        }
    }

    private var sectionHeader: some View {
        HStack {
            Text("Panel Health")
            if isLoading {
                Spacer()
                ProgressView()
                    .controlSize(.small)
            }
        }
    }

    @ViewBuilder
    private var scoreBlock: some View {
        if let score = report.healthScore {
            healthScoreRows(score)
        } else if report.source == .manual {
            Text(SolarHealthScorePresentation.waitingForClearDays)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        } else {
            manualPromptRow
        }
    }

    @ViewBuilder
    private func healthScoreRows(_ score: SolarHealthReport.HealthScore) -> some View {
        let presentation = SolarHealthScorePresentation(score: score)
        healthHeadlineRow(presentation)
        LabeledContent(presentation.efficiencyLabel, value: presentation.efficiencyValue)
        if let note = presentation.olderPanelsNote {
            captionNote(note)
        }
        if let note = presentation.restartNote {
            captionNote(note)
        }
        ForEach(presentation.directionRows, id: \.azimuth) { direction in
            LabeledContent(
                SolarSystemDetailsRows.direction(direction.azimuth),
                value: direction.value)
        }
        if let prompt = presentation.panelCheckPrompt {
            panelCheckRow(prompt)
        }
    }

    private func healthHeadlineRow(_ presentation: SolarHealthScorePresentation) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            LabeledContent("Health") {
                Text("\(presentation.headline) \(presentation.band)")
                    .fontWeight(.semibold)
                    .foregroundStyle(presentation.isEmphasized ? Color.emphasis : Color.primary)
            }
            if let detail = presentation.headlineDetail {
                captionNote(detail)
            }
        }
    }

    private func captionNote(_ text: String) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(.secondary)
    }

    private func panelCheckRow(_ prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(prompt)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button("Check Panel Details", action: onEditLayout)
                .font(.subheadline.weight(.medium))
        }
    }

    private var manualPromptRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Enter your panel count and wattage to see your absolute health score and expected "
                + "clear-day energy.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button("Add Panel Details", action: onEditLayout)
                .font(.subheadline.weight(.medium))
        }
    }

    @ViewBuilder private var potentialRow: some View {
        if let pva = report.potentialVsActual {
            let expected = pva.expectedKwh.formatted(.number.precision(.fractionLength(1)))
            let actual = pva.actualKwh.formatted(.number.precision(.fractionLength(1)))
            VStack(alignment: .leading, spacing: 4) {
                LabeledContent("Potential vs actual", value: "\(actual) / \(expected) kWh")
                Text(SolarHealthScorePresentation.potentialCaption(pva))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else {
            LabeledContent("Potential vs actual", value: "Waiting for clear days")
        }
    }

    private var shadingRow: some View {
        let value: String
        if !report.shading.isShaded {
            value = "None detected"
        } else {
            let seasons = Array(Set(report.shading.entries.map(\.season.capitalizedName))).sorted()
            let joined = seasons.joined(separator: ", ")
            value = report.shading.hasGrowth ? "\(joined) (grown)" : joined
        }
        return LabeledContent("Shading", value: value)
    }

    private var dirtRow: some View {
        let value: String
        if report.dirtLevel.isActive, let loss = report.dirtLevel.currentLossPercent {
            value = "About \(loss.formatted(.number.precision(.fractionLength(1))))% loss"
        } else if let recovered = report.dirtLevel.lastRecoveredDay {
            value = "Clean · recovered \(recovered)"
        } else {
            value = "Clean"
        }
        return LabeledContent("Dirt level", value: value)
    }

    private var changeRow: some View {
        let change = report.changeOverTime
        let value: String
        if change.hasEnoughHistoryForTrend {
            if let rate = change.agingPercentPerYear {
                let sign = rate >= 0 ? "+" : ""
                value = "\(sign)\(rate.formatted(.number.precision(.fractionLength(1))))% / yr"
            } else {
                value = "\(change.years.count) years loaded"
            }
        } else {
            value = "Needs more history"
        }
        return LabeledContent("Change over time", value: value)
    }

    @ViewBuilder
    private var findingsRow: some View {
        let findings = report.visibleFindings
        if findings.isEmpty {
            HStack(spacing: 6) {
                Text("Findings")
                Spacer(minLength: 8)
                Image(systemName: "checkmark.circle")
                    .foregroundStyle(.secondary)
                Text("No issues found")
                    .foregroundStyle(.secondary)
            }
        } else {
            Button(action: onShowFindings) {
                findingsSummaryLabel(findings: findings)
            }
            .foregroundStyle(.primary)
        }
    }

    private func findingsSummaryLabel(findings: [SolarHealthFinding]) -> some View {
        let categories = SolarHealthFindingCategory.unique(in: findings)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text("Findings")
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text("\(findings.count)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Color.onEmphasis)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.emphasis, in: Capsule())
                    .fixedSize()
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            HStack(spacing: 6) {
                ForEach(categories, id: \.self) { category in
                    Text(category.label)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Color.emphasis)
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.emphasis.opacity(0.14), in: Capsule())
                        .fixedSize()
                }
            }
        }
        .padding(.vertical, 2)
    }

    private var historyAnalyzedRow: some View {
        SolarHistoryAnalyzedRow(
            report: report,
            healthResult: healthResult,
            fullHistory: fullHistory,
            installed: installed,
            onFullHistoryAction: onFullHistoryAction,
            snapshot: snapshot)
    }
}

/// Compact summary of what went into the health analysis (history span, clear days, weather),
/// with the Full History row.
private struct SolarHistoryAnalyzedRow: View {
    let report: SolarHealthReport
    let healthResult: SolarHealthInspection?
    let fullHistory: FullHistoryModel?
    let installed: String?
    let onFullHistoryAction: (FullHistoryPresentation.Action) -> Void
    let snapshot: SolarAnalysisSnapshot?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent("History analyzed", value: headlineValue)
            if !detailParts.isEmpty {
                Text(detailParts.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let snapshot { SolarAnalysisFreshnessLabel(computedAt: snapshot.computedAt) }
            if let fullHistory {
                FullHistoryControls(model: fullHistory, installed: installed, onAction: onFullHistoryAction)
            }
        }
    }

    private var headlineValue: String {
        let resultDays = healthResult?.years.reduce(0) { $0 + $1.clearDays }
        let clearCount = resultDays ?? report.dailyRatios.count
        return "\(clearCount) clear \(clearCount == 1 ? "day" : "days")"
    }

    private var detailParts: [String] {
        var parts: [String] = []
        if let from = snapshot?.historyFrom, let through = snapshot?.historyThrough {
            parts.append("\(FullHistoryPresentation.format(from)) – \(FullHistoryPresentation.format(through))")
        } else if let back = fullHistory?.access?.loadedBack {
            parts.append("Back to \(FullHistoryPresentation.format(back))")
        } else if !report.changeOverTime.years.isEmpty {
            let count = report.changeOverTime.years.count
            parts.append("\(count) \(count == 1 ? "year" : "years")")
        }
        if let precipDays = healthResult?.precipitationDays, precipDays > 0 {
            parts.append("\(precipDays) rain/snow \(precipDays == 1 ? "day" : "days")")
        }
        if let through = snapshot?.weatherThrough {
            parts.append("Weather through \(FullHistoryPresentation.format(through))")
        }
        if snapshot?.weatherComplete == false { parts.append("Weather history is incomplete") }
        return parts
    }
}

/// The Full History row: the server's state in one quiet line, why it waits while locked, and the action
/// that moves it along. While it loads the row re-reads the state; the finish notice replaces the line once.
struct FullHistoryControls: View {
    let model: FullHistoryModel
    let installed: String?
    let onAction: (FullHistoryPresentation.Action) -> Void

    var body: some View {
        if let access = model.access {
            let presentation = FullHistoryPresentation(access: access, installed: installed)
            VStack(alignment: .leading, spacing: 6) {
                Text(FullHistoryPresentation.title)
                    .font(.subheadline.weight(.medium))
                statusLine(access: access, presentation: presentation)
                if let reason = presentation.reason {
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let action = presentation.action {
                    Button(title(for: action)) { onAction(action) }
                        .font(.subheadline.weight(.medium))
                        .disabled(model.isOptingIn)
                }
            }
            .task(id: model.watchKey) {
                await model.watch()
            }
        }
    }

    @ViewBuilder
    private func statusLine(access: HistoryAccess, presentation: FullHistoryPresentation) -> some View {
        let line = model.finishNotice?.text ?? presentation.statusLine
        if !line.isEmpty {
            HStack(spacing: 8) {
                if access.state == .loading, presentation.action == nil, model.finishNotice == nil {
                    ProgressView()
                        .controlSize(.small)
                }
                Text(line)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .onAppear { if model.finishNotice != nil { model.markFinishNoticeSeen() } }
            }
        }
    }

    private func title(for action: FullHistoryPresentation.Action) -> String {
        switch action {
        case .load: "Load History"
        case .reconnectTesla: "Reconnect Tesla"
        case .addRatePlan: "Add Rate Plan"
        }
    }
}
