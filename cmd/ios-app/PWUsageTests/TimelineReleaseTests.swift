#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import SwiftUI
    import Testing

    @MainActor
    struct TimelineReleaseTests {
        @Test func dragPayloadCanBeReadByTheStringDropTarget() async throws {
            let id = EvSimulationModel().beginDrag()
            let provider = ChargeHandle.Coordinator.provider(id)
            let value: String = try await withCheckedThrowingContinuation { continuation in
                _ = provider.loadTransferable(type: String.self) { continuation.resume(with: $0) }
            }
            #expect(value == id)
        }

        @Test func hoveringCannotResizeTheTimeline() throws {
            let ready = TimelineExample.busy.ready
            let model = EvSimulationModel()
            let low = TimelineExample.skipped.ready.wire
            let move = EvChargeEdit(sessionKey: "charge-0", gapKey: "late")
            let preview = EvChargePreview(sample: ready.wire, alternatives: [(move, low)])
            let option = try #require(preview.options.first)
            let drag = model.beginDrag()
            func height() -> CGFloat {
                let view = SmartShiftTimeline(ready: ready, stops: nil, reveal: { _ in }, openTrips: { _ in },
                                              simulation: model)
                    .frame(width: 320)
                    .environment(\.dynamicTypeSize, .accessibility2)
                return UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 320, height: 10000)).height
            }
            let baseline = height()
            model.candidate = option
            #expect(model.display(ready) == ready.wire)
            #expect(height() == baseline)
            model.endDrag(drag)
            #expect(height() == baseline)
        }

        @Test func savedPlan() async throws {
            let now = TimelineExample.now
            let api = DemoAPI(now: { now })
            let site = DemoFixtures.site.id
            let forecast = try await api.fetchEvCalendarForecast(siteID: site, syncIfStale: false)
            let trips = try await api.fetchEvCalendarTrips(siteID: site).trips
            let jobs = try await api.fetchJobs(siteID: site)
            let bill = try await api.fetchBill(siteID: site)
            let plan = try #require(forecast.vehicles.first { $0.id == "car" })
            let timeline = try await api.fetchTimeline(siteID: site, jobID: plan.id)
            let key = try #require(timeline.sessions.first?.key)
            let alternative = EvTimeline.demo(plan: plan, trips: trips, efficiency: 0.8, zone: DemoFixtures.timeZone,
                                              now: now, skippingFirst: true)
            let edit = EvChargeEdit(sessionKey: key)
            let preview = EvChargePreview(sample: timeline, alternatives: [(edit, alternative)])
            let simulation = EvSimulationModel()
            simulation.candidate = preview.options.first
            #expect(simulation.candidate?.timeline?.sessions.count == timeline.sessions.count - 1)
            let after = try await api.fetchEvCalendarForecast(siteID: site, syncIfStale: false)
            #expect(after == forecast)
            #expect(try await api.fetchJobs(siteID: site) == jobs)
            #expect(try await api.fetchBill(siteID: site) == bill)
            func notifications(_ value: EvCalendarForecast) -> [EvChargeNotificationRequest] {
                EvChargeNotificationPlanner.planNotifications(siteID: site, forecast: value,
                                                              now: now, deliveredCycleKeys: [])
            }
            #expect(notifications(after) == notifications(forecast))
            let snapshot = EvPlanSnapshot(forecast: after, trips: trips.map(EvSavedTrip.init), savedAt: now)
            let data = try JSONEncoder().encode(snapshot)
            let json = try #require(String(data: data, encoding: .utf8))
            for field in ["previewToken", "latitude", "longitude", "applePlaceName",
                          "applePlaceId", "gapKey", "sessionKey"] {
                #expect(!json.contains("\"\(field)\""))
            }
            #expect(try JSONDecoder().decode(EvPlanSnapshot.self, from: data) == snapshot)
        }

        @Test("The whole Smart Shift page scrolls together on a landscape phone")
        func landscapePhone() throws {
            let sample = TimelineExample.busy.ready
            let page = NavigationStack {
                SmartShiftTimelinePage {
                    SmartShiftAnswerCard(answer: SmartShiftAnswer(headline: "Plug in after practice"))
                } battery: {
                    Text("Battery now").frame(height: 180)
                } outlook: {
                    SmartShiftTimeline(ready: sample, stops: nil, reveal: { _ in }, openTrips: { _ in })
                } footer: {
                    SmartShiftDetailsRow {}
                }
                .navigationTitle("Family car")
                .navigationBarTitleDisplayMode(.inline)
            }
            .environment(\.verticalSizeClass, .compact)
            .environment(\.dynamicTypeSize, .large)
            let host = UIHostingController(rootView: page)
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 874, height: 402))
            window.rootViewController = host
            window.isHidden = false
            defer { window.isHidden = true }
            host.view.frame = window.bounds
            host.view.layoutIfNeeded()

            func scrolls(_ view: UIView) -> [UIScrollView] {
                if let scroll = view as? UIScrollView { return [scroll] }
                return view.subviews.flatMap { scrolls($0) }
            }
            let columns = scrolls(host.view)
            #expect(columns.count == 1)
            let column = try #require(columns.first)
            #expect(column.bounds.width > 640)
            #expect(column.contentSize.height > 1000)
        }

        @Test("The hero spans the outlook and battery columns", arguments: [640, 820, 1180])
        func wideTimeline(width: Int) async throws {
            var frames: [String: CGRect] = [:]
            func block(_ name: String) -> some View {
                Color.gray.frame(height: 90)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frames[name] = $0 }
            }
            let view = SmartShiftTimelinePage {
                block("hero")
            } battery: {
                block("battery")
            } outlook: {
                block("outlook")
            } footer: {
                block("footer")
            }
            .environment(\.verticalSizeClass, .regular)
            .environment(\.dynamicTypeSize, .large)
            .frame(width: CGFloat(width), height: 900)
            let host = UIHostingController(rootView: view)
            host.safeAreaRegions = []
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = host
            window.isHidden = false
            defer { window.isHidden = true; window.rootViewController = nil }
            window.layoutIfNeeded()
            try await eventually(timeout: .seconds(5)) { frames.count == 4 }
            let hero = try #require(frames["hero"])
            let outlook = try #require(frames["outlook"])
            let battery = try #require(frames["battery"])
            let footer = try #require(frames["footer"])
            #expect(hero.minX == outlook.minX)
            #expect(hero.maxX == battery.maxX)
            #expect(hero.maxY < outlook.minY)
            #expect(outlook.maxX < battery.minX)
            #expect(outlook.width > battery.width)
            #expect(outlook.minY == battery.minY)
            #expect(footer.minX == battery.minX)
            #expect(footer.minY > battery.maxY)
        }

        @Test func layouts() throws {
            for width in [375, 812, 820, 1180] {
                let sample = width == 375 ? TimelineExample.moved.ready : TimelineExample.busy.ready
                for dark in [false, true] {
                    // Keep large text captures within the simulator's maximum render height.
                    var folded: Set<String> = dark ? ["2026-12-10"] : []
                    if dark || width == 812 || width == 1180 { folded.insert("2026-12-08") }
                    let initial = SmartShiftTimelineState(selected: "charge-1", folded: folded)
                    let view = SmartShiftTimeline(ready: sample, stops: nil, reveal: { _ in }, openTrips: { _ in },
                                                  state: initial)
                        .padding()
                        .frame(width: CGFloat(width))
                        .background(Color(uiColor: dark ? .black : .systemGray6))
                        .environment(\.colorScheme, dark ? .dark : .light)
                        .environment(\.dynamicTypeSize, dark ? .accessibility2 : .large)
                    let host = UIHostingController(rootView: view)
                    host.safeAreaRegions = []
                    host.overrideUserInterfaceStyle = dark ? .dark : .light
                    let size = host.sizeThatFits(in: CGSize(width: width, height: 10000))
                    host.view.frame = CGRect(origin: .zero, size: size)
                    host.view.layoutIfNeeded()
                    let format = UIGraphicsImageRendererFormat()
                    format.scale = 1
                    let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
                        let drawn = host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
                        #expect(drawn)
                    }
                    #expect(image.size.width == CGFloat(width))
                    #expect(image.size.height > 500)
                    let name = "timeline-\(width)-\(dark ? "dark-large" : "light").png"
                    Attachment.record(try #require(image.pngData()), named: name)
                }
            }
        }
    }
#endif
