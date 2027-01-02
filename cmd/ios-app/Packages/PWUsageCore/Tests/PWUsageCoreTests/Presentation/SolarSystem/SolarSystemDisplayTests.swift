import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SolarSystemDisplayTests {
    let home = SolarForecastSiteScope(accountScopeID: "account", siteID: "home")
    let layout = SolarLayout(planes: [.init(azimuth: 180, tilt: 20, dcKwp: 5)],
                             acClipKw: nil, confidence: .high, detectedAt: nil)

    @Test func statusWithoutLayoutSuppressesStoredResult() {
        let status = SiteHistoryStatus(scope: home, onboarding: nil)
        let response = MobileSolarLayoutResponse.enabled(location: nil, layout: layout, reason: nil)
        let pending = SolarSystemDisplay(status: status, response: response)
        #expect(pending.layout == nil)
        #expect(pending.showsLocation)
        let stored = SolarSystemDisplay(status: nil, response: response)
        #expect(stored.layout == layout)
        #expect(stored.summary(.init(status: nil, now: .now)) == SiteHistoryPresentation.describe(layout))
    }

    @Test func missingLocationHasAnActionOnlyWhenSetupIsAvailable() {
        let missing = SolarSystemDisplay(status: nil, response: nil)
        #expect(!missing.showsLocation)
        let enabled = SolarSystemDisplay(status: nil, response: .enabled(location: nil, layout: nil, reason: nil))
        #expect(enabled.showsLocation)
        #expect(enabled.locationValue == "Not set")
        #expect(enabled.locationButtonTitle == "Add Location")
        #expect(enabled.latitude == 40 && enabled.longitude == 0)
    }

    @Test func savedLocationReplacesTheEstimateForBothTheHouseAndTheEditor() {
        let estimated = SolarHomeLocation(latitude: 42, longitude: -87, source: .estimated)
        let status = SiteHistoryStatus(scope: home, onboarding: nil, homeLocation: estimated)
        let fallback = SolarSystemDisplay(status: status, response: nil)
        #expect(fallback.latitude == 42)
        #expect(fallback.locationButtonTitle == "Set Home Location")
        let pin = SolarHomeLocation(latitude: -30, longitude: 150, source: .map)
        let updated = SolarSystemDisplay(status: status, response: .enabled(location: pin, layout: nil, reason: nil))
        #expect(updated.latitude == -30 && updated.longitude == 150)
        #expect(updated.locationValue == "Provided")
        #expect(updated.locationButtonTitle == "Update Home Location")
    }

    @Test func anUnknownPlanListIsDifferentFromAnEmptyOne() {
        let missing = SolarSystemFinances(timeline: nil, bill: nil, snapshot: nil, usesServer: true,
                                          savings: .notReady(.serverPending))
        #expect(missing.hasRatePlans == nil)
        #expect(missing.currency == "USD")
        #expect(!missing.hasPowerwall)
        #expect(missing.coverage(nil) == .complete)
        let loaded = SolarSystemFinances(timeline: TariffTimelineFixture.timeline(country: nil), bill: nil,
                                         snapshot: nil, usesServer: false, savings: .notReady(.noTimeline))
        #expect(loaded.hasRatePlans == false)
        #expect(loaded.timeZone.identifier == "America/Chicago")
        #expect(loaded.savings.payback(costs: nil, change: nil, timeZone: loaded.timeZone, now: .now) == nil)
    }

    @Test func panelHintsUseTheLargestDetectedPlaneAndInvalidFieldsExplainWhy() {
        var face = ManualSolarLayoutFixtures.layout().systems[0].faces[0]
        face.label = nil
        let display = ManualFaceDisplay(face: face, number: 3, detected: SolarDetectionExamples.result("medium"))
        #expect(display.title == "Face 3")
        #expect(display.summary == "14 × 285 W")
        #expect(display.hint(\.azimuth) == "Found: 202")
        #expect(display.hint(\.tilt) == "Found: 22")
        #expect(display.error(for: .panelCount) == nil)
        face.panelCount = 0
        let invalid = ManualFaceDisplay(face: face, number: 3, detected: nil)
        #expect(invalid.summary == "Needs a fix")
        #expect(invalid.error(for: .panelCount) == "Enter 1 to 1,000 panels.")
        #expect(invalid.error(for: .tilt) == nil)
        #expect(invalid.hint(\.tilt) == "Optional")
    }

    @Test func reviewPreservesFaceOrderAndDistinguishesEffectiveFromInstalledCapacity() {
        let layout = ManualSolarLayoutFixtures.layout()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let review = ManualLayoutSummary(layout: layout, detected: SolarDetectionExamples.result("medium"), now: now)
        #expect(review.faces.map(\.id) == layout.systems.flatMap(\.faces).map(\.id))
        #expect(review.faces[2].direction == "Direction found")
        #expect(review.size == SolarSystemFormatting.kilowatts(layout.nameplateKw(on: now)))
        #expect(review.production?.size == SolarSystemFormatting.kilowatts(7.5))
        #expect(review.production?.planes.map(\.tilt) == ["22° tilt", "18° tilt"])
        let low = ManualLayoutSummary(layout: layout, detected: SolarDetectionExamples.result("low"), now: now)
        #expect(low.production == nil)
    }
}
