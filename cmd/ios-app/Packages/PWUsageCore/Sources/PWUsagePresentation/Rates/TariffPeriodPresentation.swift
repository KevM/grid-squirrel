import PWUsageCore

/// Selection provenance supersedes the older edited-by suffix. Keep the source,
/// chooser and verification visible once, even on plans imported by an assistant.
struct TariffPeriodPresentation {
    let period: TariffPeriodDTO
    let estimates: SiteRateEstimatesDTO?

    var metadataLine: String {
        let range = RatePlanTimelineFormatting.displayRange(from: period.effectiveFrom, to: period.effectiveTo)
        if period.choiceKind != nil || period.verification != nil {
            return range
        }
        if period.candidateKind == .aiHandoff {
            return "\(range) · Imported with AI assistant"
        }
        guard let updated = period.updatedBy else { return range }
        if updated.isCurrentUser {
            return "\(range) · Edited by you"
        }
        if let email = updated.email, !email.isEmpty {
            return "\(range) · Edited by \(email)"
        }
        return range
    }

    var provenance: String? {
        guard period.choiceKind != nil || period.verification != nil else { return nil }
        let parts = [
            RatePlanSourcePresentation.sourceLabel(period.source, candidateKind: period.candidateKind),
            RatePlanSourcePresentation.chooserLabel(period.choiceKind, updatedBy: period.updatedBy),
            RatePlanSourcePresentation.verificationLabel(period.verification)
        ].compactMap(\.self)
        return parts.joined(separator: " · ")
    }

    var startSource: String? { RateEstimatesPresentation.startSourceLabel(period.startSource) }

    var notes: [String] {
        var result: [String] = []
        if let note = RateEstimatesPresentation.estimateNote(for: period) { result.append(note) }
        if period.isCurrentToday, period.source == .estimated,
           let note = RateEstimatesPresentation.mayBeOutdatedNote(estimates) {
            result.append(note)
        }
        return result
    }
}
