import PWUsageCore
import Testing

struct RatePlanAiHandoffInputTests {
    @Test("Accepts replies from legacy export prompts")
    func acceptsLegacySchema() throws {
        let json = #"{"schema":"pwusage-rate-plan-handoff/v1","actualPeriods":[]}"#
        #expect(try RatePlanAiHandoffInput.extractValidatedJSON(from: json).get() == json)
    }

    @Test func preservesTheExactJSONObject() throws {
        let json = #"{"schema":"grid-squirrel-rate-plan-handoff/v1", "plan":{"rate":0.300}}"#
        let result = RatePlanAiHandoffInput.extractValidatedJSON(from: "Plan\n```json\n\(json)\n```")
        #expect(try result.get() == json)
    }

    @Test func rejectsMalformedOrUnsupportedInput() {
        let examples: [(String, RatePlanAiHandoffInputError)] = [
            ("  ", .empty), ("text", .missingJSONObject), ("} {", .missingJSONObject),
            ("{broken}", .invalidJSON), ("{}", .unsupportedSchema(nil)),
            (#"{"schema":"wrong"}"#, .unsupportedSchema("wrong"))
        ]
        for (text, problem) in examples {
            #expect(RatePlanAiHandoffInput.extractValidatedJSON(from: text) == .failure(problem))
        }
    }
}
