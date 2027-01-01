import PWUsageCore
import SwiftUI

/// The sheets the page opens, and the editor behind "Edit <job>".
extension LoadTimingView {
    func presentingSheets(_ content: some View) -> some View {
        content
            .sheet(isPresented: $isProfileSheetPresented) {
                LoadProfilesSheet(store: profileStore)
            }
            .sheet(item: $carSheet, onDismiss: finishBatteryEdit) { target in
                CarQuickEditSheet(store: profileStore, carID: target.id, shownCharge: target.shownCharge)
            }
            .sheet(isPresented: $isSolarForecastSheetPresented) {
                SolarForecastSettingsSheet(coordinator: coordinator, site: site)
            }
            .sheet(isPresented: $isCalendarSettingsPresented) { calendarSettingsSheet }
            .fullScreenCover(item: $weekMap, onDismiss: finishWeekMap) { route in
                weekScreen(route)
            }
            .fullScreenCover(item: $allTrips) { allTripsScreen($0) }
            // The full-screen trips go with the sign-in or home they opened for.
            .onChange(of: coordinator.selectedSiteID) { allTrips = nil }
            .onChange(of: coordinator.requiresSignIn) { _, signedOut in if signedOut { allTrips = nil } }
            .sheet(item: $editingJobDraft) { draft in jobEditorSheet(draft) }
            // One sheet can't close and open another in a single step, so the details sheet only asks, and
            // the solar settings open once it has gone.
            .sheet(item: $detailsSnapshot, onDismiss: openPendingSolarSettings) { snapshot in
                SmartShiftDetailsView(
                    snapshot: snapshot, solarForecast: { await coordinator.solarForecastDiagnostics() },
                    onChoiceChange: { choice in
                        pickedChoice = PickedChoice(jobID: snapshot.jobID, choice: choice)
                    },
                    onOpenSolarSettings: {
                        solarHandoff.request()
                        detailsSnapshot = nil
                    })
            }
    }

    private func finishBatteryEdit() {
        let id = batteryEdit?.id
        let siteID = site.id
        Task {
            await evCalendar.refreshForecast(afterJobEditsIn: profileStore, siteID: siteID)
            if batteryEdit?.id == id { batteryEdit?.refreshed = true }
        }
    }

    private func openPendingSolarSettings() {
        if solarHandoff.take() { isSolarForecastSheetPresented = true }
    }

    /// The charge sheet for the page's car, opened on the level its card shows.
    func openCarSheet(for car: LoadProfile, shownCharge: Double?) {
        carSheet = SmartShiftCarSheetTarget(id: car.id, shownCharge: shownCharge)
    }

    private var calendarSettingsSheet: some View {
        NavigationStack {
            EvCalendarSettingsView(coordinator: coordinator, siteID: site.id)
                .id(site.id)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close", systemImage: "xmark") { isCalendarSettingsPresented = false }
                            .labelStyle(.iconOnly)
                    }
                }
        }
    }

    /// Opens every trip of the page's car on a full-screen map. A change made there reaches the page behind it:
    /// the forecast, the trips and, through the usual gate, the stops. An answer that lands after sign-out or a
    /// home switch is dropped by the model.
    func openAllTrips() {
        allTrips = EvTripsPresentation(
            calendar: evCalendar, siteID: site.id,
            jobID: selectedProfile?.kind == .car ? selectedProfile?.id : nil,
            api: evCalendar.api)
    }

    private func allTripsScreen(_ sheet: EvTripsPresentation) -> some View {
        EvTripsCover(sheet: sheet, coordinator: coordinator, timeZoneID: tripsTimeZone) { allTrips = nil }
    }

    // MARK: - Edit a job

    func openJobEditor() {
        guard let job = selectedProfile else {
            isProfileSheetPresented = true
            return
        }
        openJobEditor(ProfileDraft(profile: job), efficiencyFirst: false)
    }

    func openJobEditor(_ draft: ProfileDraft, efficiencyFirst: Bool) {
        editingEfficiency = efficiencyFirst
        jobEditorError = nil
        editingJobDraft = draft
    }

    private func jobEditorSheet(_ draft: ProfileDraft) -> some View {
        ProfileEditorSheet(
            draft: draft.applyingCalendarDefault(among: profileStore.profiles),
            isSaving: false,
            errorMessage: $jobEditorError, efficiencyFirst: editingEfficiency,
            onCancel: { editingJobDraft = nil },
            onSave: saveJobDraft
        )
    }

    private func saveJobDraft(_ draft: ProfileDraft) {
        guard draft.isValid, let id = draft.id else {
            jobEditorError = "Enter a name and valid job settings."
            return
        }
        do {
            try profileStore.editProfile(id: id, edit: ProfileEdit(
                name: draft.name, energyKwh: draft.energyKwh, durationHours: draft.durationHours,
                carSettings: draft.carSettings, size: draft.size, actionVerb: draft.actionVerb,
                symbol: draft.symbol, updatesSize: draft.kind == .custom))
            editingJobDraft = nil
            refreshCalendarForecast()
        } catch {
            jobEditorError = LoadProfileStore.message(for: error)
        }
    }
}

/// Keep the cover open across a failed check, but give each verified session its own list and map tasks.
private struct EvTripsCover: View {
    let sheet: EvTripsPresentation
    @ObservedObject var coordinator: DashboardCoordinator
    let timeZoneID: String
    let onClose: () -> Void

    var body: some View {
        if sheet.model.distancesInvalidated {
            Color.clear.onAppear(perform: onClose)
        } else {
            EvTripsScreen(
                model: sheet.model, mapStops: coordinator.evCalendar.mapStops, timeZoneID: timeZoneID,
                requestStops: { await coordinator.evCalendar.refreshTripsAndMapStopsIfNeeded() },
                onClose: onClose)
                .id(sheet.model.id)
                .onChange(of: coordinator.canRequestAccountData ? coordinator.siteGeneration : nil, initial: true) {
                    sheet.resumeIfVerified()
                }
        }
    }
}
