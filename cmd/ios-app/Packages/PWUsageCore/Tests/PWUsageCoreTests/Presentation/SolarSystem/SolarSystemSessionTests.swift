import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Solar System record lifecycle")
struct SolarSystemSessionTests {
    private let home = SolarSystemSession.Scope(siteID: "home", generation: 1)
    private let cached = SolarLayoutRecord()
    private let updated = SolarLayoutRecord(manualLayout: .starting(detected: nil))

    @Test("A cached layout appears before revalidation and the second read replaces it")
    func revalidation() async {
        let session = SolarSystemSession()
        var source = cached
        await session.load(scope: home, read: { source }, refresh: {
            #expect(session.record?.manualLayout == nil)
            #expect(session.record != nil)
            source = updated
        })
        #expect(session.record?.manualLayout == updated.manualLayout)
    }

    @Test("Changing the generation during a read suppresses stale state and refreshes")
    func replacedSession() async {
        let session = SolarSystemSession()
        let next = SolarSystemSession.Scope(siteID: "home", generation: 3)
        await session.load(scope: home, read: {
            await session.load(scope: next, read: { updated }, refresh: {})
            return cached
        }, refresh: { Issue.record("Refreshed an obsolete site") })
        #expect(session.scope == next)
        #expect(session.record?.manualLayout == updated.manualLayout)
    }

    @Test("A write supersedes a late refresh and updates analysis after reading the new record")
    func writeDuringRead() async {
        let session = SolarSystemSession()
        var reads = 0
        var analyses = 0
        await session.load(scope: home, read: {
            reads += 1
            if reads == 2 {
                let saved = await session.save(
                    scope: home, isCurrent: { true }, write: { true }, read: { updated },
                    refreshAnalysis: {
                        #expect(session.record?.manualLayout == updated.manualLayout)
                        analyses += 1
                    })
                #expect(saved)
            }
            return cached
        }, refresh: {})
        #expect(analyses == 1)
        #expect(session.record?.manualLayout == updated.manualLayout)
    }

    @Test("An old sheet cannot write and a failed write cannot refresh analysis")
    func rejectedWrites() async {
        let session = SolarSystemSession()
        await session.load(scope: home, read: { cached }, refresh: {})
        var writes = 0
        for current in [false, true] {
            let saved = await session.save(
                scope: home, isCurrent: { current }, write: {
                    writes += 1
                    return false
                }, read: { updated }, refreshAnalysis: { Issue.record("Unexpected analysis refresh") })
            #expect(!saved)
        }
        #expect(writes == 1)
        #expect(session.record?.manualLayout == nil)
    }
}
