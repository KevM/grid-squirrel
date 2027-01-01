import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct RatePlanAiHandoffModelTests {
    private static func makePreview(hash: String = "hash-1") throws -> TariffAiHandoffPreviewResponse {
        let json = RatePlanResponseFixture.batchPreviewJSON
            .replacingOccurrences(of: "batch-hash-1", with: hash)
        return try MobileContractDecoder.make().decode(TariffAiHandoffPreviewResponse.self, from: Data(json.utf8))
    }

    @Test("Accepts replies from previously exported PWUsage prompts")
    func acceptsLegacySchema() throws {
        let json = #"{"schema":"pwusage-rate-plan-handoff/v1","actualPeriods":[]}"#
        #expect(try RatePlanAiHandoffInput.extractValidatedJSON(from: json).get() == json)
    }

    @Test("Extracts JSON from surrounding Markdown and prose before previewing")
    func stripsProseAndMarkdownAroundJSON() async {
        var sentRawInput: String?
        let model = RatePlanAiHandoffModel(
            actions: RatePlanAiHandoffActions(
                exportMarkdown: { TariffAiHandoffExportResponse(markdown: "# Prompt", filename: "check.md") },
                preview: { input in
                    sentRawInput = input
                    return try Self.makePreview()
                },
                commit: { _ in throw PWUsageAPIError.invalidResponse }
            )
        )
        model.rawInput = """
        Here is what I found for your utility:

        ```json
        {"schema":"grid-squirrel-rate-plan-handoff/v1","actualPeriods":[]}
        ```

        Hope that helps!
        """
        await model.loadPreview()

        #expect(sentRawInput == #"{"schema":"grid-squirrel-rate-plan-handoff/v1","actualPeriods":[]}"#)
        #expect(model.presentedPreview?.reviewHash == "hash-1")
        #expect(model.reviewError == nil)
    }

    @Test("Shows inline validation error when pasted text has invalid JSON or wrong schema")
    func showsInlineErrorForInvalidInput() async {
        let model = RatePlanAiHandoffModel(
            actions: RatePlanAiHandoffActions(
                exportMarkdown: { TariffAiHandoffExportResponse(markdown: "# Prompt", filename: "check.md") },
                preview: { _ in try Self.makePreview() },
                commit: { _ in throw PWUsageAPIError.invalidResponse }
            )
        )

        model.rawInput = "No JSON here"
        await model.loadPreview()
        #expect(model.reviewError != nil)
        #expect(model.presentedPreview == nil)

        model.rawInput = #"{"schema":"wrong/v1"}"#
        await model.loadPreview()
        #expect(model.reviewError?.contains("grid-squirrel-rate-plan-handoff/v1") == true)
        #expect(model.presentedPreview == nil)
    }

    @Test("Editing rawInput invalidates loaded preview and resets acknowledgement and bill verification")
    func editingInputInvalidatesReview() async {
        let model = RatePlanAiHandoffModel(
            actions: RatePlanAiHandoffActions(
                exportMarkdown: { TariffAiHandoffExportResponse(markdown: "# Prompt", filename: "check.md") },
                preview: { _ in try Self.makePreview() },
                commit: { _ in throw PWUsageAPIError.invalidResponse }
            )
        )
        model.rawInput = #"{"schema":"grid-squirrel-rate-plan-handoff/v1"}"#
        await model.loadPreview()
        #expect(model.preview != nil)
        #expect(model.presentedPreview != nil)

        model.session?.isAcknowledged = true
        model.session?.isVerifiedAgainstBill = true
        #expect(model.canApply)

        model.rawInput = #"{"schema":"grid-squirrel-rate-plan-handoff/v1", "notes":["changed"]}"#
        #expect(model.preview == nil)
        #expect(model.presentedPreview == nil)
        #expect(model.session?.isAcknowledged != true)
        #expect(model.session?.isVerifiedAgainstBill != true)
        #expect(!model.canApply)
    }

    @Test("Stale review 409 replaces preview and clears both acknowledgement and verification")
    func staleReviewReplacesPreviewAndClearsToggles() async throws {
        let freshPreview = try Self.makePreview(hash: "hash-fresh")
        let model = RatePlanAiHandoffModel(
            actions: RatePlanAiHandoffActions(
                exportMarkdown: { TariffAiHandoffExportResponse(markdown: "# Prompt", filename: "check.md") },
                preview: { _ in try Self.makePreview(hash: "hash-initial") },
                commit: { _ in throw RatePlanSelectionError.aiHandoffReviewStale(freshPreview) }
            )
        )
        model.rawInput = #"{"schema":"grid-squirrel-rate-plan-handoff/v1"}"#
        await model.loadPreview()
        model.session?.isAcknowledged = true
        model.session?.isVerifiedAgainstBill = true

        let applied = await model.apply()
        #expect(!applied)
        #expect(model.preview?.reviewHash == "hash-fresh")
        #expect(model.presentedPreview?.reviewHash == "hash-fresh")
        #expect(model.session?.isAcknowledged != true)
        #expect(model.session?.isVerifiedAgainstBill != true)
        #expect(model.isRefreshedAfterConflict)
    }

    @Test("A second confirmation commits the reviewed JSON and refreshed hash without carrying over verification")
    func handoffConfirmsTheExactPreview() async throws {
        let json = #"{"schema":"grid-squirrel-rate-plan-handoff/v1","actualPeriods":[]}"#
        let response = """
        {
          "selectionIds": [1], "tariffIds": [2], "appliedActualCount": 1, "appliedReferenceCount": 0,
          "unchanged": false, "reattributionRange": null, "timeline": \(TariffSheetTests.fixture)
        }
        """
        let receipt = try MobileContractDecoder.make().decode(
            TariffAiHandoffCommitResponse.self, from: Data(response.utf8)
        )
        var writes: [TariffAiHandoffCommitRequest] = []
        let model = RatePlanAiHandoffModel(actions: RatePlanAiHandoffActions(
            exportMarkdown: { throw PWUsageAPIError.invalidResponse },
            preview: { input in
                #expect(input == json)
                return try Self.makePreview(hash: "original")
            },
            commit: { request in
                writes.append(request)
                if writes.count == 1 {
                    throw RatePlanSelectionError.aiHandoffReviewStale(try Self.makePreview(hash: "replacement"))
                }
                return receipt
            }
        ))
        model.rawInput = "Here is the plan.\n```json\n\(json)\n```"
        await model.loadPreview()
        let session = try #require(model.session)
        session.isAcknowledged = true
        session.isVerifiedAgainstBill = true
        #expect(await model.apply() == false)
        #expect(await model.apply() == false)
        #expect(writes.count == 1)
        session.isAcknowledged = true
        #expect(await model.apply())
        #expect(writes == [
            TariffAiHandoffCommitRequest(rawInput: json, expectedReviewHash: "original", verifiedAgainstBill: true),
            TariffAiHandoffCommitRequest(rawInput: json, expectedReviewHash: "replacement", verifiedAgainstBill: false)
        ])
        #expect(model.committedResponse == receipt)
        #expect(model.presentedPreview == nil)
        #expect(!model.canApply)
    }

    @Test("AI handoff provenance displays Imported with AI assistant separately from manual edits")
    func aiHandoffProvenanceLabel() {
        #expect(
            RatePlanSourcePresentation.sourceLabel(.manual, candidateKind: .aiHandoff)
                == "Imported with AI assistant"
        )
        #expect(RatePlanSourcePresentation.sourceLabel(.manual, candidateKind: .manual) == "Entered by you")
    }

    @Test("Discards in-flight preview response if rawInput changes before completion")
    func discardsStalePreviewWhenInputChangesInFlight() async {
        final class ModelBox: @unchecked Sendable {
            weak var model: RatePlanAiHandoffModel?
        }
        let box = ModelBox()
        let model = RatePlanAiHandoffModel(
            actions: RatePlanAiHandoffActions(
                exportMarkdown: { TariffAiHandoffExportResponse(markdown: "# Prompt", filename: "check.md") },
                preview: { _ in
                    await Task.yield()
                    await MainActor.run {
                        box.model?.rawInput = #"{"schema":"grid-squirrel-rate-plan-handoff/v1","notes":["newer"]}"#
                    }
                    return try Self.makePreview(hash: "stale-hash")
                },
                commit: { _ in throw PWUsageAPIError.invalidResponse }
            )
        )
        box.model = model
        model.rawInput = #"{"schema":"grid-squirrel-rate-plan-handoff/v1"}"#

        await model.loadPreview()

        #expect(model.preview == nil)
        #expect(model.presentedPreview == nil)
    }
}

extension PWUsageAPITests {
    @Test("Rate plan exports request the Grid Squirrel schema")
    func requestsGridSquirrelHandoff() async throws {
        StubURLProtocol.requestHandler = { request in
            let url = try #require(request.url)
            let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
            #expect(components.path == "/api/site/site-1/tariffs/ai-handoff")
            let schema = URLQueryItem(name: "schema", value: "grid-squirrel-rate-plan-handoff/v1")
            #expect(components.queryItems?.contains(schema) == true)
            let body = #"{"markdown":"Prompt","filename":"grid-squirrel-rate-plan-check.md"}"#
            return (try Self.response(request, status: 200), Data(body.utf8))
        }
        _ = try await api.exportRatePlanAiHandoff(siteID: "site-1")
    }
}
