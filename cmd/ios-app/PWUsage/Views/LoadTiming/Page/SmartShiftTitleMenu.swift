import PWUsageCore
import SwiftUI

/// The page's title: the open job's name with a chevron, and a menu of every job with its short answer.
/// With one job it is plain text, with none it says "Smart Shift". Once the headline scrolls under the bar,
/// the answer shows in small text under the name.
struct SmartShiftTitleMenu: View {
    let jobs: [SmartShiftJobMenu.Item]
    let selectedID: String?
    var answerInBar: String?
    let onSelect: (String) -> Void
    let onManage: () -> Void

    @Environment(\.horizontalSizeClass) private var horizontalSize
    @Environment(\.verticalSizeClass) private var verticalSize

    private var roomy: Bool {
        horizontalSize == .regular && verticalSize != .compact
    }

    private var shown: SmartShiftJobMenu.Item? { jobs.first { $0.id == selectedID } ?? jobs.first }

    var body: some View {
        Group {
            if let title = SmartShiftJobMenu.plainTitle(jobs: jobs) {
                label(title, showsChevron: false)
            } else {
                menu
            }
        }
        // On the Mac a full-width title beside the trailing buttons lays the bar out as three stacked
        // rows at launch, until the window is resized. The title keeps its natural width there.
        .frame(maxWidth: ProcessInfo.processInfo.isiOSAppOnMac ? nil : .infinity, alignment: .center)
        .animation(.easeInOut(duration: 0.25), value: answerInBar)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityShowsLargeContentViewer()
    }

    private var menu: some View {
        Menu {
            Picker(selection: Binding(get: { shown?.id ?? "" }, set: { onSelect($0) })) {
                ForEach(jobs) { item in
                    Label {
                        Text(item.answer.map { "\(item.name)\n\($0)" } ?? item.name)
                    } icon: {
                        Image(systemName: item.symbol)
                    }
                    .tag(item.id)
                }
            } label: {
                Text("Job")
            }
            .pickerStyle(.inline)
            Divider()
            Button(SmartShiftJobMenu.manageTitle, systemImage: "gearshape", action: onManage)
        } label: {
            label(shown?.name ?? SmartShiftJobMenu.fallbackTitle, showsChevron: true)
        }
        .buttonStyle(.plain)
        .tint(Color(uiColor: .label))
        .accessibilityLabel(shown?.name ?? SmartShiftJobMenu.fallbackTitle)
        .accessibilityHint("Switches job")
    }

    /// One line for the name, which truncates, and one for the answer. 44 pt tall so it is easy to hit.
    private func label(_ name: String, showsChevron: Bool) -> some View {
        VStack(spacing: roomy ? -2 : 0) {
            HStack(spacing: roomy ? 7 : 5) {
                Text(name)
                    .font((roomy ? Font.title2 : .title3).weight(.semibold))
                    .lineLimit(1).minimumScaleFactor(0.85).truncationMode(.tail)
                if showsChevron {
                    Image(systemName: "chevron.down")
                        .font((roomy ? Font.body : .subheadline).weight(.bold))
                        .foregroundStyle(.secondary)
                        .fixedSize()
                }
            }
            if let answerInBar {
                Text(answerInBar).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        // An explicit color: inside a Menu label the system re-tints `.primary` with the accent.
        .foregroundStyle(Color(uiColor: .label))
        .padding(.horizontal, showsChevron ? (roomy ? 12 : 4) : 0)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityAddTraits(.isHeader)
    }
}
