import Foundation
import Observation
import PWUsageCore

/// The owner's explicit choice of site country, used when the saved home location can't settle
/// it. Suggestions come from that location, worked out on the device; the choice always wins.
@MainActor
@Observable
final class SiteCountryPickerModel {
    enum Outcome: Equatable {
        /// Public utility plans apply: continue to the utility picker.
        case publicPlansAvailable
        case done
    }

    let submission = PickerSubmission<Outcome>()
    private(set) var suggestions: [SiteCountryOption] = []
    var query = ""

    @ObservationIgnored private lazy var catalog = SiteCountryCatalog(locale: locale)
    var visibleSuggestions: [SiteCountryOption] { query.isEmpty ? suggestions : [] }
    var countries: [SiteCountryOption] { catalog.matching(query) }
    var outcome: Outcome? { submission.outcome }

    @ObservationIgnored private let inference: @MainActor () async -> SiteCountryInference
    @ObservationIgnored private let save: @MainActor (String) async throws -> SiteTariffsTimelineResponse
    @ObservationIgnored private let locale: Locale

    init(
        inference: @escaping @MainActor () async -> SiteCountryInference,
        save: @escaping @MainActor (String) async throws -> SiteTariffsTimelineResponse,
        locale: Locale = .current
    ) {
        self.inference = inference
        self.save = save
        self.locale = locale
    }

    func load() async {
        let result = await inference()
        guard !Task.isCancelled else { return }
        suggestions = catalog.suggestions(for: result)
    }

    func select(_ option: SiteCountryOption) async {
        await submission.submit(id: option.code) {
            let timeline = try await save(option.code)
            return RateEstimatesPrompt.afterCountrySave(timeline) == .pickUtility ? .publicPlansAvailable : .done
        }
    }
}
