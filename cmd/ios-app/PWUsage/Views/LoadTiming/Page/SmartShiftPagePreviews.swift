#if DEBUG
    import PWUsageCore
    import SwiftUI

    /// Sample content for the page's previews. Assembly belongs to the screen; this only shows the pieces.
    private enum SamplePage {
        static let car = LoadProfile(
            id: "ioniq", name: "Ioniq 5", kind: .car, energyKwh: 30, durationHours: 6,
            carSettings: CarLoadSettings(
                capacityKwh: 77, initialStateOfCharge: 70, targetStateOfCharge: 80, chargingLevel: .level2))

        static let detectedCharge = EvDetectedChargePrompt(
            vehicleJobId: "ioniq", vehicleName: "Ioniq 5", addedWallKwh: 20, estimatedSocPct: 78,
            chargeEndedAt: "2026-12-17T18:00:00Z",
            candidates: [
                EvDetectedChargeCandidate(vehicleJobId: "ioniq", vehicleName: "Ioniq 5", estimatedSocPct: 78)
            ])

        static let carAnswer = SmartShiftAnswer(
            headline: "Plug in Wed at 7:00 PM", savings: "Save about $7.56",
            detail: "Covers your trips through Sat, Dec 19", nextCharge: "Next charge: Sat at 9:00 PM")

        static let choices = [
            SmartShiftChoice(id: .recommended, label: "Tomorrow 8:00 AM", price: "$0.42", caption: "Mostly Off-Peak"),
            SmartShiftChoice(id: .now, label: "Now", price: "$1.20", caption: "Peak")
        ]

        static let level = SmartShiftBatteryLevel(profile: car, plan: nil)
    }

    private struct CarPage: View {
        var notice: SmartShiftNotice?
        var calendarSetup = false

        var body: some View {
            SmartShiftTimelinePage {
                if let notice { SmartShiftNoticeView(notice: notice) }
                SmartShiftAnswerCard(answer: SamplePage.carAnswer)
            } battery: {
                if let level = SamplePage.level { SmartShiftBatteryCard(level: level, onEdit: {}) }
            } outlook: {
                if calendarSetup {
                    SmartShiftCalendarInvitation {}
                } else {
                    SmartShiftTimeline(ready: TimelineExample.busy.ready, stops: nil, reveal: { _ in },
                                       openTrips: { _ in })
                }
            } footer: {
                SmartShiftDetailsRow(action: {})
            }
        }
    }

    private struct StartTimesPage: View {
        var answer: SmartShiftAnswer
        var body: some View {
            SmartShiftPage {
                SmartShiftAnswerCard(answer: answer)
            } supporting: {
                SmartShiftStartTimesSection(choices: SamplePage.choices, suggested: .recommended)
            } footer: {
                SmartShiftDetailsRow(action: {})
            }
        }
    }

    private func background<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content().background { SectionTheme.loadTiming.screenBackground }
    }

    #Preview("Car with trips") { background { CarPage() } }

    #Preview("Car with a notice") {
        background {
            CarPage(notice: .detectedCharge(SamplePage.detectedCharge))
        }
    }

    #Preview("Car without a calendar") { background { CarPage(calendarSetup: true) } }

    #Preview("Dishwasher") {
        background {
            StartTimesPage(answer: SmartShiftAnswer(headline: "Start now", detail: "No cheaper time today"))
        }
    }

    #Preview("Blocked") {
        background {
            StartTimesPage(answer: .blocked("Rates for the next few hours aren't available yet."))
        }
    }

    #Preview("Loading") { background { SmartShiftPageLoading() } }

    #Preview("Loading, slow") { background { SmartShiftPageLoading(since: .now.addingTimeInterval(-30)) } }

    #Preview("Largest text") {
        background { CarPage() }.environment(\.dynamicTypeSize, .accessibility5)
    }

    #Preview("Landscape, larger text", traits: .fixedLayout(width: 844, height: 390)) {
        background { CarPage() }.environment(\.dynamicTypeSize, .xxxLarge)
    }

    #Preview("700 pt wide", traits: .fixedLayout(width: 700, height: 560)) { background { CarPage() } }
#endif
