extension EvCalendarSession {
    func syncReminders() async {
        await reminders.sync(
            siteID: selectedSiteID, state: forecast.state, scope: scope, store: store, now: now())
    }

    func enableReminders() async {
        await reminders.enable()
        await syncReminders()
    }
}
