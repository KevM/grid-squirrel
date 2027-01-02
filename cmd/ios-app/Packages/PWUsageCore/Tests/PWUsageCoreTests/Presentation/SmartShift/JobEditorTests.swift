import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct JobEditorTests {
    @Test("A late save cannot dismiss a replacement editor or put its errors there", arguments: [true, false])
    func lateSave(fails: Bool) async throws {
        let fixture = await JobsStoreFixture(server: [])
        await fixture.transport.holdNextSend()
        if fails { await fixture.transport.failNextSends(with: LoadProfileError.invalidProfile) }
        let editor = JobEditor()
        let car = ProfileDraft.newCar()
        editor.open(car)
        let task = try #require(editor.save(car, in: fixture.store))
        await fixture.transport.waitForSends(1)
        #expect(editor.isSaving)
        #expect(editor.save(car, in: fixture.store) == nil)
        editor.editorDismissed()
        let replacement = ProfileDraft.newCustom()
        editor.open(replacement)
        await fixture.transport.releaseHeldSend()
        await task.value
        #expect(!editor.isSaving)
        #expect(editor.draft == replacement)
        #expect(editor.editorError == nil)
        #expect((editor.validationMessage != nil) == fails)
        #expect((fixture.store.selectedProfileID != nil) == !fails)
    }

    @Test("Validation keeps the editor open and a corrected job becomes the selection")
    func correctedSave() async throws {
        let fixture = await JobsStoreFixture(server: [])
        let editor = JobEditor()
        var draft = ProfileDraft.newCar()
        draft.name = "  "
        editor.open(draft)
        #expect(editor.save(draft, in: fixture.store) == nil)
        #expect(editor.editorError == "Enter a name for this job.")
        #expect(editor.draft == draft)
        #expect(await fixture.transport.sentRequests.isEmpty)
        draft.name = "Roadster"
        let task = try #require(editor.save(draft, in: fixture.store))
        await task.value
        #expect(editor.draft == nil)
        let id = try #require(fixture.store.selectedProfileID)
        let profile = try #require(fixture.store.profile(id: id))
        #expect(profile.name == "Roadster")
        #expect(JobSummary.profileSummary(profile).contains("kWh to add"))
        #expect(JobSummary.profileAccessibilitySummary(profile).hasPrefix("Roadster, "))
    }

    @Test("Unit changes preserve unrounded settings and reinterpret invalid text")
    func units() throws {
        var settings = try #require(ProfileDraft.newCar().carSettings)
        settings.setDrivingEfficiency(3.12345)
        var fields = DrivingForecastDraft()
        var valid = true
        let locale = Locale(identifier: "en_US")
        fields.changeUnit(to: .whPerMi, locale: locale, efficiencyValid: &valid, settings: &settings)
        #expect(settings.efficiencyMiPerKwh == 3.12345)
        #expect(!fields.efficiencyText.isEmpty)
        fields.efficiencyText = "300"
        valid = false
        fields.changeUnit(to: .whPerMi, locale: locale, efficiencyValid: &valid, settings: &settings)
        #expect(valid)
        #expect(settings.efficiencyMiPerKwh == 3.33)
    }

    @Test("Bad input keeps the last good calendar tags until cleared")
    func tags() throws {
        var settings = try #require(ProfileDraft.newCar().carSettings)
        var fields = DrivingForecastDraft()
        fields.updateTags("#Car, #car #work", settings: &settings)
        fields.updateTags("#bad!", settings: &settings)
        #expect(fields.tagError != nil)
        #expect(settings.calendarTags == ["car", "work"])
        fields.updateTags("  ", settings: &settings)
        #expect(fields.tagError == nil)
        #expect(settings.calendarTags == [])
    }
}
