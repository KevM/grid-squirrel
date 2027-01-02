import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct BatterySaverSheetModelTests {
    private let sheet = BatterySaverSheetModel()
    private let api: BatteryHoldAPISpy
    private let session: BatteryHoldModelTests.Session
    private let site = "site-1"
    private var model: BatteryHoldModel { session.model }
    private var screen: BatterySaverScreen { model.screen(for: site) }
    private var lookup: BatterySaverScreen.Lookup? { screen.lookup(active: true, id: sheet.lookupID) }

    init() {
        let spy = BatteryHoldAPISpy()
        api = spy
        session = BatteryHoldModelTests.Session(api: spy)
    }

    @Test("A failed repeat read keeps the last reserve marked stale until access is lost")
    func staleReading() async {
        await model.refresh()
        await sheet.pollReserve(lookup, model: model, site: site, active: { true }, wait: {
            if api.reserveReads == 1 {
                #expect(screen.reserveStatus(sheet.reserve, at: .now) == .current(20))
                api.error = URLError(.notConnectedToInternet)
            } else {
                throw CancellationError()
            }
        })
        #expect(api.reserveReads == 2)
        #expect(screen.reserveStatus(sheet.reserve, at: .now) == .stale(20))
        await sheet.pollReserve(nil, model: model, site: site, active: { false })
        #expect(screen.reserveStatus(sheet.reserve, at: .now) == .stale(20))
        session.requiresTeslaReconnect = true
        await sheet.pollReserve(nil, model: model, site: site, active: { true })
        #expect(screen.reserveStatus(sheet.reserve, at: .now) == .unavailable)
        session.requiresTeslaReconnect = false
        #expect(screen.reserveStatus(sheet.reserve, at: .now) == .checking)
    }

    @Test("A replaced or dismissed setup drops its in-flight reading", arguments: [true, false])
    func lateReading(cancel: Bool) async throws {
        await model.refresh()
        let request = try #require(lookup)
        api.pauseRead = true
        let poll = Task {
            await sheet.pollReserve(request, model: model, site: site, active: { true }, wait: {
                Issue.record("An obsolete request started another poll interval")
                throw CancellationError()
            })
        }
        await api.waitForCommand()
        if cancel { poll.cancel() } else { sheet.holdChanged() }
        api.resume()
        await poll.value
        #expect(screen.reserveStatus(sheet.reserve, at: .now) == .checking)
    }

    @Test("The next hold starts with default choices and no open details")
    func replacement() {
        let previous = sheet.lookupID
        sheet.duration = .timer(4)
        sheet.reserveChoice = 70
        sheet.showingDetails = true
        sheet.holdChanged()
        #expect(sheet.duration == .automatic)
        #expect(sheet.reserveChoice == 100)
        #expect(!sheet.showingDetails)
        #expect(sheet.lookupID != previous)
    }

    @Test("A denied membership check stops both refreshes")
    func denied() async {
        let previous = sheet.lookupID
        await sheet.refresh(model: model, site: site, verify: { false },
                            refreshHome: { Issue.record("Unexpected home refresh") }, renewReserve: true)
        #expect(api.readCount == 0)
        #expect(sheet.lookupID == previous)
    }

    @Test("Reverification may renew access, but a change during the home read stops the status read",
          arguments: [true, false])
    func sessionChange(duringHomeRead: Bool) async {
        await model.refresh()
        let previous = sheet.lookupID
        await sheet.refresh(model: model, site: site, verify: {
            session.siteGeneration += 1
            return true
        }, refreshHome: {
            #expect(api.readCount == 1)
            if duringHomeRead { session.siteGeneration += 1 }
        }, renewReserve: true)
        #expect(api.readCount == (duringHomeRead ? 1 : 2))
        #expect((sheet.lookupID == previous) == duringHomeRead)
        #expect(api.reserveReads == 0)
    }

    @Test("Only an active hold keeps polling when Smart Shift is hidden")
    func toolbar() throws {
        func key(selected: Bool = false, foreground: Bool = true, home: String = "site-1" )
            -> BatterySaverScreen.PollKey? {
            BatterySaverScreen.pollKey(site: site, selectedSite: home, foreground: foreground,
                                       selected: selected, state: model.state)
        }
        #expect(key() == nil)
        #expect(key(selected: true) != nil)
        model.state.confirm(.init(hold: try BatteryHoldFixture.hold(), notice: nil), asOf: 0, at: .now)
        #expect(key() != nil)
        #expect(key(foreground: false) == nil)
        #expect(key(home: "elsewhere") == nil)
    }

    @Test("The sheet distinguishes loading, expired and interrupted status")
    func notices() async {
        #expect(screen.status(at: .now) == .unavailable)
        #expect(!screen.showsContent)
        model.state.isRefreshing = true
        #expect(screen.showsProgress)
        #expect(screen.status(at: .now) == nil)
        model.state.isRefreshing = false
        await model.refresh()
        #expect(screen.showsContent)
        #expect(screen.status(at: .now) == nil)
        #expect(screen.status(at: .now.addingTimeInterval(121)) == .lastConfirmed)
        model.state.recovery = .sending(generation: 0)
        #expect(screen.status(at: .now) == .interrupted)
        #expect(!screen.showsContent)
    }

    @Test("A status check at tap time or execution time prevents a queued start", arguments: [true, false])
    func busyTap(atTap: Bool) async {
        await model.refresh()
        model.state.isRefreshing = atTap
        let tapped = screen
        model.state.isRefreshing = !atTap
        await sheet.send(.park(.init(mode: .auto)), tapped: tapped, model: model)
        #expect(sheet.showingRefreshNotice)
        #expect(api.commands.isEmpty)
    }

    @Test("A delayed start cannot replace a newly observed hold")
    func delayedStart() async throws {
        await model.refresh()
        let tapped = screen
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        await model.refresh()
        await sheet.send(.park(.init(mode: .auto)), tapped: tapped, model: model)
        #expect(api.commands.isEmpty)
        #expect(!sheet.showingRefreshNotice)
    }

    @Test("A current tap reaches the command model exactly once")
    func currentTap() async {
        await model.refresh()
        let command = BatteryHoldCommand.park(.init(mode: .auto))
        await sheet.send(command, tapped: screen, model: model)
        #expect(api.commands == [command])
        #expect(!sheet.showingRefreshNotice)
    }
}
