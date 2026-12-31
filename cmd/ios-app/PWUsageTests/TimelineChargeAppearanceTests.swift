#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import SwiftUI
    import Testing

    @MainActor
    struct TimelineChargeAppearanceTests {
        private func grabber(in view: UIView) -> UIButton? {
            if let button = view as? UIButton, button.accessibilityLabel == "Adjust charge time" { return button }
            return view.subviews.lazy.compactMap { grabber(in: $0) }.first
        }

        private func snapshot(_ view: UIView) throws -> Data {
            let image = UIGraphicsImageRenderer(size: view.bounds.size).image { _ in
                view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
            }
            return try #require(image.pngData())
        }

        @Test("The grabber has its own full-height column", arguments: [256, 420])
        func grabberColumn(width: Int) async throws {
            let wire = TimelineExample.moved.ready.wire
            let point = try #require(wire.points.first { $0.kind == .charge })
            let charge = try #require(wire.sessions.first?.charge)
            var picked = false
            var toggled = false
            let handle = ChargeHandle(interval: "4 PM – 8 PM", pick: { picked = true }, begin: { "drag" },
                                      cancel: { _ in })
            func card(updating: Bool) -> some View {
                var grabber = handle
                grabber.updating = updating
                return TimelineChargeCard(charge: charge, point: point,
                                          level: TimelineLevel(point: point, minimum: wire.floorPct),
                                          currency: wire.currencyCode, expanded: false, toggle: { toggled = true },
                                          handle: grabber, controls: { EmptyView() })
                    .environment(\.timeZone, .gmt)
                    .environment(\.dynamicTypeSize, .large)
                    .environment(\.colorScheme, .light)
                    .allowsHitTesting(!updating)
                    .accessibilityHidden(updating)
            }
            let host = UIHostingController(rootView: card(updating: false))
            host.safeAreaRegions = []
            let size = host.sizeThatFits(in: CGSize(width: width, height: 1000))
            let window = UIWindow(frame: CGRect(origin: .zero, size: size))
            window.rootViewController = host
            window.isHidden = false
            defer { window.isHidden = true }
            host.view.frame = window.bounds
            host.view.layoutIfNeeded()
            let button = try #require(grabber(in: host.view))
            let frame = button.convert(button.bounds, to: host.view)
            #expect(abs(frame.maxX - size.width) < 1)
            #expect(frame.width >= 44)
            #expect(abs(frame.height - size.height) < 1)
            #expect(button.interactions.contains { ($0 as? UIDragInteraction)?.isEnabled == true })
            button.sendActions(for: .touchUpInside)
            #expect(picked && !toggled)
            let before = try snapshot(host.view)
            Attachment.record(before, named: "grabber-\(width).png")
            picked = false
            host.rootView = card(updating: true)
            host.view.layoutIfNeeded()
            try await eventually { grabber(in: host.view)?.isUserInteractionEnabled == false }
            let pending = try #require(grabber(in: host.view))
            #expect(!pending.interactions.contains { ($0 as? UIDragInteraction)?.isEnabled == true })
            pending.sendActions(for: .touchUpInside)
            #expect(!picked && !toggled)
            let unchanged = try snapshot(host.view) == before
            #expect(unchanged)
        }

        @Test("Daytime and overnight charges in the same timeline", arguments: [false, true])
        func pairedCharges(dark: Bool) throws {
            let wire = TimelineExample.moved.ready.wire
            let points = wire.points.filter { $0.kind == .charge }
            #expect(points.count == 2)
            let cards = VStack(spacing: 10) {
                ForEach(points, id: \.key) { point in
                    if let charge = wire.sessions.first(where: { $0.key == point.sessionKey })?.charge {
                        TimelineChargeCard(charge: charge, point: point,
                                           level: TimelineLevel(point: point, minimum: wire.floorPct),
                                           currency: wire.currencyCode, expanded: false, toggle: {}, handle: nil,
                                           controls: { EmptyView() })
                    }
                }
            }
            .padding(14)
            .frame(width: 334)
            .background(Color(uiColor: dark ? .black : .systemGray6))
            .environment(\.timeZone, .gmt)
            .environment(\.locale, Locale(identifier: "en_US"))
            .environment(\.dynamicTypeSize, .large)
            .environment(\.colorScheme, dark ? .dark : .light)
            let renderer = ImageRenderer(content: cards)
            renderer.scale = 2
            let image = try #require(renderer.uiImage)
            #expect(image.size.height >= 180)
            Attachment.record(try #require(image.pngData()), named: dark ? "charges-dark.png" : "charges-light.png")
        }
    }
#endif
