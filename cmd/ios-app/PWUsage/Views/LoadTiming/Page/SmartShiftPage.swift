import SwiftUI

/// A short window needs one scroll surface under the navigation bar, even on a wide phone.
enum SmartShiftPageLayout {
    /// The content width, inside safe areas and any sidebar, at which the page becomes two columns.
    static let twoColumnMinimumWidth: Double = 640

    /// The scrolling column's coordinate space, for an owner that tracks where a block sits in it.
    static let scrollSpace = "smartShiftPageScroll"

    static func gaugeWidth(outlookColumn: CGFloat?, isAccessibilitySize: Bool) -> CGFloat {
        if isAccessibilitySize { return 30 }
        guard let outlookColumn else { return 54 }
        return min(84, max(54, (outlookColumn * 0.15).rounded()))
    }

    static func usesTwoColumns(width: Double, isAccessibilitySize: Bool, compactHeight: Bool = false) -> Bool {
        !compactHeight && !isAccessibilitySize && width >= twoColumnMinimumWidth
    }
}

private struct SmartShiftTwoColumnsKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    @Entry var smartShiftOutlookWidth: CGFloat?

    /// True inside `SmartShiftPage` while it shows two columns, so a block that draws differently there (the
    /// trips with their map) can tell.
    var smartShiftTwoColumns: Bool {
        get { self[SmartShiftTwoColumnsKey.self] }
        set { self[SmartShiftTwoColumnsKey.self] = newValue }
    }
}

/// Draws its content except in two columns while `isHidden`, for a block that moves to the left column there.
struct SmartShiftHiddenInTwoColumns<Content: View>: View {
    let isHidden: Bool
    @ViewBuilder let content: Content
    @Environment(\.smartShiftTwoColumns) private var isWide

    var body: some View {
        if !(isHidden && isWide) { content }
    }
}

/// Order and width split only; the owner supplies the pieces. `primary` is the answer and battery;
/// `supporting` is the trips or the start times; `footer` is the details row.
///
/// One column scrolls primary, supporting, footer in that order. Two columns scroll `primary` and `footer`
/// on the left and show `supporting` on the right, which scrolls only when it doesn't fit. A map there
/// passes `supportingScrolls: false` so dragging it doesn't fight a scroll view. `primary` and its scroll
/// position survive a change of layout. `supporting` is rebuilt, so what the owner needs kept (the picked
/// trip, the map's camera) belongs in the owner, not inside it.
struct SmartShiftPage<Primary: View, WideLeading: View, Supporting: View, Footer: View>: View {
    let supportingScrolls: Bool
    let primary: Primary
    /// Shown in the left column under `primary` in two columns only, for a block whose list moves there while
    /// `supporting` keeps its map.
    let wideLeading: WideLeading
    let supporting: Supporting
    let footer: Footer
    /// Told how far the scrolling column has moved under the bar, so the owner can hand a headline to the bar.
    let onScrollOffsetChange: (Double) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    init(
        supportingScrolls: Bool = true, onScrollOffsetChange: @escaping (Double) -> Void = { _ in },
        @ViewBuilder primary: () -> Primary, @ViewBuilder wideLeading: () -> WideLeading,
        @ViewBuilder supporting: () -> Supporting, @ViewBuilder footer: () -> Footer
    ) {
        self.supportingScrolls = supportingScrolls
        self.onScrollOffsetChange = onScrollOffsetChange
        self.primary = primary()
        self.wideLeading = wideLeading()
        self.supporting = supporting()
        self.footer = footer()
    }

    private static var spacing: CGFloat { 14 }
    private static var inset: CGFloat { 20 }

    var body: some View {
        GeometryReader { proxy in
            let isWide = SmartShiftPageLayout.usesTwoColumns(
                width: proxy.size.width, isAccessibilitySize: dynamicTypeSize.isAccessibilitySize,
                compactHeight: verticalSizeClass == .compact)
            layout(isWide: isWide)
                .environment(\.smartShiftTwoColumns, isWide)
        }
    }

    private func layout(isWide: Bool) -> some View {
        let arrangement = isWide
            ? AnyLayout(HStackLayout(alignment: .top, spacing: Self.spacing))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
        return arrangement {
            ScrollView {
                VStack(alignment: .leading, spacing: Self.spacing) {
                    primary
                    if isWide { wideLeading } else { supporting }
                    footer
                }
                .padding(EdgeInsets(top: Self.inset, leading: Self.inset, bottom: Self.inset,
                                    trailing: isWide ? Self.inset / 2 : Self.inset))
                .frame(maxWidth: isWide ? .infinity : SectionTheme.maxContentWidth)
                .frame(maxWidth: .infinity)
                .coordinateSpace(name: SmartShiftPageLayout.scrollSpace)
            }
            .trackSmartShiftScroll(onScrollOffsetChange)
            if isWide {
                rightColumn
            }
        }
    }

    @ViewBuilder private var rightColumn: some View {
        let padded = VStack(alignment: .leading, spacing: Self.spacing) { supporting }
            .padding(EdgeInsets(top: Self.inset, leading: Self.inset / 2, bottom: Self.inset, trailing: Self.inset))
            .frame(maxWidth: .infinity, alignment: .top)
        if supportingScrolls {
            ScrollView { padded }.scrollBounceBehavior(.basedOnSize)
        } else {
            padded.frame(maxHeight: .infinity, alignment: .top)
        }
    }
}

extension View {
    func trackSmartShiftScroll(_ onScrollOffsetChange: @escaping (Double) -> Void) -> some View {
        // Measured against the edge below the bar: visibility APIs count content under the
        // translucent bar as on screen, so a headline would seem visible too long.
        onScrollGeometryChange(for: Double.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top
        } action: { _, visibleTop in
            onScrollOffsetChange(visibleTop)
        }
    }
}

/// Keep the hero and both columns in one scroll view. The outlook stays mounted when the window resizes.
struct SmartShiftTimelinePage<Hero: View, Battery: View, Outlook: View, Footer: View>: View {
    var onScrollOffsetChange: (Double) -> Void = { _ in }
    var updatingTrips = false
    @State private var anchor = TimelineTripAnchor()
    @State private var position = ScrollPosition()
    @ViewBuilder let hero: Hero
    @ViewBuilder let battery: Battery
    @ViewBuilder let outlook: Outlook
    @ViewBuilder let footer: Footer

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        GeometryReader { proxy in
            let wide = SmartShiftPageLayout.usesTwoColumns(
                width: proxy.size.width, isAccessibilitySize: typeSize.isAccessibilitySize,
                compactHeight: verticalSize == .compact)
            let inset: CGFloat = 20
            let gap: CGFloat = 20
            let columns = wide
                ? AnyLayout(HStackLayout(alignment: .top, spacing: gap))
                : AnyLayout(VStackLayout(alignment: .leading, spacing: 14))
            let available = proxy.size.width - 2 * inset - gap
            let sidebar = max(280, available * 0.4)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    hero
                    columns {
                        if !wide { battery }
                        VStack(alignment: .leading, spacing: 14) { outlook }
                            .environment(\.smartShiftOutlookWidth, wide ? available - sidebar : nil)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        VStack(alignment: .leading, spacing: 14) {
                            if wide { battery }
                            footer
                        }
                        .frame(width: wide ? sidebar : nil, alignment: .leading)
                    }
                }
                .padding(inset)
                .frame(maxWidth: wide ? .infinity : SectionTheme.maxContentWidth)
                .frame(maxWidth: .infinity)
                .coordinateSpace(name: SmartShiftPageLayout.scrollSpace)
            }
            .scrollPosition($position)
            .trackSmartShiftScroll { offset in
                anchor.offset = offset
                onScrollOffsetChange(offset)
            }
            .onScrollPhaseChange { _, phase in
                if phase == .tracking || phase == .interacting { anchor.cancel() }
            }
            .environment(\.pinTimelineTrip, anchor.pin)
            .backgroundPreferenceValue(TimelineTripTops.self) { tops in
                let layout = TimelineTripAnchor.Layout(tops: tops, updating: updatingTrips)
                Color.clear.onChange(of: layout, initial: true) {
                    if let target = anchor.update(tops, updating: updatingTrips) {
                        position.scrollTo(y: target)
                    }
                }
            }
            .environment(\.smartShiftTwoColumns, wide)
        }
    }
}

extension SmartShiftPage where WideLeading == EmptyView {
    init(
        supportingScrolls: Bool = true, onScrollOffsetChange: @escaping (Double) -> Void = { _ in },
        @ViewBuilder primary: () -> Primary, @ViewBuilder supporting: () -> Supporting,
        @ViewBuilder footer: () -> Footer
    ) {
        self.init(
            supportingScrolls: supportingScrolls, onScrollOffsetChange: onScrollOffsetChange, primary: primary,
            wideLeading: { EmptyView() }, supporting: supporting, footer: footer)
    }
}

/// The row that opens the details sheet. Everything the page leaves out lives behind it.
struct SmartShiftDetailsRow: View {
    static let title = "How this is worked out"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(Self.title).font(.subheadline.weight(.medium))
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .frame(minHeight: 44)
            .padding(.horizontal, 17)
            .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 20))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.emphasis)
    }
}

/// The page before its answer is known: the same shape, so nothing jumps when the answer lands. The answer's
/// place says what is being fetched, and after a slow wait that it is taking longer and how to try again. The
/// other places are blank cards in the page's own card color, plainly there on any screen. The owner keeps the
/// title and menu.
struct SmartShiftPageLoading: View {
    let showsBattery: Bool
    let isSelected: Bool
    @State private var showPlaceholder = false
    @State private var since: Date

    init(showsBattery: Bool = true, isSelected: Bool = true, since: Date = .now) {
        self.isSelected = isSelected
        self.showsBattery = showsBattery
        _since = State(initialValue: since)
    }

    var body: some View {
        ZStack {
            Color.clear
            if isSelected, showPlaceholder {
                if showsBattery {
                    SmartShiftTimelinePage {
                        SmartShiftLoadingStoryCard(since: since)
                    } battery: {
                        block(height: 96)
                    } outlook: {
                        block(height: 190)
                    } footer: {
                        block(height: 44)
                    }
                } else {
                    SmartShiftPage {
                        SmartShiftLoadingStoryCard(since: since)
                    } supporting: {
                        block(height: 190)
                    } footer: {
                        block(height: 44)
                    }
                }
            }
        }
        .task(id: isSelected) {
            guard isSelected else {
                showPlaceholder = false
                since = .now
                return
            }
            if await SmartShiftLoadingStory.waitForPlaceholder() { showPlaceholder = true }
        }
        .onDisappear { showPlaceholder = false }
    }

    private func block(height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 20, style: .continuous)
            .fill(SectionTheme.secondaryGroupedBackground)
            .frame(height: height)
            .accessibilityHidden(true)
    }
}

/// The answer's place while it loads: a breathing symbol and a line about what is being fetched.
private struct SmartShiftLoadingStoryCard: View {
    let since: Date
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.periodic(from: .now, by: HomeLoadingPresentation.lineInterval / 2)) { context in
            // A resumed timeline can deliver a past date; the real clock decides.
            story(SmartShiftLoadingStory(since: since, now: max(context.date, .now)))
        }
    }

    private func story(_ story: SmartShiftLoadingStory) -> some View {
        LoadTimingCard {
            HStack(spacing: 14) {
                Image(systemName: HomeCard.smartShift.waitingSymbol)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Color.emphasis)
                    .symbolEffect(.breathe, options: .repeating, isActive: !reduceMotion)
                    .frame(width: 32)
                VStack(alignment: .leading, spacing: 4) {
                    Text(story.line)
                        .font(.headline)
                        .contentTransition(.opacity)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.4), value: story.line)
                    if let hint = story.hint {
                        Text(hint).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(minHeight: 62)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(["Loading Smart Shift", story.isSlow ? story.line : nil, story.hint]
            .compactMap(\.self).joined(separator: ". "))
    }
}
