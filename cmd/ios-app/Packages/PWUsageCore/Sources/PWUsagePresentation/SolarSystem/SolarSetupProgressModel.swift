import Foundation
import Observation
import PWUsageCore

/// The selected site's onboarding progress and reveal, as the server reports them. The server runs
/// onboarding; the phone only reads it, and nudges it while someone watches.
///
/// Reads: on activation and when watching starts, at most once per five minutes; while watching an
/// active onboarding, every 30 seconds (the cache sends `If-None-Match`). Nudges: only while watching,
/// in the loading or waiting phase, once the server's next attempt time has passed, at most once a
/// minute, and never before a 529's `Retry-After`.
@MainActor
@Observable
final class SolarSetupProgressModel {
    static let readMaxAge: TimeInterval = 300

    private(set) var status: SiteHistoryStatus?

    @ObservationIgnored private let records: ServerSolarLayoutRecords
    @ObservationIgnored private let api: (any SolarSetupAPI)?
    @ObservationIgnored private let now: () -> Date
    private let watch: SolarSetupWatch
    @ObservationIgnored private let calendar = Calendar.current
    @ObservationIgnored private var scope: SolarForecastSiteScope?
    @ObservationIgnored private var system: ServerSolarSystem?
    @ObservationIgnored private var isWatching = false
    @ObservationIgnored private var nudges = SolarSetupNudgeSchedule()
    @ObservationIgnored private var reveal = SolarSetupReveal()
    /// Moved by a scope change or `stop()`, so older work cannot land on the new scope.
    @ObservationIgnored private var generation = 0

    init(
        records: ServerSolarLayoutRecords, api: (any SolarSetupAPI)?, now: @escaping () -> Date = Date.init,
        sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    ) {
        self.records = records
        self.api = api
        self.now = now
        watch = SolarSetupWatch(sleep: sleep)
        let onChange: @Sendable (SolarForecastSiteScope) -> Void = { [weak self] scope in
            Task { @MainActor [weak self] in await self?.recordsChanged(scope) }
        }
        Task { await records.addOnChange(onChange) }
    }

    /// Foreground or a site change: show the cached copy, then read it unless it is fresh.
    /// The returned task finishes after the initial read, independently of the watch loop.
    @discardableResult
    func activate(scope: SolarForecastSiteScope) -> Task<Void, Never> {
        if self.scope != scope {
            reset()
            self.scope = scope
        }
        let generation = generation
        let initialRead = Task {
            await reload(generation)
            await refresh(maxAge: Self.readMaxAge, generation: generation)
        }
        startLoop()
        return initialRead
    }

    /// Solar System or the banner is on screen, in the foreground.
    func setWatching(_ watching: Bool) {
        guard watching != isWatching else { return }
        isWatching = watching
        if watching {
            startLoop()
        } else {
            watch.stop()
            rebuild()
        }
    }

    /// The found system has been seen: tell the server once per owed reveal.
    func acknowledgeReveal() {
        let shouldSend = reveal.dismiss()
        rebuild()
        guard shouldSend else { return }
        let generation = generation
        Task { await refresh(maxAge: 0, generation: generation, acknowledging: true) }
    }

    /// Debug's "Forget onboarding progress": the server starts the site again.
    func restart() {
        guard let scope else { return }
        let generation = generation
        Task {
            try? await records.restartOnboarding(scope: scope)
            guard generation == self.generation else { return }
            nudges = SolarSetupNudgeSchedule()
            await reload(generation)
        }
    }

    /// Sign-out: nothing shown, nothing read.
    func stop() {
        reset()
        isWatching = false
    }

    #if DEBUG
        /// Plays the reveal again here only; the server's flag is untouched.
        func replayReveal() {
            reveal.replay()
            rebuild()
        }
    #endif

    // MARK: - Private

    private func reset() {
        generation += 1
        watch.stop()
        scope = nil
        system = nil
        status = nil
        reveal = SolarSetupReveal()
        nudges = SolarSetupNudgeSchedule()
    }

    private func recordsChanged(_ changed: SolarForecastSiteScope) async {
        guard changed == scope else { return }
        await reload(generation)
    }

    private func startLoop() {
        guard isWatching, scope != nil else { return }
        let generation = generation
        watch.start(maxAge: Self.readMaxAge) { [weak self] age in
            guard let self else { return false }
            await refresh(maxAge: age, generation: generation)
            guard !Task.isCancelled, generation == self.generation, isWatching else { return false }
            await nudgeIfDue(generation)
            // A failed first read does not mean onboarding has finished.
            return system?.presentation.needsWatching ?? (api != nil)
        }
    }

    private func nudgeIfDue(_ generation: Int) async {
        guard let api, let scope, let system,
              nudges.reserve(phase: system.presentation.phase, nextAttempt: system.onboarding?.nextAttemptAt,
                             now: now()) else { return }
        let answer = try? await api.nudgeOnboarding(siteID: scope.siteID)
        guard generation == self.generation, case .rateLimited(let wait)? = answer else { return }
        nudges.rateLimited(for: wait, at: now())
    }

    private func refresh(maxAge: TimeInterval, generation: Int, acknowledging: Bool = false) async {
        guard let scope, generation == self.generation else { return }
        let acknowledges = acknowledging || reveal.takeRetry()
        do {
            try await records.refresh(
                scope: scope, acknowledgingReveal: acknowledges, maxAge: acknowledges ? 0 : maxAge)
            if acknowledges, generation == self.generation { reveal.complete(succeeded: true) }
        } catch {
            if acknowledges, generation == self.generation { reveal.complete(succeeded: false) }
        }
        await reload(generation)
    }

    private func reload(_ generation: Int) async {
        guard generation == self.generation, let scope else { return }
        let system = await records.system(scope: scope)
        guard generation == self.generation, scope == self.scope else { return }
        self.system = system
        rebuild()
        if system?.presentation.needsWatching == true { startLoop() }
    }

    private func rebuild() {
        guard let scope, let system else {
            if status != nil { status = nil }
            return
        }
        let server = SiteHistoryStatus(scope: scope, server: system, siteID: scope.siteID, calendar: calendar)
        reveal.update(owed: server.isRevealOwed, watching: isWatching)
        let next = server.revealing(reveal.isVisible)
        if status != next { status = next }
    }
}
