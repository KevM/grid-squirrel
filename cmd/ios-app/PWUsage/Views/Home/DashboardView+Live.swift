import PWUsageCore
import SwiftUI

extension DashboardView {
    var liveSection: some View {
        TimelineView(.periodic(from: .now, by: 60)) { _ in
            // Use the actual clock even when a resumed timeline delivers a past entry.
            liveSection(now: .now)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.live")
    }

    /// The flow and validated charge both the Live card and the bar's scoreboard show.
    func liveReadings(now: Date) -> (flow: DashboardPresentation.PowerFlow, charge: Double?)? {
        guard let power else { return nil }
        let flow = DashboardPresentation.powerFlow(.init(
            solarPower: power.live.solarPower, loadPower: power.live.loadPower,
            batteryPower: power.live.batteryPower, gridPower: power.live.gridPower,
            sourceTime: power.sources.liveStatusAt,
            isUnavailable: coordinator.livePowerIsUnavailable), now: now)
        let charge = MobileLivePowerResponse.validatedStateOfCharge(
            power.stateOfCharge, takenAt: power.sources.stateOfChargeAt, now: now
        )
        return (flow, charge)
    }

    func liveScoreboard(now: Date) -> DashboardPresentation.LiveScoreboard? {
        guard coordinator.sessionVerified, livePhase(at: now) == .loaded else { return nil }
        return liveReadings(now: now).flatMap {
            DashboardPresentation.liveScoreboard(flow: $0.flow, stateOfCharge: $0.charge)
        }
    }

    private func liveSection(now: Date) -> some View {
        let livePowerIsCurrent = coordinator.sessionVerified && !coordinator.livePowerIsUnavailable && power.map {
            DashboardPresentation.liveFreshnessNotice($0.sources.liveStatusAt, now: now) == nil
        } == true
        let isLoaded = livePhase(at: now) == .loaded
        return VStack(alignment: .leading, spacing: 12) {
            sectionHeading(coordinator.sessionVerified ? "Live power" : "Last recorded power")
            Group {
                if isLoaded, let power, let readings = liveReadings(now: now) {
                    StatusCard {
                        VStack(alignment: .leading, spacing: 18) {
                            batteryHeader(power: power, charge: readings.charge, isCurrent: livePowerIsCurrent)
                            Divider()
                            LivePowerFlowCards(
                                flow: readings.flow,
                                sparklines: liveSparklines(power: power, isCurrent: livePowerIsCurrent)
                            )
                        }
                    }
                } else {
                    HomeWaitingCard(card: .live, phase: livePhase(at:)) { livePlaceholder }
                }
            }
            .transition(cardTransition)
        }
        .animation(cardAnimation, value: isLoaded)
        .onGeometryChange(for: CGRect.self) {
            $0.frame(in: .named(Self.scrollContentSpace))
        } action: {
            liveCardFrameChanged($0)
        }
    }

    private func liveSparklines(power: MobileLivePowerResponse, isCurrent: Bool) -> PowerSparklines {
        guard let day = coordinator.todayFlowDay else { return .empty }
        return PowerSparklines.recent(
            day: day,
            live: isCurrent ? power.live : nil,
            liveAt: isCurrent ? power.sources.liveStatusAt : nil,
            solarForecast: coordinator.solarForecastPublication?.intervals ?? []
        )
    }

    private func batteryChargeSparkline(power: MobileLivePowerResponse, charge: Double?) -> PowerSparkline? {
        guard let day = coordinator.todayFlowDay else { return nil }
        return PowerSparklines.batteryCharge(
            day: day,
            currentCharge: charge,
            currentChargeAt: power.sources.stateOfChargeAt
        )
    }

    private func batteryHeader(power: MobileLivePowerResponse, charge: Double?, isCurrent: Bool) -> some View {
        let chargeSparkline = batteryChargeSparkline(power: power, charge: charge)
        return HStack(alignment: .center, spacing: 12) {
            BatteryChargeReading(charge: charge, powerWatts: isCurrent ? power.live.batteryPower : 0)
                .layoutPriority(1)
            if let chargeSparkline {
                Spacer(minLength: 8)
                BatteryChargeSparkline(values: chargeSparkline.values, isMuted: charge == nil)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            (isCurrent
                ? DashboardPresentation.batteryDescription(
                    stateOfCharge: charge, powerWatts: power.live.batteryPower
                )
                : "Battery \(charge.map { "\(Int($0.rounded()))%" } ?? "--"), flow unknown")
        )
    }
}

/// Shared by Live power and the dated Battery Saver reading, which has no live flow.
struct BatteryChargeReading: View {
    let charge: Double?
    let powerWatts: Double
    var reserve: Int?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
        layout {
            Text(charge.map { "\(Int($0.rounded()))%" } ?? "--")
                .font(.system(.largeTitle, design: .rounded, weight: .bold))
                .monospacedDigit()
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .contentTransition(reduceMotion ? .identity : .numericText())
                .accessibilityLabel(
                    charge.map { "Battery charge \(Int($0.rounded())) percent" }
                        ?? "Battery charge unknown"
                )
            HStack(alignment: .center, spacing: 4) {
                if let reserve, let charge {
                    BatteryGaugeView(style: .setup, charge: charge, holdLevel: reserve)
                        .frame(width: 68, height: 32)
                        .accessibilityHidden(true)
                } else {
                    Image(systemName: DashboardPresentation.batterySymbol(
                        powerWatts: powerWatts,
                        stateOfCharge: charge))
                        .font(.system(size: 44, weight: .bold))
                        .foregroundStyle(charge == nil ? Color.secondary : Color.batteryCharge(in: colorScheme))
                        .accessibilityHidden(true)
                }
                if DashboardPresentation.batteryDirection(powerWatts: powerWatts) == .discharging {
                    DischargeSymbol()
                        .stroke(Color.secondary, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .frame(width: 16, height: 16)
                        .accessibilityHidden(true)
                        .transition(.opacity.combined(with: .scale(scale: 0.85)))
                }
            }
            .fixedSize()
        }
    }
}
