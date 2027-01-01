import PWUsageCore
import SwiftUI

extension TariffPeriodName {
    var tintColor: Color {
        switch self {
        case .onPeak: Color(red: 0.90, green: 0.30, blue: 0.28)
        case .partialPeak: Color(red: 0.94, green: 0.58, blue: 0.18)
        case .offPeak: Color(red: 0.45, green: 0.50, blue: 0.58)
        case .superOffPeak: Color(red: 0.16, green: 0.68, blue: 0.55)
        }
    }
}

struct DayStripBarView: View {
    let windows: [TimePeriodWindowInput]

    var body: some View {
        let strip = TariffDayStrip(windows: windows)
        GeometryReader { proxy in
            HStack(spacing: 0) {
                ForEach(strip.slots.indices, id: \.self) { slot in
                    let periodName = strip.slots[slot]
                    Rectangle()
                        .fill(periodName?.tintColor ?? Color.secondary.opacity(0.2))
                        .frame(width: max(1, proxy.size.width / CGFloat(strip.slots.count)))
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
        }
        .frame(height: 8)
        .accessibilityHidden(true)
    }
}
