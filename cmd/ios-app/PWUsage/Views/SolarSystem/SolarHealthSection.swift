import PWUsageCore
import SwiftUI

/// Combined Panel Health section: score, stats, compact findings row, ratio trend, and history analyzed.
struct SolarHealthSection: View {
    let report: SolarHealthReport
    let isLoading: Bool
    var onShowFindings: () -> Void = {}
    var onEditLayout: () -> Void = {}
    /// Only for how far back the history reaches; the Full History row has its own section.
    var fullHistory: FullHistoryModel?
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
                SolarSystemFormatting.direction(direction.azimuth),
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
            VStack(alignment: .leading, spacing: 4) {
                LabeledContent("Potential vs actual", value: SolarHealthDetails.potential(pva))
                Text(SolarHealthScorePresentation.potentialCaption(pva))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else {
            LabeledContent("Potential vs actual", value: "Waiting for clear days")
        }
    }

    private var shadingRow: some View {
        LabeledContent("Shading", value: SolarHealthDetails(report: report).shading)
    }

    private var dirtRow: some View {
        LabeledContent("Dirt level", value: SolarHealthDetails(report: report).dirt)
    }

    private var changeRow: some View {
        LabeledContent("Change over time", value: SolarHealthDetails(report: report).change)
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
            snapshot: snapshot)
    }
}

/// Compact summary of what went into the health analysis (history span, clear days, weather).
private struct SolarHistoryAnalyzedRow: View {
    let report: SolarHealthReport
    let healthResult: SolarHealthInspection?
    let fullHistory: FullHistoryModel?
    let snapshot: SolarAnalysisSnapshot?

    var body: some View {
        let summary = SolarHistorySummary(
            report: report, healthResult: healthResult, loadedBack: fullHistory?.access?.loadedBack, snapshot: snapshot
        )
        let details = summary.detailParts
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent("History analyzed", value: summary.headlineValue)
            if !details.isEmpty {
                Text(details.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let snapshot { SolarAnalysisFreshnessLabel(computedAt: snapshot.computedAt) }
        }
    }
}

/// The Full History row: the server's state in one quiet line, why it waits while locked, and the action
/// that moves it along. While it loads the model re-reads the state; the finish notice replaces the line once.
struct FullHistoryControls: View {
    let model: FullHistoryModel
    let installed: String?
    let onAction: (FullHistoryPresentation.Action) -> Void

    var body: some View {
        if let access = model.access {
            let presentation = FullHistoryRow(access: access, installed: installed, notice: model.finishNotice)
            VStack(alignment: .leading, spacing: 6) {
                // The spinner sits by the title, so the status sentence keeps the row's full width.
                HStack(spacing: 8) {
                    Text(FullHistoryPresentation.title)
                        .font(.subheadline.weight(.medium))
                    if presentation.showsProgress {
                        ProgressView()
                            .controlSize(.small)
                    }
                }
                statusLine(presentation: presentation)
                if let reason = presentation.copy.reason {
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let action = presentation.copy.action {
                    Button(action.title) { onAction(action) }
                        .font(.subheadline.weight(.medium))
                        .disabled(model.isOptingIn)
                }
            }
        }
    }

    @ViewBuilder
    private func statusLine(presentation: FullHistoryRow) -> some View {
        let line = presentation.statusLine
        if !line.isEmpty {
            Text(line)
                .font(.caption)
                .foregroundStyle(.secondary)
                .onAppear { if model.finishNotice != nil { model.markFinishNoticeSeen() } }
        }
    }
}
