import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Trmnl device selection", .timeLimit(.minutes(1)))
struct TrmnlEditorSessionTests {
    let first = TrmnlDevice.fixture(id: 1, uuid: "first")
    let second = TrmnlDevice.fixture(id: 2, uuid: "second")
    let third = TrmnlDevice.fixture(id: 3, uuid: "third")
    let session = TrmnlEditorSession()

    private func opened() async -> (TrmnlSettingsModel, TrmnlSettingsAPIStub) {
        let api = TrmnlSettingsAPIStub(devices: .success([first, second, third]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        await model.load()
        await session.open(in: model)
        return (model, api)
    }

    @Test("Switching flushes the previous device before opening another one")
    func switched() async throws {
        let (model, api) = await opened()
        let old = try #require(session.current(in: model))
        old.update { $0.showLiveGrid.toggle() }
        await session.select(second.id, in: model)
        #expect(api.writes == [first])
        #expect(session.current(in: model) == nil)
        await session.open(in: model)
        #expect(session.current(in: model)?.device == second)
        #expect(api.loads == [first.uuid, second.uuid])
    }

    @Test("An offline save leaves the draft on screen and a later selection retries it")
    func offline() async throws {
        let (model, api) = await opened()
        let old = try #require(session.current(in: model))
        old.update { $0.showLiveGrid.toggle() }
        api.devices = .failure(URLError(.notConnectedToInternet))
        await session.select(second.id, in: model)
        #expect(session.current(in: model) === old)
        #expect(old.saveState == .failed)
        #expect(model.selectedDevice == first)
        api.devices = .success([first, second])
        await session.select(second.id, in: model)
        #expect(model.selectedDevice == second)
        #expect(api.writes == [first, first])
    }

    @Test("A removed or replaced destination cannot inherit a pending selection", arguments: [true, false])
    func destinationChanged(replaced: Bool) async throws {
        let (model, api) = await opened()
        let editor = try #require(session.current(in: model))
        editor.update { $0.showLiveGrid.toggle() }
        api.pauseNext(.save)
        defer { api.resume(.save) }
        let change = Task { await session.select(second.id, in: model) }
        try await eventually { api.isWaiting(.save) }
        let replacement = TrmnlDevice.fixture(id: second.id, uuid: "replacement")
        api.devices = .success(replaced ? [first, replacement] : [first])
        await model.reloadDevices()
        api.resume(.save)
        await change.value
        #expect(model.selectedDevice == first)
        #expect(session.current(in: model) === editor)
    }

    @Test("Returning to the original selection while saving withdraws the earlier request")
    func withdrawn() async throws {
        let (model, api) = await opened()
        let editor = try #require(session.current(in: model))
        editor.update { $0.showLiveGrid.toggle() }
        api.pauseNext(.save)
        defer { api.resume(.save) }
        let change = Task { await session.select(second.id, in: model) }
        try await eventually { api.isWaiting(.save) }
        await session.select(first.id, in: model)
        api.resume(.save)
        await change.value
        #expect(model.selectedDevice == first)
        #expect(api.writes == [first])
    }

    @Test("Leaving during a switch prevents a late save from selecting the next device")
    func leave() async throws {
        let (model, api) = await opened()
        session.editor?.update { $0.showLiveGrid.toggle() }
        api.pauseNext(.save)
        defer { api.resume(.save) }
        let selection = Task { await session.select(third.id, in: model) }
        try await eventually { api.isWaiting(.save) }
        session.leave()
        api.resume(.save)
        await selection.value
        #expect(model.selectedDevice == first)
        #expect(api.writes == [first])
    }

    @Test("Removing an installation while saving prevents a follow-up write")
    func removedDuringWrite() async throws {
        let (model, api) = await opened()
        let editor = try #require(session.current(in: model))
        editor.update { $0.showEnergyChart.toggle() }
        api.pauseNext(.save)
        defer { api.resume(.save) }
        let save = Task { await editor.flush() }
        try await eventually { api.isWaiting(.save) }
        editor.update { $0.showLiveGrid.toggle() }
        api.devices = .success([second])
        await model.reloadDevices()
        api.resume(.save)
        #expect(await save.value == false)
        #expect(await editor.flush() == false)
        #expect(api.writes == [first])
        #expect(editor.screens.isEmpty)
        await session.open(in: model)
        #expect(session.current(in: model)?.device == second)
    }

    @Test("A stale editor load cannot resurrect a replaced installation")
    func replacedWhileLoading() async throws {
        let api = TrmnlSettingsAPIStub(devices: .success([first]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        await model.load()
        api.pauseNext(.screens)
        defer { api.resume(.screens) }
        let load = Task { await session.open(in: model) }
        try await eventually { api.isWaiting(.screens) }
        let old = try #require(session.current(in: model))
        let replacement = TrmnlDevice.fixture(id: first.id, uuid: "replacement")
        api.devices = .success([replacement])
        await model.reloadDevices()
        await session.open(in: model)
        api.resume(.screens)
        await load.value
        #expect(old.screens.isEmpty)
        #expect(session.current(in: model)?.device == replacement)
        #expect(api.loads == [first.uuid, replacement.uuid])
    }
}
