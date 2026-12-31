#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import SwiftUI
    import Testing

    @MainActor
    struct TimelineReleaseTests {
        @Test func groupedStopsKeepIndependentBatteryPoints() throws {
            let busy = TimelineExample.busy.ready
            let rows = busy.days[0].events.map(ChargeRow.event)
            let groups = TimelineGroup.rows(rows, trips: busy.joined)
            #expect(groups.count == 4)
            #expect(groups[1].id == "trip-1")
            #expect(groups[1].rest.map(\.key) == ["trip-2"])
            let interrupted = TimelineGroup.rows([rows[1], rows[4], rows[2]], trips: busy.joined)
            #expect(interrupted.count == 3)
            #expect(!TimelineGroup.shouldReveal(from: "trip-1", to: "trip-2", in: groups))
            #expect(!TimelineGroup.shouldReveal(from: "trip-2", to: "trip-1", in: groups))
            #expect(TimelineGroup.shouldReveal(from: "trip-2", to: "trip-3", in: groups))
            #expect(TimelineGroup.shouldReveal(from: "trip-1", to: "trip-2", in: interrupted))
        }

        @Test func outlook() throws {
            let busy = TimelineExample.busy.ready
            #expect(busy.days.map(\.end) == [80, 80, 57])
            let rows = busy.days.flatMap(\.events)
            #expect(rows.compactMap(\.tripId).count == 13)
            #expect(rows.filter { $0.endpoint == .stop }.count == 3)
            #expect(rows.filter { $0.kind == .charge }.map(\.beforePct) == [48, 42])
            #expect(busy.wire.points.last?.afterPct == 22)
            #expect(TimelineExample.covered.ready.wire.sessions.isEmpty)
            let shared = TimelineExample.shared.ready
            #expect(shared.days.first?.end == 42)
            let other = try #require(shared.wire.points.first { $0.kind == .other })
            #expect(other.tripId == nil && other.sessionKey == nil)
            let far = TimelineExample.requiresStop.ready
            #expect(far.days.first?.needsStop == true)
            #expect(far.wire.points.first?.afterPct == nil)
            let now = TimelineExample.now.addingTimeInterval(6 * 3600)
            #expect(TimelineExample.stale.ready.expiry < now)
            #expect(busy.expiry > now)
        }

        private final class Preview: EvPreviewAPI {
            var disabled = false

            func preview(site _: String, baseline: EvTimeline, focus: String,
                         edits _: [EvChargeEdit]) async throws -> EvChargePreview {
                if disabled { throw PWUsageAPIError.requestRejected(statusCode: 404, message: nil) }
                return EvChargePreview(sample: baseline, alternatives: [
                    (EvChargeEdit(sessionKey: focus), TimelineExample.skipped.ready.wire),
                    (EvChargeEdit(sessionKey: focus, gapKey: "early"), TimelineExample.moved.ready.wire)
                ])
            }
        }

        @Test func dragPayloadCanBeReadByTheStringDropTarget() async throws {
            let id = EvSimulationModel().beginDrag()
            let provider = ChargeHandle.Coordinator.provider(id)
            let value: String = try await withCheckedThrowingContinuation { continuation in
                _ = provider.loadTransferable(type: String.self) { continuation.resume(with: $0) }
            }
            #expect(value == id)
        }

        @Test func simulation() async throws {
            let sample = TimelineExample.busy.ready
            var retired = false
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined,
                                              unavailable: { retired = true })
            let model = EvSimulationModel()
            let api = Preview()
            let key = "charge-0"
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            let skipped = model.display(ready)
            #expect(skipped.outlook?[1].low == 10)
            #expect(skipped.sessions.map(\.key) == ["charge-1"])
            await model.fetch(key, ready: ready, api: api, undo: true, refresh: {})?.value
            #expect(model.display(ready) == ready.wire)
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            let move = try #require(model.moves.first)
            let drag = model.beginDrag()
            model.target(move, active: true)
            #expect(model.dragging)
            #expect(model.display(ready) == ready.wire)
            #expect(model.candidate?.timeline == move.timeline)
            model.endDrag(drag)
            model.target(move, active: true)
            #expect(model.candidate == nil)
            #expect(!model.dragging)
            #expect(model.display(ready) == ready.wire)
            #expect(model.state.edits.isEmpty)
            model.cancel()
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            let next = model.beginDrag()
            model.endDrag(drag)
            #expect(next != drag && model.dragging)
            model.use(move, ready: ready)
            #expect(!model.dragging)
            #expect(model.display(ready).sessions.first?.charge.startAt == TimelineExample.time(0, 16))
            model.reset()
            #expect(model.display(ready) == ready.wire)
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            model.use(move, ready: ready)
            #expect(model.chosen != nil)
            api.disabled = true
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            #expect(retired)
            #expect(model.chosen == nil && model.state.edits.isEmpty)
        }

        @Test func plugInAfterTheLastStopEvenWhenChargingTheNextDay() {
            let sample = TimelineExample.busy.ready
            let trips = Array(TimelineExample.trips.prefix(3))
            let wire = EvTimeline.demo(plan: sample.request.plan, trips: trips, efficiency: 0.8,
                                       zone: .gmt, now: TimelineExample.now, skippingFirst: true)
            let ready = EvTimelineModel.Ready(request: sample.request, wire: wire, days: wire.outlook ?? [],
                                              editor: sample.editor, expiry: .distantFuture, joined: trips)
            let hero = EvSimulationModel().timelineAnswer(.init(headline: "Plug in"), ready: ready)
            #expect(hero.headline == "Plug in after Groceries")
        }

        @Test func heroShowsAppliedChangesAndRestoresTheRecommendation() async throws {
            let sample = TimelineExample.busy.ready
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined)
            let model = EvSimulationModel()
            let answer = SmartShiftAnswer(headline: "Plug in tonight", savings: "Save about $3", menuLine: "Tonight")
            func hero() -> SmartShiftAnswer { model.timelineAnswer(answer, ready: ready) }
            let baseline = hero()
            #expect(baseline.adjustment == nil)
            #expect(baseline.headline == "Plug in after Soccer practice")
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            let move = try #require(model.moves.first)
            _ = model.beginDrag()
            model.target(move, active: true)
            #expect(hero() == baseline)
            model.use(move, ready: ready)
            let moved = hero()
            model.tripWriteBegan()
            #expect(hero() == moved)
            #expect(moved.barHeadline == "Charge moved")
            #expect(moved.headline == baseline.headline)
            #expect(moved.detail?.hasPrefix("Today · ") == true)
            #expect(moved.menuLine == moved.barHeadline)
            #expect(moved.savings == nil)
            #expect(moved.detail != baseline.detail)
            let style = Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated).hour().minute()
            let original = TimelineExample.now.addingTimeInterval(20 * 3600).formatted(style)
            #expect(moved.adjustment?.comparison == "Moved from \(original)")
            model.reset()
            #expect(hero() == baseline)
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            #expect(hero().barHeadline == "Charge skipped")
            let next = TimelineExample.now.addingTimeInterval(44 * 3600)
            let weekday = next.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.wide))
            let time = next.formatted(Date.FormatStyle(timeZone: .gmt).hour().minute())
            #expect(hero().headline == "Plug in after Dinner")
            #expect(hero().detail?.hasPrefix("\(weekday) · \(time)") == true)
            #expect(hero().savings == nil)
            await model.fetch("charge-0", ready: ready, api: Preview(), undo: true, refresh: {})?.value
            #expect(hero() == baseline)
        }

        @Test func leavingThePreviousTargetCannotClearTheNextPreview() async throws {
            let sample = TimelineExample.busy.ready
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined)
            let model = EvSimulationModel()
            let key = "charge-0"
            await model.fetch(key, ready: ready, api: Preview(), refresh: {})?.value
            let move = try #require(model.moves.first)
            let drag = model.beginDrag()
            model.target(move, active: true)
            let adjacent = EvChargeEdit(sessionKey: key, gapKey: "next")
            let other = EvChargePreview(sample: ready.wire, alternatives: [(adjacent, ready.wire)])
            let second = try #require(other.options.first)
            model.target(second, active: true)
            model.target(move, active: false)
            #expect(model.candidate?.id == second.id)
            model.target(second, active: false)
            #expect(model.candidate == nil)
            model.endDrag(drag)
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
