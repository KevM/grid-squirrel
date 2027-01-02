import Foundation
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Live Activity registration ordering")
struct BatteryHoldRegistrationQueueTests {
    @Test("A rotation during the last failure keeps the new token registered")
    func rotated() async {
        let queue = BatteryHoldRegistrationQueue()
        var attempts = 0
        var replacements = 0
        queue.enqueue(Data([1]), sleep: { _ in }, exhausted: { Issue.record("Superseded") }, attempt: {
            attempts += 1
            if attempts == 4 {
                queue.enqueue(Data([2]), sleep: { _ in }, exhausted: {}, attempt: {
                    replacements += 1
                    return .finished
                })
            }
            return .retry
        })
        await queue.pending?.value
        await queue.pending?.value
        #expect(attempts == 4)
        #expect(replacements == 1)
    }

    @Test("Only the newest queued token runs even if a value repeats")
    func repeated() async {
        let queue = BatteryHoldRegistrationQueue()
        var sent: [Int] = []
        for (index, token) in [1, 2, 1, 1].enumerated() {
            queue.enqueue(Data([UInt8(token)]), sleep: { _ in }, exhausted: {}, attempt: {
                sent.append(index)
                return .finished
            })
        }
        await queue.pending?.value
        #expect(sent == [2])
    }

    @Test("Exhaustion allows a foreground retry of the same token")
    func foreground() async {
        let queue = BatteryHoldRegistrationQueue()
        var exhausted = 0
        var calls = 0
        for _ in 0 ..< 2 {
            queue.enqueue(Data([1]), sleep: { _ in }, exhausted: { exhausted += 1 }, attempt: {
                calls += 1
                return .retry
            })
            await queue.pending?.value
        }
        #expect(calls == 8)
        #expect(exhausted == 2)
    }
}
