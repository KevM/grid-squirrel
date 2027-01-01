import SwiftUI

extension SolarSystemView {
    @ViewBuilder
    func panelHealthSection(onShowFindings: @escaping () -> Void, onEditLayout: @escaping () -> Void) -> some View {
        if let report = healthReport {
            SolarHealthSection(
                report: report,
                isLoading: solarHealth?.isRunning ?? false,
                onShowFindings: onShowFindings,
                onEditLayout: onEditLayout,
                fullHistory: fullHistory,
                healthResult: healthInspection,
                snapshot: analysisSnapshot)
        } else if coordinator.solarAnalysis.usesServer {
            Section("Panel Health") {
                Text(panelHealthStatus).foregroundStyle(.secondary)
                if let snapshot = analysisSnapshot, snapshot.solarHealthUnavailable != nil {
                    SolarAnalysisFreshnessLabel(computedAt: snapshot.computedAt)
                }
            }
        } else if solarHealth?.isRunning == true {
            Section("Panel Health") {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Checking panel health…")
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var panelHealthStatus: String {
        switch analysisSnapshot?.solarHealthUnavailable {
        case .noLayout: "Add a panel layout to see panel health."
        case .noLocation: "Add your home location to see panel health."
        case .noHistory: "Panel Health will appear once solar history is available."
        case nil:
            coordinator.solarAnalysis.state == .failed
                ? "Panel Health is temporarily unavailable." : "Checking panel health…"
        }
    }
}
