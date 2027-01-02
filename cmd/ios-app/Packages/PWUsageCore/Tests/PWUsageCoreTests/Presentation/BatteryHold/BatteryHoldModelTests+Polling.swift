import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension BatteryHoldModelTests {
    @Test("Smart Shift checks idle status once without requesting setup or sending a command")
    func idle() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.poll(siteID: "site-1", surface: .smartShift) {
            Issue.record("Only the setup sheet should request charge recovery")
        }
        #expect(api.readCount == 1)
        #expect(api.reserveReads == 0)
        #expect(api.commands.isEmpty)
    }

    @Test("An old sheet cannot start polling the newly selected home")
    func staleSheet() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.poll(siteID: "previous", surface: .sheet)
        #expect(api.readCount == 0)
    }

    @Test("Closing the sheet during a status read skips charge recovery")
    func dismissed() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        api.pauseRead = true
        let task = Task {
            await session.model.poll(siteID: "site-1", surface: .sheet) {
                Issue.record("A dismissed sheet attempted charge recovery")
            }
        }
        await api.waitForCommand()
        task.cancel()
        api.resume()
        await task.value
        #expect(api.readCount == 2)
        #expect(!session.model.state.isRefreshing)
    }

    @Test("Restoring starts a fresh setup lookup only after the status read finishes")
    func restoreReserveLookup() async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        let hold = try BatteryHoldFixture.hold()
        api.response = .init(hold: hold, notice: nil)
        await session.model.refresh()
        #expect(!session.model.state.canReadSetupReserve)

        api.response = .init(hold: nil, notice: nil)
        api.pauseRead = true
        let restore = Task { await session.model.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        #expect(session.model.state.response?.hold == nil)
        #expect(!session.model.state.canReadSetupReserve)
        api.pauseRead = false
        api.resume()
        await restore.value

        #expect(session.model.state.canReadSetupReserve)
        let reading = await session.model.readSetupReserve(siteID: "site-1")
        #expect(reading?.reserve == 20)
        #expect(api.reserveReads == 1)
    }

    @Test("Status refresh never reads Tesla and a failed preview leaves commands alone")
    func onDemand() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        #expect(api.reserveReads == 0)
        let reading = await session.model.readSetupReserve(siteID: "site-1")
        #expect(reading?.reserve == 20)
        await session.model.refresh()
        #expect(api.reserveReads == 1)
        api.error = URLError(.notConnectedToInternet)
        let offline = await session.model.readSetupReserve(siteID: "site-1")
        #expect(offline?.reserve == nil)
        #expect(session.model.state.isCurrent)
        #expect(api.commands.isEmpty)
    }
}
