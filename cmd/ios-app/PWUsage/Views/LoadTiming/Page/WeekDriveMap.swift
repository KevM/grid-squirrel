import MapKit
import PWUsageCore
import SwiftUI

struct WeekDriveMap: MapContent {
    let drives: [WeekDrive]
    let lines: [EvRouteLeg: MKPolyline]
    let heading: Double

    var body: some MapContent {
        ForEach(drives.sorted { !$0.highlighted && $1.highlighted }) { drive in
            if let leg = drive.leg, let line = lines[leg] {
                MapPolyline(line)
                    .stroke(Color.blue.opacity(drive.highlighted ? 0.85 : 0.22),
                            style: StrokeStyle(lineWidth: drive.highlighted ? 5 : 3, lineJoin: .round))
                if drive.highlighted, let marker = DriveMarker(line: line, fraction: fraction(drive)) {
                    Annotation("", coordinate: marker.coordinate) {
                        HStack(spacing: 4) {
                            Text("\(drive.id)").font(.caption.bold().monospacedDigit())
                            Image(systemName: "arrow.right").font(.caption2.bold())
                                .rotationEffect(.degrees(marker.degrees - heading))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 7).padding(.vertical, 5)
                        .background(Color.blue, in: Capsule())
                        .overlay { Capsule().stroke(.white, lineWidth: 2) }
                        .shadow(radius: 2)
                        .accessibilityLabel("Drive \(drive.id), from \(drive.from) to \(drive.to)")
                        .allowsHitTesting(false)
                    }
                    .annotationTitles(.hidden)
                }
            }
        }
    }

    private func fraction(_ drive: WeekDrive) -> Double {
        let repeats = drives.filter { $0.highlighted && $0.leg == drive.leg }
        guard repeats.count > 1, let index = repeats.firstIndex(where: { $0.id == drive.id }) else { return 0.36 }
        return 0.2 + 0.28 * Double(index) / Double(repeats.count - 1)
    }
}

struct WeekDriveList: View {
    let itinerary: WeekItinerary
    let points: [EvTimeline.Point]
    let lines: [EvRouteLeg: MKPolyline]
    let loading: Bool
    let select: (String) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(itinerary.summary(points: points)).font(.subheadline.bold())
                    .padding(.bottom, 5)
                ForEach(itinerary.drives) { drive in
                    Button { select(drive.tripKey) } label: {
                        HStack {
                            Text("\(drive.id)").font(.caption.bold()).foregroundStyle(.white)
                                .frame(minWidth: 24, minHeight: 24).background(.blue, in: Circle())
                            Text(drive.title).font(.subheadline).multilineTextAlignment(.leading)
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(.secondary)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Drive \(drive.id), from \(drive.from) to \(drive.to)")
                }
                if loading {
                    ProgressView("Loading routes…").font(.caption)
                } else if itinerary.incomplete || itinerary.drives.contains(where: { drive in
                    guard let leg = drive.leg else { return true }
                    return lines[leg] == nil
                }) {
                    Text("Some routes are unavailable.").font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}
