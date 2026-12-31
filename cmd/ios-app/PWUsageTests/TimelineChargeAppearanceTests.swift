#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import SwiftUI
    import Testing

    @MainActor
    struct TimelineChargeAppearanceTests {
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
