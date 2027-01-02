import Testing

@MainActor
@Suite("Test wait helpers")
struct TestWaitTests {
    @Test("eventually fails rather than returning after its deadline")
    func eventuallyTimesOut() async {
        await #expect(throws: WaitTimeout.self) {
            try await eventually(timeout: .milliseconds(50)) { false }
        }
    }

    @Test("staysTrue stops immediately when the initial condition fails")
    func staysTrueRejectsInitialFailure() async {
        var calls = 0
        await #expect(throws: InvariantBroken.self) {
            try await staysTrue {
                calls += 1
                return false
            }
        }
        #expect(calls == 1)
    }

    @Test("staysTrue rechecks the invariant even if the first suspension crosses the deadline")
    func staysTrueDetectsChange() async {
        var calls = 0
        await #expect(throws: InvariantBroken.self) {
            try await staysTrue(for: .zero) {
                calls += 1
                return calls == 1
            }
        }
        #expect(calls == 2)
    }

    @Test("staysTrue returns once the window passes with the invariant intact")
    func staysTrueHolds() async throws {
        try await staysTrue(for: .milliseconds(20)) { true }
    }
}
