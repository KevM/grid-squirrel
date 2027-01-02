#if DEBUG
    import PWUsageCore
    import SwiftUI

    extension TimelineExample {
        var ready: EvTimelineModel.Ready {
            let example = sample
            let plan = example.plan
            let trips = example.joined
            let editor = EvTripsModel(api: nil, siteID: "demo", jobID: plan.id, initialTrips: trips,
                                      isCurrent: { true }, onChanged: { _ in })
            let request = EvTimelineModel.Request(site: "demo", account: nil, generation: 1, location: 0,
                                                  forecast: "sample", zone: "GMT", plan: plan, trips: [])
            return .init(request: request, wire: example.wire, days: example.days, editor: editor,
                         expiry: example.expiry, joined: trips)
        }
    }

    private struct ExampleTimeline: View {
        let sample: TimelineExample

        var body: some View {
            ScrollViewReader { reader in
                ScrollView {
                    SmartShiftTimeline(ready: sample.ready, stops: nil,
                                       reveal: { reader.scrollTo($0, anchor: .top) }, openTrips: { _ in })
                        .padding()
                }
                .background(Color(.systemGroupedBackground))
            }
        }
    }

    #Preview("Busy three days") { ExampleTimeline(sample: .busy) }
    #Preview("No charge needed") { ExampleTimeline(sample: .covered) }
    #Preview("Shared driving") { ExampleTimeline(sample: .shared) }
    #Preview("Charging stop required") { ExampleTimeline(sample: .requiresStop) }
    #Preview("Skipped charge") { ExampleTimeline(sample: .skipped) }
    #Preview("Earlier charge") { ExampleTimeline(sample: .moved) }
#endif
