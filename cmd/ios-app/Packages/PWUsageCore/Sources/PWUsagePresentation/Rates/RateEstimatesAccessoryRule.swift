import PWUsageCore

/// What the Home tab bar accessory offers: one estimate setup step, or the rate plan history guide.
enum RateEstimatesAccessoryKind: Equatable, Sendable {
    case setup(RateEstimatesPrompt)
    case historyOffer

    var setupPrompt: RateEstimatesPrompt? {
        if case .setup(let prompt) = self { prompt } else { nil }
    }
}

/// Whether the Home tab bar accessory offers the estimate setup step or the history guide. Pure so the
/// precedence and per-site rules can be tested without the tab view.
enum RateEstimatesAccessoryRule {
    /// The offer to show, or nil when the accessory stays hidden. A setup step outranks the history offer.
    /// `yieldsTo` is true when a higher-precedence accessory (Battery Saver, history, banner) shows.
    static func prompt(
        _ prompt: RateEstimatesPrompt?,
        historyOffer: Bool = false,
        selectedTab: AppTab,
        isDemo: Bool,
        isDismissed: Bool,
        isHistoryOfferDismissed: Bool = false,
        yieldsTo higherPrecedenceShows: Bool
    ) -> RateEstimatesAccessoryKind? {
        guard selectedTab == .home, !isDemo, !higherPrecedenceShows else { return nil }
        if let prompt, !isDismissed { return .setup(prompt) }
        return historyOffer && !isHistoryOfferDismissed ? .historyOffer : nil
    }
}
